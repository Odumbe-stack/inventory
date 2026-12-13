import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_PERMISSIONS, ROLE_PERMISSIONS, resolveEffectivePermissions } from '../rbac.ts';

test('custom permission lists replace role defaults instead of merging with them', () => {
  const permissions = resolveEffectivePermissions('cashier', ['inventory:view']);
  assert.deepEqual(permissions, ['inventory:view']);
  assert.equal(permissions.includes('pos:sell'), false);
});

test('an empty custom permission list revokes all non-owner permissions', () => {
  assert.deepEqual(resolveEffectivePermissions('manager', []), []);
});

test('owners retain all permissions regardless of stored overrides', () => {
  assert.deepEqual(resolveEffectivePermissions('owner', []), [...ALL_PERMISSIONS]);
});

test('unknown custom permissions are discarded', () => {
  assert.deepEqual(
    resolveEffectivePermissions('cashier', ['inventory:view', 'not-a-real-permission']),
    ['inventory:view']
  );
});

test('role defaults remain available when no explicit list exists', () => {
  assert.deepEqual(resolveEffectivePermissions('cashier', null), [...ROLE_PERMISSIONS.cashier]);
});
