import type { Request, Response, NextFunction } from 'express';
import { and, eq, ne } from 'drizzle-orm';
import { isServerSupabaseAuthConfigured, verifySupabaseToken } from '../lib/supabase-admin.ts';
import { db, ensureSchemaUpgrades } from '../db/index.ts';
import { auditLogs, branches, tenantUserBranches, tenantUsers, tenants, users } from '../db/schema.ts';
import { isRoleKey, PermissionKey, resolveEffectivePermissions, ROLE_PERMISSIONS } from './rbac.ts';

export interface DbUser {
  id: number;
  uid: string;
  email: string;
  fullName: string | null;
  isPlatformAdmin: boolean;
}

export interface AuthRequest extends Request {
  dbUser?: DbUser;
  tenant?: typeof tenants.$inferSelect;
  membership?: typeof tenantUsers.$inferSelect;
  effectiveRole?: string;
  permissions?: PermissionKey[];
  branchAccessAll?: boolean;
  branchIds?: string[];
  correlationId?: string;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  if (!isServerSupabaseAuthConfigured) {
    return res.status(503).json({
      error: 'Supabase Auth is not configured on the server. Set SUPABASE_URL and SUPABASE_ANON_KEY.',
    });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization token.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Missing or invalid authorization token.' });
  }

  // Verify the Supabase token separately from database work. A database
  // outage must never be reported to the browser as an expired login.
  let verified: Awaited<ReturnType<typeof verifySupabaseToken>>;
  try {
    verified = await verifySupabaseToken(token);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown verification error';
    if (!message.includes('Auth session missing')) {
      console.warn('[Auth] Supabase access-token verification failed:', message);
    }
    return res.status(401).json({ error: 'Authentication expired or invalid.' });
  }

  try {
    const { uid, email, name } = verified;
    const fullName = name || email.split('@')[0];

    req.correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();

    const upserted = await db
      .insert(users)
      .values({
        uid,
        email,
        fullName,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          fullName,
        },
      })
      .returning();

    req.dbUser = upserted[0];

    if (!req.dbUser) {
      throw new Error('User upsert did not return a database user.');
    }

    // Ensure owner memberships can never stay deactivated
    await db
      .update(tenantUsers)
      .set({ status: 'active', userId: req.dbUser.id })
      .where(
        and(
          eq(tenantUsers.email, email),
          eq(tenantUsers.role, 'owner'),
          ne(tenantUsers.status, 'active')
        )
      );

    // Link any pending tenant_users invitations matching this email
    await db
      .update(tenantUsers)
      .set({ userId: req.dbUser.id })
      .where(and(eq(tenantUsers.email, email), eq(tenantUsers.status, 'active')));

    return next();
  } catch (err) {
    console.error(
      '[Auth] Supabase token was valid, but loading the application user failed:',
      err
    );
    return res.status(500).json({
      error: 'Your login is valid, but the business database could not load your user profile. Please try again later.',
    });
  }
}

export async function requireTenantContext(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.dbUser) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  try {
    // The legacy runtime schema bootstrap includes M-Pesa DDL and takes a
    // database-wide advisory lock. Running it on every cold-started HIMS
    // request causes ordinary dashboard/API calls to queue behind DDL work.
    // Keep its existing behavior for M-Pesa endpoints only; the HIMS schema
    // prerequisites were verified as already present in the connected DB.
    if (req.originalUrl.startsWith('/api/v1/mpesa/')) {
      await ensureSchemaUpgrades();
    }
    const requestedTenantId = req.headers['x-tenant-id'] as string | undefined;

    // Fetch all active memberships for this user (by userId or email)
    const memberships = await db
      .select()
      .from(tenantUsers)
      .where(and(eq(tenantUsers.email, req.dbUser.email), eq(tenantUsers.status, 'active')));

    if (memberships.length === 0) {
      return res.status(403).json({ error: 'No active business membership found.' });
    }

    let selectedMembership = memberships[0];
    if (requestedTenantId) {
      const matched = memberships.find((m) => m.tenantId === requestedTenantId);
      if (!matched) {
        return res.status(403).json({ error: 'Access denied for the requested business tenant.' });
      }
      selectedMembership = matched;
    }

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, selectedMembership.tenantId));

    if (!tenant || tenant.status !== 'active') {
      return res.status(403).json({ error: 'Business account is inactive or unavailable.' });
    }

    req.tenant = tenant;
    req.membership = selectedMembership;

    // Owners and managers are tenant-wide. Other staff are restricted to
    // explicitly assigned branches; an empty assignment list grants no branch.
    req.branchAccessAll =
      selectedMembership.role === 'owner' || selectedMembership.role === 'manager';
    if (req.branchAccessAll) {
      req.branchIds = [];
    } else {
      const assignments = await db
        .select({ branchId: tenantUserBranches.branchId })
        .from(tenantUserBranches)
        .where(
          and(
            eq(tenantUserBranches.tenantId, tenant.id),
            eq(tenantUserBranches.tenantUserId, selectedMembership.id)
          )
        );
      req.branchIds = assignments.map((assignment) => assignment.branchId);
    }

    // If an Owner uses role-preview header to test lower-privilege UX, only allow narrowing permissions
    const previewRole = req.headers['x-role-preview'] as string | undefined;
    if (
      selectedMembership.role === 'owner' &&
      isRoleKey(previewRole)
    ) {
      req.effectiveRole = previewRole;
      req.permissions = ROLE_PERMISSIONS[previewRole];
    } else {
      req.effectiveRole = selectedMembership.role;
      req.permissions = resolveEffectivePermissions(
        selectedMembership.role,
        selectedMembership.permissions
      );
    }

    next();
  } catch (err) {
    console.error('Tenant resolution failed:', err);
    return res.status(500).json({ error: 'Failed to resolve business context.' });
  }
}

export function requirePermission(permission: PermissionKey) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.permissions || !req.tenant || !req.dbUser) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (!req.permissions.includes(permission)) {
      // Log security denial to audit_logs
      try {
        await db.insert(auditLogs).values({
          tenantId: req.tenant.id,
          actorUserId: req.dbUser.id,
          actorEmail: req.dbUser.email,
          action: 'PERMISSION_DENIED',
          entityType: 'security',
          entityId: permission,
          correlationId: req.correlationId || null,
          summary: {
            attemptedRoute: req.originalUrl,
            method: req.method,
            effectiveRole: req.effectiveRole,
          },
        });
      } catch (auditErr) {
        console.error('Failed to record permission denial audit log:', auditErr);
      }
      return res.status(403).json({
        error: `Permission denied: requires '${permission}'.`,
      });
    }
    next();
  };
}

export function canAccessBranch(req: AuthRequest, branchId: string): boolean {
  if (req.branchAccessAll === true) return true;
  return Array.isArray(req.branchIds) && req.branchIds.includes(branchId);
}

export function canAccessAnyBranch(req: AuthRequest): boolean {
  return req.branchAccessAll === true || (Array.isArray(req.branchIds) && req.branchIds.length > 0);
}

export async function verifyBranchBelongsToTenant(tenantId: string, branchId: string) {
  const [branch] = await db
    .select()
    .from(branches)
.where(and(
      eq(branches.id, branchId),
      eq(branches.tenantId, tenantId),
      eq(branches.isActive, true)
    ));
  return branch || null;
}
