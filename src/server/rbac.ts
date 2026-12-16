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

export function isRoleKey(role: unknown): role is RoleKey {
  return (
    typeof role === 'string' &&
    Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, role)
  );
}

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
    'customers:credit',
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
  customPermissions: string[] | null = null
): PermissionKey[] {
  // Owners always retain the complete permission set.
  if (role === 'owner') return [...ROLE_PERMISSIONS.owner];

  // New and migrated memberships use the stored array as an explicit
  // allow-list. An empty array therefore means no permissions, not defaults.
  if (Array.isArray(customPermissions)) {
    const valid = new Set<string>(ALL_PERMISSIONS);
    return Array.from(
      new Set(customPermissions.filter((permission): permission is PermissionKey =>
        valid.has(permission)
      ))
    );
  }

  // Only memberships that have not yet been migrated use role defaults.
  return [...(isRoleKey(role) ? ROLE_PERMISSIONS[role] : ROLE_PERMISSIONS.cashier)];
}
