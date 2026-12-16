
import { and, eq, sql } from 'drizzle-orm';

import { db } from '../db/index.ts';
import {
  auditLogs,
  branches,
  categories,
  tenants,
  tenantUsers,
  unitsOfMeasure,
} from '../db/schema.ts';

import type { DbUser } from './middleware.ts';
import { ROLE_PERMISSIONS } from './rbac.ts';

/**
 * Creates the platform's first business when no tenant exists.
 *
 * Security rules:
 * - The authenticated user creating the first business becomes its owner.
 * - A user is never automatically attached to another user's business.
 * - Existing active membership is returned only when it belongs to this user.
 * - If another business already exists, this function returns null.
 *
 * Initial data:
 * - One MAIN branch.
 * - Essential units of measure.
 * - Basic product categories.
 *
 * No demo transactions, products, customers, suppliers, or stock are created.
 *
 * The PostgreSQL advisory transaction lock prevents simultaneous first-time
 * registrations from creating multiple initial businesses.
 */
export async function bootstrapInitialTenantIfEmpty(
  user: DbUser
): Promise<string | null> {
  if (!user.id || !user.uid || !user.email?.trim()) {
    throw new Error('A valid authenticated user is required to create a business.');
  }

  const normalizedEmail = user.email.trim().toLowerCase();

  // The common path is an already-registered user. Check before taking the
  // global first-business lock so routine sign-ins do not serialize with each
  // other or with a first-time business registration.
  const [existingMembership] = await db
    .select({ tenantId: tenantUsers.tenantId })
    .from(tenantUsers)
    .where(
      and(
        eq(tenantUsers.userId, user.id),
        eq(tenantUsers.status, 'active')
      )
    )
    .limit(1);

  if (existingMembership) {
    return existingMembership.tenantId;
  }

  return db.transaction(async (tx) => {
    // Serialize first-tenant creation across concurrent requests and instances.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(741852963)`
    );

    // Return an existing active membership belonging to this authenticated user.
    const [existingMembership] = await tx
      .select({
        tenantId: tenantUsers.tenantId,
      })
      .from(tenantUsers)
      .where(
        and(
          eq(tenantUsers.userId, user.id),
          eq(tenantUsers.status, 'active')
        )
      )
      .limit(1);

    if (existingMembership) {
      return existingMembership.tenantId;
    }

    // Never attach a new user to an arbitrary existing business.
    const [existingTenant] = await tx
      .select({
        id: tenants.id,
      })
      .from(tenants)
      .limit(1);

    if (existingTenant) {
      return null;
    }

    const displayName =
      user.fullName?.trim() ||
      normalizedEmail.split('@')[0] ||
      'Business Owner';

    const businessName = `${displayName} Hardware Business`;

    const slugName = businessName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80);

    // The user ID makes this slug unique and deterministic for this account.
    const slug = `${slugName || 'hardware-business'}-${user.id}`;

    // 1. Create the business.
    const [tenant] = await tx
      .insert(tenants)
      .values({
        name: businessName,
        slug,
        deploymentMode: 'centralized',
        licenseTier: 'standard',
        status: 'active',
        currency: 'KES',
        timezone: 'Africa/Nairobi',
        receiptHeader: businessName.toUpperCase(),
      })
      .returning();

    if (!tenant) {
      throw new Error('Failed to create the initial business.');
    }

    // 2. Create exactly one branch.
    const [mainBranch] = await tx
      .insert(branches)
      .values({
        tenantId: tenant.id,
        name: 'Main Branch',
        code: 'MAIN',
      })
      .returning();

    if (!mainBranch) {
      throw new Error('Failed to create the main branch.');
    }

    // 3. Register the authenticated creator as the business owner.
    await tx.insert(tenantUsers).values({
      tenantId: tenant.id,
      userId: user.id,
      email: normalizedEmail,
      displayName,
      role: 'owner',
      defaultBranchId: mainBranch.id,
      permissions: ROLE_PERMISSIONS.owner,
      status: 'active',
    });

    // 4. Create standard units of measure.
    // These are reference data, not demo inventory or transactions.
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

    // 5. Create basic categories without inserting sample products.
    await tx.insert(categories).values([
      {
        tenantId: tenant.id,
        name: 'General Hardware',
      },
      {
        tenantId: tenant.id,
        name: 'Building Materials',
      },
    ]);

    // 6. Record the business creation in the audit log.
    await tx.insert(auditLogs).values({
      tenantId: tenant.id,
      branchId: mainBranch.id,
      actorUserId: user.id,
      actorEmail: normalizedEmail,
      action: 'TENANT_PROVISIONED',
      entityType: 'tenant',
      entityId: tenant.id,
      summary: {
        businessName: tenant.name,
        ownerEmail: normalizedEmail,
        branchesCreated: 1,
        demoDataCreated: false,
      },
    });

    return tenant.id;
  });
}
