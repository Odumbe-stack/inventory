import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  categories,
  tenants,
  tenantUsers,
  unitsOfMeasure,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth, requirePermission, requireTenantContext } from '../middleware.ts';
import { ROLE_PERMISSIONS, RoleKey } from '../rbac.ts';
import { bootstrapInitialTenantIfEmpty } from '../seed.ts';

export const authAndTenantsRouter = Router();

// GET /api/v1/auth/config - Public browser Supabase Auth configuration (never returns service role key)
authAndTenantsRouter.get('/auth/config', (_req, res) => {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  res.json({
    data: {
      configured: Boolean(supabaseUrl && supabaseAnonKey),
      supabaseUrl,
      supabaseAnonKey,
    },
  });
});

// GET /api/v1/me - Returns authenticated user, all tenant memberships, active tenant, branches, active shift
authAndTenantsRouter.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dbUser = req.dbUser!;
    await bootstrapInitialTenantIfEmpty(dbUser);

    const memberships = await db
      .select({
        id: tenantUsers.id,
        tenantId: tenantUsers.tenantId,
        role: tenantUsers.role,
        displayName: tenantUsers.displayName,
        defaultBranchId: tenantUsers.defaultBranchId,
        permissions: tenantUsers.permissions,
        status: tenantUsers.status,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        currency: tenants.currency,
        deploymentMode: tenants.deploymentMode,
        licenseTier: tenants.licenseTier,
      })
      .from(tenantUsers)
      .innerJoin(tenants, eq(tenantUsers.tenantId, tenants.id))
      .where(and(eq(tenantUsers.email, dbUser.email), eq(tenantUsers.status, 'active')));

    const requestedTenantId = req.headers['x-tenant-id'] as string | undefined;
    const activeMembership =
      memberships.find((m) => m.tenantId === requestedTenantId) || memberships[0];

    if (!activeMembership) {
      return res.status(403).json({ error: 'No active business membership.' });
    }

    const [activeTenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, activeMembership.tenantId));

    const tenantBranches = await db
      .select()
      .from(branches)
      .where(eq(branches.tenantId, activeTenant.id));

    const openShifts = await db
      .select()
      .from(cashierShifts)
      .where(
        and(
          eq(cashierShifts.tenantId, activeTenant.id),
          eq(cashierShifts.cashierUserId, dbUser.id),
          eq(cashierShifts.status, 'open')
        )
      );

    const previewRole = req.headers['x-role-preview'] as string | undefined;
    let effectiveRole = activeMembership.role;
    let permissions =
      activeMembership.permissions && activeMembership.permissions.length > 0
        ? activeMembership.permissions
        : ROLE_PERMISSIONS[activeMembership.role as RoleKey] || ROLE_PERMISSIONS.cashier;

    if (activeMembership.role === 'owner' && previewRole && previewRole in ROLE_PERMISSIONS) {
      effectiveRole = previewRole;
      permissions = ROLE_PERMISSIONS[previewRole as RoleKey];
    }

    res.json({
      data: {
        user: dbUser,
        memberships,
        activeTenant,
        activeMembership: {
          ...activeMembership,
          effectiveRole,
          effectivePermissions: permissions,
        },
        branches: tenantBranches,
        openShifts,
      },
    });
  } catch (err) {
    console.error('Error in GET /me:', err);
    res.status(500).json({ error: 'Failed to load account context.' });
  }
});

// GET /api/v1/tenants - List user's businesses
authAndTenantsRouter.get('/tenants', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        tenant: tenants,
        role: tenantUsers.role,
      })
      .from(tenantUsers)
      .innerJoin(tenants, eq(tenantUsers.tenantId, tenants.id))
      .where(and(eq(tenantUsers.email, req.dbUser!.email), eq(tenantUsers.status, 'active')));

    res.json({ data: rows });
  } catch (err) {
    console.error('Error listing tenants:', err);
    res.status(500).json({ error: 'Failed to load tenants.' });
  }
});

