export type RoleKey =
  | 'owner'
  | 'manager'
  | 'cashier'
  | 'storekeeper'
  | 'procurement'
  | 'accountant';

export const ALL_PERMISSIONS = [
  'pos:sell',
  'pos:discount',
  'pos:reprint',
  'sales:view',
  'sales:edit',
  'returns:view',
  'returns:process',
  'shifts:manage',
  'inventory:view',
  'inventory:adjust',
  'inventory:transfer',
  'products:manage',
  'purchasing:manage',
  'purchasing:receive',
  'customers:manage',
  'customers:credit',
  'expenses:manage',
  'reports:view',
  'reports:financial',
  'admin:users',
  'admin:settings',
  'admin:audit',
  'admin:tenants',
] as const;

export type PermissionKey = (typeof ALL_PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<RoleKey, PermissionKey[]> = {
  owner: [...ALL_PERMISSIONS],
  manager: [
    'pos:sell',
    'pos:discount',
    'pos:reprint',
    'sales:view',
    'returns:view',
    'returns:process',
    'shifts:manage',
    'inventory:view',
    'inventory:adjust',
    'inventory:transfer',
    'products:manage',
    'purchasing:manage',
    'purchasing:receive',
    'customers:manage',
    'customers:credit',
    'expenses:manage',
    'reports:view',
    'reports:financial',
    'admin:users',
    'admin:audit',
  ],
  cashier: [
    'pos:sell',
    'pos:reprint',
    'sales:view',
    'returns:view',
    'shifts:manage',
    'inventory:view',
    'customers:manage',
  ],
  storekeeper: [
    'inventory:view',
    'inventory:adjust',
    'inventory:transfer',
    'products:manage',
    'purchasing:receive',
    'reports:view',
  ],
  procurement: [
    'inventory:view',
    'products:manage',
    'purchasing:manage',
    'purchasing:receive',
    'reports:view',
  ],
  accountant: [
    'inventory:view',
    'customers:manage',
    'sales:view',
    'returns:view',
    'expenses:manage',
    'reports:view',
    'reports:financial',
    'admin:audit',
  ],
};

export function resolveEffectivePermissions(
  role: string,
  customPermissions: string[] = []
): PermissionKey[] {
  // Owners retain the complete permission set. For every other role, the
  // stored permissions array is the effective allow-list, not an additive
  // extension of role defaults. This lets an administrator revoke inherited
  // permissions as well as grant additional ones.
  if (role === 'owner') return [...ROLE_PERMISSIONS.owner];

  const valid = new Set<string>(ALL_PERMISSIONS);
  if (Array.isArray(customPermissions) && customPermissions.length > 0) {
    return Array.from(
      new Set(customPermissions.filter((permission): permission is PermissionKey =>
        valid.has(permission)
      ))
    );
  }

  // Compatibility for memberships created before explicit permission lists
  // were stored. New/updated staff records persist their effective list.
  return [...(ROLE_PERMISSIONS[(role as RoleKey)] ?? ROLE_PERMISSIONS.cashier)];
}
