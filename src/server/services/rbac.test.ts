import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_PERMISSIONS, isRoleKey, ROLE_PERMISSIONS, resolveEffectivePermissions } from '../rbac.ts';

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

test('role validation accepts only own keys from the role permission map', () => {
  assert.equal(isRoleKey('owner'), true);
  assert.equal(isRoleKey('cashier'), true);
  assert.equal(isRoleKey('__proto__'), false);
  assert.equal(isRoleKey('constructor'), false);
  assert.equal(isRoleKey('toString'), false);
  assert.equal(isRoleKey(null), false);
  assert.equal(isRoleKey(42), false);
});

test('unknown and inherited role names safely fall back to cashier permissions', () => {
  assert.deepEqual(resolveEffectivePermissions('__proto__'), [...ROLE_PERMISSIONS.cashier]);
  assert.deepEqual(resolveEffectivePermissions('constructor'), [...ROLE_PERMISSIONS.cashier]);
  assert.deepEqual(resolveEffectivePermissions('toString'), [...ROLE_PERMISSIONS.cashier]);
});