// POST /api/v1/tenants - Provision a new independent hardware business tenant
authAndTenantsRouter.post('/tenants', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { name, currency = 'KES', timezone = 'Africa/Nairobi', branchName, branchCode = 'MAIN', deploymentMode = 'centralized', licenseTier = 'standard' } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Business name is required.' });
    }

    const dbUser = req.dbUser!;
    const result = await db.transaction(async (tx) => {
      const slug =
        name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '') +
        '-' +
        Math.floor(1000 + Math.random() * 9000);

      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: name.trim(),
          slug,
          currency,
          timezone,
          deploymentMode,
          licenseTier,
          receiptHeader: name.trim().toUpperCase(),
          email: dbUser.email,
        })
        .returning();

      const resolvedBranchName =
        typeof branchName === 'string' && branchName.trim() ? branchName.trim() : name.trim();

      const [branch] = await tx
        .insert(branches)
        .values({
          tenantId: tenant.id,
          name: resolvedBranchName,
          code: String(branchCode || 'MAIN').trim().toUpperCase(),
        })
        .returning();

      await tx.insert(tenantUsers).values({
        tenantId: tenant.id,
        userId: dbUser.id,
        email: dbUser.email,
        displayName: dbUser.fullName || 'Owner',
        role: 'owner',
        defaultBranchId: branch.id,
        permissions: ROLE_PERMISSIONS.owner,
        status: 'active',
      });

      await tx.insert(unitsOfMeasure).values([
        { tenantId: tenant.id, code: 'PCS', name: 'Piece', precision: 0 },
        { tenantId: tenant.id, code: 'PKT', name: 'Packet', precision: 0 },
        { tenantId: tenant.id, code: 'BOX', name: 'Box', precision: 0 },
        { tenantId: tenant.id, code: 'CTN', name: 'Carton', precision: 0 },
        { tenantId: tenant.id, code: 'DOZ', name: 'Dozen', precision: 0 },
        { tenantId: tenant.id, code: 'PRS', name: 'Pair', precision: 0 },
        { tenantId: tenant.id, code: 'SET', name: 'Set', precision: 0 },
        { tenantId: tenant.id, code: 'BAG', name: 'Bag', precision: 0 },
        { tenantId: tenant.id, code: 'KG', name: 'Kilogram', precision: 2 },
        { tenantId: tenant.id, code: 'MTR', name: 'Metre', precision: 2 },
        { tenantId: tenant.id, code: 'FT', name: 'Foot', precision: 2 },
        { tenantId: tenant.id, code: 'LGH', name: 'Length', precision: 0 },
        { tenantId: tenant.id, code: 'SHT', name: 'Sheet', precision: 0 },
        { tenantId: tenant.id, code: 'ROL', name: 'Roll', precision: 0 },
        { tenantId: tenant.id, code: 'BND', name: 'Bundle', precision: 0 },
        { tenantId: tenant.id, code: 'PLT', name: 'Pallet', precision: 0 },
        { tenantId: tenant.id, code: 'LTR', name: 'Litre', precision: 2 },
        { tenantId: tenant.id, code: 'TIN', name: 'Tin', precision: 0 },
        { tenantId: tenant.id, code: 'BKT', name: 'Bucket', precision: 0 },
        { tenantId: tenant.id, code: 'CAN', name: 'Can / Tube', precision: 0 },
        { tenantId: tenant.id, code: 'DRM', name: 'Drum', precision: 0 },
      ]);

      await tx.insert(categories).values([
        { tenantId: tenant.id, name: 'General Hardware' },
        { tenantId: tenant.id, name: 'Building Materials' },
      ]);

      await tx.insert(auditLogs).values({
        tenantId: tenant.id,
        branchId: branch.id,
        actorUserId: dbUser.id,
        actorEmail: dbUser.email,
        action: 'TENANT_CREATED',
        entityType: 'tenant',
        entityId: tenant.id,
        summary: { name: tenant.name, currency: tenant.currency, deploymentMode },
      });

      return tenant;
    });

    res.status(201).json({ data: result });
  } catch (err) {
    console.error('Error creating tenant:', err);
    res.status(500).json({ error: 'Failed to create business tenant.' });
  }
});

// GET /api/v1/business/settings
authAndTenantsRouter.get('/business/settings', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  res.json({ data: req.tenant });
});

// PATCH /api/v1/business/settings
authAndTenantsRouter.patch(
  '/business/settings',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:settings'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const {
        name,
        currency,
        timezone,
        taxRate,
        taxMode,
        allowNegativeStock,
        enableShifts,
        receiptHeader,
        receiptFooter,
        phone,
        email,
        address,
        taxPin,
        deploymentMode,
        licenseTier,
      } = req.body;

      const [updated] = await db
        .update(tenants)
        .set({
          name: name ?? tenant.name,
          currency: currency ?? tenant.currency,
          timezone: timezone ?? tenant.timezone,
          taxRate: taxRate !== undefined ? String(Number(taxRate).toFixed(2)) : tenant.taxRate,
          taxMode: taxMode === 'inclusive' || taxMode === 'exclusive' ? taxMode : tenant.taxMode,
          allowNegativeStock:
            typeof allowNegativeStock === 'boolean' ? allowNegativeStock : tenant.allowNegativeStock,
          enableShifts: typeof enableShifts === 'boolean' ? enableShifts : tenant.enableShifts,
          receiptHeader: receiptHeader ?? tenant.receiptHeader,
          receiptFooter: receiptFooter ?? tenant.receiptFooter,
          phone: phone ?? tenant.phone,
          email: email ?? tenant.email,
          address: address ?? tenant.address,
          taxPin: taxPin ?? tenant.taxPin,
          deploymentMode: deploymentMode ?? tenant.deploymentMode,
          licenseTier: licenseTier ?? tenant.licenseTier,
        })
        .where(eq(tenants.id, tenant.id))
        .returning();

      await db.insert(auditLogs).values({
        tenantId: tenant.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'BUSINESS_SETTINGS_UPDATED',
        entityType: 'tenant',
        entityId: tenant.id,
        correlationId: req.correlationId || null,
        summary: {
          currency: updated.currency,
          taxRate: updated.taxRate,
          taxMode: updated.taxMode,
          allowNegativeStock: updated.allowNegativeStock,
        },
      });

      res.json({ data: updated });
    } catch (err) {
      console.error('Error updating business settings:', err);
      res.status(500).json({ error: 'Failed to update business settings.' });
    }
  }
);

