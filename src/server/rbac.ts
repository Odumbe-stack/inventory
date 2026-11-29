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
  'sales:edit',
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
  const base = ROLE_PERMISSIONS[(role as RoleKey)] ?? ROLE_PERMISSIONS.cashier;
  if (!customPermissions || customPermissions.length === 0) {
    return base;
  }
  const merged = new Set<PermissionKey>([...base, ...(customPermissions as PermissionKey[])]);
  return Array.from(merged);
}
