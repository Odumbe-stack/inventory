import { Router } from 'express';
import { createClient } from '@supabase/supabase-js';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  categories,
  tenants,
  tenantUsers,
  tenantUserBranches,
  unitsOfMeasure,
  users,
} from '../../db/schema.ts';
import { AuthRequest, requireAuth, requirePermission, requireTenantContext } from '../middleware.ts';
import { ALL_PERMISSIONS, isRoleKey, PermissionKey, resolveEffectivePermissions, ROLE_PERMISSIONS, RoleKey } from '../rbac.ts';
import { isOnboardingEnabledIndustry } from '../../platform/industryRegistry.ts';
import {
  enrichShiftsWithCarryover,
  getNextShiftFloatsByBranch,
  reconcileNegativeShiftBalances,
} from '../services/shiftCarryover.ts';

export const authAndTenantsRouter = Router();

// GET /api/v1/auth/config - Public browser Supabase Auth configuration (never returns service role key)
authAndTenantsRouter.get('/auth/config', (_req, res) => {
  const urlCandidates = [process.env.SUPABASE_URL, process.env.VITE_SUPABASE_URL];
  const keyCandidates = [
    process.env.SUPABASE_ANON_KEY,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.VITE_SUPABASE_ANON_KEY,
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  ];

  const supabaseUrl =
    urlCandidates
      .map((v) => (v || '').trim())
      .find((v) => {
        try {
          const parsed = new URL(v);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      }) || '';

  const supabaseAnonKey =
    keyCandidates
      .map((v) => (v || '').trim())
      .find((v) => Boolean(v) && !/\s/.test(v)) || '';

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
        industryKey: tenants.industryKey,
      })
      .from(tenantUsers)
      .innerJoin(tenants, eq(tenantUsers.tenantId, tenants.id))
      .where(and(eq(tenantUsers.email, dbUser.email), eq(tenantUsers.status, 'active')));

    const requestedTenantId = req.headers['x-tenant-id'] as string | undefined;
    const requestedMembership = requestedTenantId
      ? memberships.find((m) => m.tenantId === requestedTenantId)
      : undefined;

    // Never silently fall back to another business when the client explicitly
    // requests a tenant. This keeps /me consistent with requireTenantContext.
    if (requestedTenantId && !requestedMembership) {
      return res.status(403).json({ error: 'Access denied for the requested business tenant.' });
    }

    const activeMembership = requestedMembership || memberships[0];

    if (!activeMembership) {
      // Inactive memberships may represent revoked access or a pending invitation.
      // Never convert them into a new-business onboarding path.
      const [inactiveMembership] = await db
        .select({ id: tenantUsers.id })
        .from(tenantUsers)
        .where(
          and(
            eq(tenantUsers.email, dbUser.email),
            ne(tenantUsers.status, 'active')
          )
        )
        .limit(1);

      if (inactiveMembership) {
        return res.status(403).json({
          error: 'Your business membership is inactive or awaiting activation. Contact the business administrator.',
        });
      }

      return res.json({
        data: {
          user: dbUser,
          memberships: [],
          onboardingRequired: true,
        },
      });
    }

    const [activeTenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, activeMembership.tenantId));

    if (!activeTenant || activeTenant.status !== 'active') {
      return res.status(403).json({ error: 'Business account is inactive or unavailable.' });
    }

    const tenantBranches = await db
      .select()
      .from(branches)
      .where(eq(branches.tenantId, activeTenant.id));

    // /me is also used to bootstrap the client UI, so it must apply the same
    // branch visibility rules as the tenant-scoped API routes. Owners and
    // managers can see every branch; other staff see only assigned branches.
    const branchAccessAll =
      activeMembership.role === 'owner' || activeMembership.role === 'manager';
    let allowedBranchIds = tenantBranches.map((branch) => branch.id);
    if (!branchAccessAll) {
      const assignments = await db
        .select({ branchId: tenantUserBranches.branchId })
        .from(tenantUserBranches)
        .where(
          and(
            eq(tenantUserBranches.tenantId, activeTenant.id),
            eq(tenantUserBranches.tenantUserId, activeMembership.id)
          )
        );
      allowedBranchIds = assignments.map((assignment) => assignment.branchId);
    }
    const allowedBranchSet = new Set(allowedBranchIds);
    const visibleBranches = tenantBranches.filter((branch) => allowedBranchSet.has(branch.id));

    await reconcileNegativeShiftBalances(
      activeTenant.id,
      branchAccessAll ? undefined : allowedBranchIds
    );

    const openShiftRows = allowedBranchIds.length
      ? await db
          .select({
            shift: cashierShifts,
            cashierEmail: users.email,
            cashierName: users.fullName,
          })
          .from(cashierShifts)
          .innerJoin(users, eq(cashierShifts.cashierUserId, users.id))
          .where(
            and(
              eq(cashierShifts.tenantId, activeTenant.id),
              eq(cashierShifts.status, 'open'),
              inArray(cashierShifts.branchId, allowedBranchIds)
            )
          )
          .orderBy(desc(cashierShifts.openedAt))
      : [];

    const flatOpenRows = openShiftRows.map((r) => ({
      ...r.shift,
      cashierEmail: r.cashierEmail,
      cashierName: r.cashierName,
    }));
    const enrichedOpenRows = await enrichShiftsWithCarryover(activeTenant.id, flatOpenRows);
    const visibleOpenRows = enrichedOpenRows.filter((row) => allowedBranchSet.has(row.branchId));

    const openShifts = visibleOpenRows.filter((r) => r.cashierUserId === dbUser.id);

    const openBranchRegisters: Record<string, typeof openShifts[number]> = {};
    for (const r of visibleOpenRows) {
      if (!openBranchRegisters[r.branchId]) {
        openBranchRegisters[r.branchId] = r;
      }
    }

    const nextShiftFloats = await getNextShiftFloatsByBranch(
      activeTenant.id,
      visibleBranches.map((b) => b.id)
    );

    const previewRole = req.headers['x-role-preview'] as string | undefined;
    let effectiveRole = activeMembership.role;
    let permissions = resolveEffectivePermissions(
      activeMembership.role,
      activeMembership.permissions
    );

    if (activeMembership.role === 'owner' && isRoleKey(previewRole)) {
      effectiveRole = previewRole;
      permissions = ROLE_PERMISSIONS[previewRole];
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
        branches: visibleBranches,
        openShifts,
        openBranchRegisters,
        nextShiftFloats,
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

// POST /api/v1/tenants - Provision a business with an explicitly selected industry.
authAndTenantsRouter.post('/tenants', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      name,
      industryKey,
      currency = 'KES',
      timezone = 'Africa/Nairobi',
      branchName,
      branchCode = 'MAIN',
      deploymentMode = 'centralized',
      licenseTier = 'standard',
    } = req.body;

    if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > 160) {
      return res.status(400).json({ error: 'A business name between 1 and 160 characters is required.' });
    }
    if (!isOnboardingEnabledIndustry(industryKey)) {
      return res.status(400).json({
        error: 'Choose an industry currently enabled for onboarding.',
      });
    }
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
      return res.status(400).json({ error: 'Currency must be a valid three-letter code.' });
    }
    if (typeof timezone !== 'string' || timezone.length > 80) {
      return res.status(400).json({ error: 'A valid timezone is required.' });
    }
    const resolvedBranchCode = String(branchCode || 'MAIN').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,12}$/.test(resolvedBranchCode)) {
      return res.status(400).json({ error: 'Branch code must be 2–12 letters, numbers, hyphens or underscores.' });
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
          industryKey,
          currency,
          timezone,
          deploymentMode,
          licenseTier,
          enableShifts: industryKey === 'hardware_retail',
          receiptHeader: name.trim().toUpperCase(),
          receiptFooter: industryKey === 'hardware_retail'
            ? 'Goods once sold are subject to store return policy.'
            : 'Thank you for your business.',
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
          code: resolvedBranchCode,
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

      if (industryKey === 'hardware_retail') {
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
      }

      await tx.insert(auditLogs).values({
        tenantId: tenant.id,
        branchId: branch.id,
        actorUserId: dbUser.id,
        actorEmail: dbUser.email,
        action: 'TENANT_CREATED',
        entityType: 'tenant',
        entityId: tenant.id,
        summary: {
          name: tenant.name,
          industryKey,
          currency: tenant.currency,
          deploymentMode,
          referenceProfile: industryKey === 'hardware_retail' ? 'hardware_retail' : 'minimal',
        },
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
    const conditions = [
      eq(branches.tenantId, req.tenant!.id),
      eq(branches.isActive, true),
    ];
    if (!req.branchAccessAll) {
      if (!req.branchIds?.length) return res.json({ data: [] });
      conditions.push(inArray(branches.id, req.branchIds));
    }
    const rows = await db
      .select()
      .from(branches)
      .where(and(...conditions))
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
      await db
        .update(tenantUsers)
        .set({ status: 'active' })
        .where(
          and(
            eq(tenantUsers.tenantId, req.tenant!.id),
            eq(tenantUsers.role, 'owner'),
            ne(tenantUsers.status, 'active')
          )
        );

      const rows = await db
        .select()
        .from(tenantUsers)
        .where(eq(tenantUsers.tenantId, req.tenant!.id))
        .orderBy(desc(tenantUsers.createdAt));
      const membershipIds = rows.map((row) => row.id);
      const assignments = membershipIds.length
        ? await db.select().from(tenantUserBranches).where(
            and(
              eq(tenantUserBranches.tenantId, req.tenant!.id),
              inArray(tenantUserBranches.tenantUserId, membershipIds)
            )
          )
        : [];
      const branchIdsByMembership = new Map<string, string[]>();
      for (const assignment of assignments) {
        const existingIds = branchIdsByMembership.get(assignment.tenantUserId) || [];
        existingIds.push(assignment.branchId);
        branchIdsByMembership.set(assignment.tenantUserId, existingIds);
      }
      res.json({
        data: rows.map((row) => ({
          ...row,
          branchIds: branchIdsByMembership.get(row.id) || [],
        })),
      });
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
      const { email, displayName, password, role, defaultBranchId, branchIds, permissions, authorizeSaleEdit, authorizeRegisterManage } = req.body;
      if (!email || !displayName || !role || typeof password !== 'string') {
        return res.status(400).json({ error: 'Email, display name, role, and an initial password are required.' });
      }
      if (password.length < 8 || password.length > 128) {
        return res.status(400).json({ error: 'Initial password must be between 8 and 128 characters.' });
      }
      const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
      const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
      if (!supabaseUrl || !serviceRoleKey) {
        return res.status(503).json({ error: 'Secure staff account provisioning is not configured. Contact the system administrator.' });
      }
      const authAdmin = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      });
      if (!isRoleKey(role)) {
        return res.status(400).json({ error: 'Invalid role specified.' });
      }
      if (role === 'owner' && req.effectiveRole !== 'owner') {
        return res.status(403).json({ error: 'Only the business owner can assign the Owner role.' });
      }
      if (defaultBranchId) {
        const validDefault = await db
          .select({ id: branches.id })
          .from(branches)
          .where(and(
            eq(branches.id, defaultBranchId),
            eq(branches.tenantId, req.tenant!.id),
            eq(branches.isActive, true)
          ));
        if (!validDefault.length) {
          return res.status(400).json({ error: 'Default branch must be an active branch in this business.' });
        }
      }

      const validPermSet = new Set<string>(ALL_PERMISSIONS);
      const requestedPerms = Array.isArray(permissions)
        ? permissions.filter((p): p is PermissionKey => typeof p === 'string' && validPermSet.has(p))
        : null;

      const requestsSalesEdit =
        authorizeSaleEdit === true || Boolean(requestedPerms && requestedPerms.includes('sales:edit'));
      if (requestsSalesEdit && role !== 'owner' && req.effectiveRole !== 'owner') {
        return res.status(403).json({
          error: 'Only the business owner can authorize sale editing permission.',
        });
      }

      let assignedBranchIds: string[] = [];
      if (role !== 'owner' && role !== 'manager') {
        const requestedBranchIds = Array.isArray(branchIds)
          ? Array.from(new Set(branchIds.filter((id): id is string => typeof id === 'string')))
          : defaultBranchId
            ? [defaultBranchId]
            : [];
        if (requestedBranchIds.length === 0) {
          const [firstBranch] = await db
            .select({ id: branches.id })
            .from(branches)
            .where(and(eq(branches.tenantId, req.tenant!.id), eq(branches.isActive, true)))
            .orderBy(branches.createdAt)
            .limit(1);
          if (firstBranch) requestedBranchIds.push(firstBranch.id);
        }
        if (requestedBranchIds.length === 0) {
          return res.status(400).json({ error: 'Assign this staff member to at least one active branch.' });
        }
        const validBranches = await db
          .select({ id: branches.id })
          .from(branches)
          .where(and(
            eq(branches.tenantId, req.tenant!.id),
            eq(branches.isActive, true),
            inArray(branches.id, requestedBranchIds)
          ));
        if (validBranches.length !== requestedBranchIds.length) {
          return res.status(400).json({ error: 'One or more selected branches are invalid or inactive.' });
        }
        assignedBranchIds = requestedBranchIds;
      }

      const selectedDefaultBranchId =
        assignedBranchIds.length > 0
          ? (defaultBranchId && assignedBranchIds.includes(defaultBranchId) ? defaultBranchId : assignedBranchIds[0])
          : defaultBranchId || null;

      const basePerms =
        requestedPerms !== null
          ? Array.from(new Set(requestedPerms))
          : [...ROLE_PERMISSIONS[role]];
      let rolePerms =
        authorizeSaleEdit === true && !basePerms.includes('sales:edit')
          ? [...basePerms, 'sales:edit']
          : basePerms;
      if (authorizeRegisterManage === true && !rolePerms.includes('shifts:manage')) {
        rolePerms = [...rolePerms, 'shifts:manage'];
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const { data: authCreated, error: authCreateError } = await authAdmin.auth.admin.createUser({
        email: normalizedEmail,
        password,
        email_confirm: true,
        user_metadata: { full_name: displayName.trim() },
      });
      if (authCreateError || !authCreated.user) {
        console.error('Supabase Auth staff provisioning failed:', authCreateError?.message);
        return res.status(400).json({ error: authCreateError?.message || 'Unable to create staff login.' });
      }

      let created: typeof tenantUsers.$inferSelect;
      try {
        const [row] = await db
          .insert(tenantUsers)
          .values({
            tenantId: req.tenant!.id,
            email: normalizedEmail,
            displayName: displayName.trim(),
            role,
            defaultBranchId: selectedDefaultBranchId,
            permissions: rolePerms,
            permissionsInitialized: true,
            branchAssignmentsInitialized: true,
            status: 'active',
          })
          .returning();
        created = row;
      } catch (databaseError) {
        await authAdmin.auth.admin.deleteUser(authCreated.user.id);
        throw databaseError;
      }

      if (assignedBranchIds.length > 0) {
        await db.insert(tenantUserBranches).values(
          assignedBranchIds.map((branchId) => ({
            tenantId: req.tenant!.id,
            tenantUserId: created.id,
            branchId,
          }))
        );
      }

      await db.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'STAFF_ACCOUNT_CREATED',
        entityType: 'tenant_user',
        entityId: created.id,
        summary: {
          email: created.email,
          role: created.role,
          salesEditAuthorized: created.permissions.includes('sales:edit'),
        },
      });

      res.status(201).json({ data: { ...created, branchIds: assignedBranchIds } });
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
      const { role, permissions, status, displayName, defaultBranchId, branchIds, authorizeSaleEdit, authorizeRegisterManage } = req.body;

      const [existing] = await db
        .select()
        .from(tenantUsers)
        .where(and(eq(tenantUsers.id, targetId), eq(tenantUsers.tenantId, req.tenant!.id)));

      if (!existing) {
        return res.status(404).json({ error: 'Staff member not found.' });
      }
      if (defaultBranchId) {
        const validDefault = await db
          .select({ id: branches.id })
          .from(branches)
          .where(and(
            eq(branches.id, defaultBranchId),
            eq(branches.tenantId, req.tenant!.id),
            eq(branches.isActive, true)
          ));
        if (!validDefault.length) {
          return res.status(400).json({ error: 'Default branch must be an active branch in this business.' });
        }
      }

      const nextRole: RoleKey = isRoleKey(role)
        ? role
        : isRoleKey(existing.role)
          ? existing.role
          : 'cashier';
      if ((existing.role === 'owner' || nextRole === 'owner') && req.effectiveRole !== 'owner') {
        return res.status(403).json({
          error: 'Only the business owner can modify owner accounts or assign the Owner role.',
        });
      }

      if (existing.role === 'owner' && status === 'inactive') {
        return res.status(403).json({
          error: 'The owner account cannot be deactivated.',
        });
      }

      const isSelfTarget =
        existing.userId === req.dbUser!.id ||
        existing.email.toLowerCase() === req.dbUser!.email.toLowerCase();

      if (status === 'inactive' && isSelfTarget) {
        return res.status(422).json({
          error: 'You cannot deactivate your own active account.',
        });
      }

      if (existing.role === 'owner' && nextRole !== 'owner') {
        const activeOwners = await db
          .select({ id: tenantUsers.id })
          .from(tenantUsers)
          .where(
            and(
              eq(tenantUsers.tenantId, req.tenant!.id),
              eq(tenantUsers.role, 'owner'),
              eq(tenantUsers.status, 'active')
            )
          );
        if (isSelfTarget || activeOwners.length <= 1) {
          return res.status(403).json({
            error: 'Cannot remove the Owner role from your own account or the last active owner.',
          });
        }
      }

      const validPermSet = new Set<string>(ALL_PERMISSIONS);
      const sanitizedRequestedPerms = Array.isArray(permissions)
        ? Array.from(
            new Set(
              permissions.filter(
                (p): p is PermissionKey => typeof p === 'string' && validPermSet.has(p)
              )
            )
          )
        : null;

      const existingHadSalesEdit =
        existing.role === 'owner' || (existing.permissions || []).includes('sales:edit');
      const existingHadRegisterManage =
        existing.role === 'owner' ||
        (isRoleKey(existing.role) && ROLE_PERMISSIONS[existing.role].includes('shifts:manage')) ||
        (existing.permissions || []).includes('shifts:manage');

      let nextPerms: string[];
      if (typeof authorizeSaleEdit === 'boolean') {
        if (authorizeSaleEdit !== existingHadSalesEdit && req.effectiveRole !== 'owner') {
          return res.status(403).json({
            error: 'Only the business owner can grant or revoke sale editing permission.',
          });
        }
        const seedPerms =
          sanitizedRequestedPerms ||
          (existing.permissions && existing.permissions.length > 0
            ? existing.permissions
            : ROLE_PERMISSIONS[nextRole]);
        if (authorizeSaleEdit || nextRole === 'owner') {
          nextPerms = Array.from(new Set([...seedPerms, 'sales:edit']));
        } else {
          nextPerms = seedPerms.filter((p) => p !== 'sales:edit');
        }
      } else if (sanitizedRequestedPerms) {
        const nextHasSalesEdit = nextRole === 'owner' || sanitizedRequestedPerms.includes('sales:edit');
        if (nextHasSalesEdit !== existingHadSalesEdit && req.effectiveRole !== 'owner') {
          return res.status(403).json({
            error: 'Only the business owner can grant or revoke sale editing permission.',
          });
        }
        nextPerms =
          nextRole === 'owner'
            ? Array.from(new Set([...sanitizedRequestedPerms, 'sales:edit']))
            : sanitizedRequestedPerms;
      } else if (role && role !== existing.role) {
        const baseRolePerms = [...ROLE_PERMISSIONS[nextRole]];
        if (existingHadSalesEdit && req.effectiveRole === 'owner' && !baseRolePerms.includes('sales:edit')) {
          baseRolePerms.push('sales:edit');
        }
        if (existingHadRegisterManage && !baseRolePerms.includes('shifts:manage')) {
          baseRolePerms.push('shifts:manage');
        }
        nextPerms = baseRolePerms;
      } else {
        nextPerms = existing.permissions;
      }

      if (typeof authorizeRegisterManage === 'boolean') {
        if (authorizeRegisterManage || nextRole === 'owner' || ROLE_PERMISSIONS[nextRole].includes('shifts:manage')) {
          nextPerms = Array.from(new Set([...nextPerms, 'shifts:manage']));
        } else {
          nextPerms = nextPerms.filter((p) => p !== 'shifts:manage');
        }
      }

      const nextStatus =
        nextRole === 'owner'
          ? 'active'
          : status === 'active' || status === 'inactive'
            ? status
            : existing.status;

      let nextBranchIds: string[] = [];
      if (nextRole !== 'owner' && nextRole !== 'manager') {
        const currentAssignments = await db
          .select({ branchId: tenantUserBranches.branchId })
          .from(tenantUserBranches)
          .where(and(
            eq(tenantUserBranches.tenantId, req.tenant!.id),
            eq(tenantUserBranches.tenantUserId, existing.id)
          ));
        const requested = Array.isArray(branchIds)
          ? Array.from(new Set(branchIds.filter((id): id is string => typeof id === 'string')))
          : currentAssignments.map((assignment) => assignment.branchId);
        if (requested.length > 0) {
          const validBranches = await db
            .select({ id: branches.id })
            .from(branches)
            .where(and(
              eq(branches.tenantId, req.tenant!.id),
              eq(branches.isActive, true),
              inArray(branches.id, requested)
            ));
          if (validBranches.length !== requested.length) {
            return res.status(400).json({ error: 'One or more selected branches are invalid or inactive.' });
          }
          nextBranchIds = requested;
        } else {
          const fallbackId = defaultBranchId !== undefined ? defaultBranchId : existing.defaultBranchId;
          if (fallbackId) {
            const validBranch = await db
              .select({ id: branches.id })
              .from(branches)
              .where(and(
                eq(branches.id, fallbackId),
                eq(branches.tenantId, req.tenant!.id),
                eq(branches.isActive, true)
              ));
            if (validBranch.length) nextBranchIds = [fallbackId];
          }
        }
        if (nextBranchIds.length === 0) {
          return res.status(400).json({ error: 'Assign this staff member to at least one active branch.' });
        }
      }

      const nextDefaultBranchId =
        nextBranchIds.length > 0
          ? (defaultBranchId && nextBranchIds.includes(defaultBranchId)
              ? defaultBranchId
              : existing.defaultBranchId && nextBranchIds.includes(existing.defaultBranchId)
                ? existing.defaultBranchId
                : nextBranchIds[0])
          : (defaultBranchId !== undefined ? defaultBranchId : existing.defaultBranchId);

      const [updated] = await db
        .update(tenantUsers)
        .set({
          role: nextRole,
          permissions: nextPerms,
          permissionsInitialized: true,
          status: nextStatus,
          displayName: displayName ?? existing.displayName,
          defaultBranchId: nextDefaultBranchId,
          branchAssignmentsInitialized: true,
        })
        .where(and(eq(tenantUsers.id, targetId), eq(tenantUsers.tenantId, req.tenant!.id)))
        .returning();

      await db.delete(tenantUserBranches).where(
        and(
          eq(tenantUserBranches.tenantId, req.tenant!.id),
          eq(tenantUserBranches.tenantUserId, existing.id)
        )
      );
      if (nextBranchIds.length > 0) {
        await db.insert(tenantUserBranches).values(
          nextBranchIds.map((branchId) => ({
            tenantId: req.tenant!.id,
            tenantUserId: existing.id,
            branchId,
          }))
        );
      }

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
          salesEditAuthorized: updated.role === 'owner' || updated.permissions.includes('sales:edit'),
          registerManageAuthorized:
            updated.role === 'owner' ||
            (isRoleKey(updated.role) && ROLE_PERMISSIONS[updated.role].includes('shifts:manage')) ||
            updated.permissions.includes('shifts:manage'),
        },
      });

      res.json({ data: { ...updated, branchIds: nextBranchIds } });
    } catch (err) {
      console.error('Error updating staff user:', err);
      res.status(500).json({ error: 'Failed to update staff account.' });
    }
  }
);