// GET /api/v1/branches
authAndTenantsRouter.get('/branches', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(branches)
      .where(eq(branches.tenantId, req.tenant!.id))
      .orderBy(branches.code);
    res.json({ data: rows });
  } catch (err) {
    console.error('Error listing branches:', err);
    res.status(500).json({ error: 'Failed to load branches.' });
  }
});

// POST /api/v1/branches
authAndTenantsRouter.post(
  '/branches',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:settings'),
  async (req: AuthRequest, res) => {
    try {
      const { name, code, address, phone } = req.body;
      if (!name || !code) {
        return res.status(400).json({ error: 'Branch name and code are required.' });
      }
      const [created] = await db
        .insert(branches)
        .values({
          tenantId: req.tenant!.id,
          name: name.trim(),
          code: code.trim().toUpperCase(),
          address: address?.trim() || null,
          phone: phone?.trim() || null,
        })
        .returning();

      await db.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        branchId: created.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'BRANCH_CREATED',
        entityType: 'branch',
        entityId: created.id,
        summary: { name: created.name, code: created.code },
      });

      res.status(201).json({ data: created });
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        return res.status(409).json({ error: 'A branch with this code already exists in your business.' });
      }
      console.error('Error creating branch:', err);
      res.status(500).json({ error: 'Failed to create branch.' });
    }
  }
);

// GET /api/v1/users - List tenant staff & permissions
authAndTenantsRouter.get(
  '/users',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:users'),
  async (req: AuthRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(tenantUsers)
        .where(eq(tenantUsers.tenantId, req.tenant!.id))
        .orderBy(desc(tenantUsers.createdAt));
      res.json({ data: rows });
    } catch (err) {
      console.error('Error listing users:', err);
      res.status(500).json({ error: 'Failed to load staff accounts.' });
    }
  }
);

// POST /api/v1/users - Add staff member to business
authAndTenantsRouter.post(
  '/users',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:users'),
  async (req: AuthRequest, res) => {
    try {
      const { email, displayName, role, defaultBranchId, permissions } = req.body;
      if (!email || !displayName || !role) {
        return res.status(400).json({ error: 'Email, display name, and role are required.' });
      }
      if (!(role in ROLE_PERMISSIONS)) {
        return res.status(400).json({ error: 'Invalid role specified.' });
      }
      const rolePerms =
        Array.isArray(permissions) && permissions.length > 0
          ? permissions
          : ROLE_PERMISSIONS[role as RoleKey];

      const [created] = await db
        .insert(tenantUsers)
        .values({
          tenantId: req.tenant!.id,
          email: email.trim().toLowerCase(),
          displayName: displayName.trim(),
          role,
          defaultBranchId: defaultBranchId || null,
          permissions: rolePerms,
          status: 'active',
        })
        .returning();

      await db.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'STAFF_ACCOUNT_CREATED',
        entityType: 'tenant_user',
        entityId: created.id,
        summary: { email: created.email, role: created.role },
      });

      res.status(201).json({ data: created });
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        return res.status(409).json({ error: 'This email is already registered in this business.' });
      }
      console.error('Error creating staff user:', err);
      res.status(500).json({ error: 'Failed to create staff account.' });
    }
  }
);

// PATCH /api/v1/users/:id - Update staff role, permissions, or status
authAndTenantsRouter.patch(
  '/users/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:users'),
  async (req: AuthRequest, res) => {
    try {
      const targetId = req.params.id;
      const { role, permissions, status, displayName, defaultBranchId } = req.body;

      const [existing] = await db
        .select()
        .from(tenantUsers)
        .where(and(eq(tenantUsers.id, targetId), eq(tenantUsers.tenantId, req.tenant!.id)));

      if (!existing) {
        return res.status(404).json({ error: 'Staff member not found.' });
      }

      const nextRole = role && role in ROLE_PERMISSIONS ? role : existing.role;
      const nextPerms = Array.isArray(permissions)
        ? permissions
        : role && role !== existing.role
          ? ROLE_PERMISSIONS[nextRole as RoleKey]
          : existing.permissions;

      const [updated] = await db
        .update(tenantUsers)
        .set({
          role: nextRole,
          permissions: nextPerms,
          status: status === 'active' || status === 'inactive' ? status : existing.status,
          displayName: displayName ?? existing.displayName,
          defaultBranchId: defaultBranchId !== undefined ? defaultBranchId : existing.defaultBranchId,
        })
        .where(and(eq(tenantUsers.id, targetId), eq(tenantUsers.tenantId, req.tenant!.id)))
        .returning();

      await db.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'STAFF_PERMISSIONS_UPDATED',
        entityType: 'tenant_user',
        entityId: updated.id,
        summary: {
          email: updated.email,
          previousRole: existing.role,
          newRole: updated.role,
          status: updated.status,
        },
      });

      res.json({ data: updated });
    } catch (err) {
      console.error('Error updating staff user:', err);
      res.status(500).json({ error: 'Failed to update staff account.' });
    }
  }
);
