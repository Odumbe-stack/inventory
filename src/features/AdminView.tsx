import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Search, Building2, Download, ShieldCheck, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ALL_PERMISSIONS } from '../server/rbac.ts';
import { useToast } from '../components/ui/Toast';
import { formatDateTime } from '../utils/formatters';
import type { AuditLog } from '../types/hims';
import { MpesaSettingsPanel } from './MpesaSettingsPanel';

interface StaffRow {
  id: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  permissions: string[];
  branchIds?: string[];
  defaultBranchId?: string | null;
  createdAt: string;
}

export function AdminView({ initialTab = 'users' }: { initialTab?: 'users' | 'settings' | 'audit' | 'sql' }) {
  const { activeTenant, activeMembership, dbUser, branches, memberships, apiFetch, refreshSession, switchTenant } = useAuth();
  const { showToast } = useToast();
  const isOwner = activeMembership?.effectiveRole === 'owner';

  const [tab, setTab] = useState<'users' | 'settings' | 'audit' | 'sql'>(initialTab);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditFilter, setAuditFilter] = useState('');

  // SQL Console state
  const [sqlQuery, setSqlQuery] = useState('SELECT * FROM products LIMIT 50;');
  const [sqlResult, setSqlResult] = useState<{ rows: any[]; rowCount: number; fields: string[] } | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [runningSql, setRunningSql] = useState(false);
  const [exportingSql, setExportingSql] = useState(false);

  // New staff form
  const [staffEmail, setStaffEmail] = useState('');
  const [staffName, setStaffName] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffRole, setStaffRole] = useState('cashier');
  const [staffBranchIds, setStaffBranchIds] = useState<string[]>([]);
  const [permissionDrafts, setPermissionDrafts] = useState<Record<string, string[]>>({});
  const [branchDrafts, setBranchDrafts] = useState<Record<string, string[]>>({});
  const [staffAllowSaleEdit, setStaffAllowSaleEdit] = useState(false);
  const [staffAllowRegister, setStaffAllowRegister] = useState(false);

  // Business settings form
  const [bizName, setBizName] = useState(activeTenant?.name || '');
  const [currency, setCurrency] = useState(activeTenant?.currency || 'KES');
  const [timezone, setTimezone] = useState(activeTenant?.timezone || 'Africa/Nairobi');
  const [taxRate, setTaxRate] = useState(activeTenant?.taxRate || '16.00');
  const [taxMode, setTaxMode] = useState<'inclusive' | 'exclusive'>(
    activeTenant?.taxMode || 'inclusive'
  );
  const [allowNegativeStock, setAllowNegativeStock] = useState(
    activeTenant?.allowNegativeStock || false
  );
  const [enableShifts, setEnableShifts] = useState(activeTenant?.enableShifts ?? true);
  const [deploymentMode, setDeploymentMode] = useState(
    activeTenant?.deploymentMode || 'centralized'
  );
  const [receiptHeader, setReceiptHeader] = useState(activeTenant?.receiptHeader || '');
  const [receiptFooter, setReceiptFooter] = useState(activeTenant?.receiptFooter || '');

  // New branch form
  const [showAddBranch, setShowAddBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchCode, setNewBranchCode] = useState('');
  const [newBranchAddress, setNewBranchAddress] = useState('');

  // New Tenant provisioning
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantCurrency, setNewTenantCurrency] = useState('KES');
  const [newTenantMode, setNewTenantMode] = useState('centralized');
  const hasMultipleBranches = branches.length > 1;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (staffBranchIds.length === 0 && branches.length > 0) {
      setStaffBranchIds([branches[0].id]);
    }
  }, [branches, staffBranchIds.length]);

  useEffect(() => {
    if (activeTenant) {
      setBizName(activeTenant.name);
      setCurrency(activeTenant.currency);
      setTimezone(activeTenant.timezone);
      setTaxRate(activeTenant.taxRate);
      setTaxMode(activeTenant.taxMode);
      setAllowNegativeStock(activeTenant.allowNegativeStock);
      setEnableShifts(activeTenant.enableShifts);
      setDeploymentMode(activeTenant.deploymentMode);
      setReceiptHeader(activeTenant.receiptHeader);
      setReceiptFooter(activeTenant.receiptFooter);
    }
  }, [activeTenant]);

  const loadAdminData = useCallback(async () => {
    try {
      if (tab === 'users') {
        const res = await apiFetch<{ data: StaffRow[] }>('/users');
        setStaff(res.data);
      } else if (tab === 'audit') {
        const res = await apiFetch<{ data: AuditLog[] }>(
          `/audit-logs${auditFilter ? `?action=${encodeURIComponent(auditFilter)}` : ''}`
        );
        setAuditLogs(res.data);
      }
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load administration data.', 'error');
    }
  }, [tab, apiFetch, auditFilter, showToast]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/users', {
        method: 'POST',
        body: JSON.stringify({
          email: staffEmail,
          displayName: staffName,
          password: staffPassword,
          role: staffRole,
          branchIds: ['owner', 'manager'].includes(staffRole) ? [] : staffBranchIds,
          defaultBranchId: staffBranchIds[0] || null,
          authorizeSaleEdit: isOwner ? staffAllowSaleEdit : false,
          authorizeRegisterManage: staffAllowRegister,
        }),
      });
      showToast('Staff account created. Share the initial password securely and ask the staff member to change it.');
      setStaffEmail('');
      setStaffName('');
      setStaffPassword('');
      setStaffAllowSaleEdit(false);
      setStaffAllowRegister(false);
      setStaffBranchIds(branches[0]?.id ? [branches[0].id] : []);
      await loadAdminData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to add staff member.', 'error');
    }
  };

  const handleUpdateStaff = async (
    id: string,
    patch: { role?: string; status?: string; authorizeSaleEdit?: boolean; authorizeRegisterManage?: boolean; branchIds?: string[]; defaultBranchId?: string | null; permissions?: string[] }
  ) => {
    try {
      await apiFetch(`/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      showToast(
        patch.authorizeSaleEdit !== undefined
          ? patch.authorizeSaleEdit
            ? 'Sale editing permission granted.'
            : 'Sale editing permission revoked.'
          : patch.authorizeRegisterManage !== undefined
            ? patch.authorizeRegisterManage
              ? 'Cash register permission granted.'
              : 'Cash register permission revoked.'
            : 'Staff access updated.'
      );
      await loadAdminData();
      await refreshSession();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to update staff.', 'error');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/business/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: bizName,
          currency,
          timezone,
          taxRate,
          taxMode,
          allowNegativeStock,
          enableShifts,
          deploymentMode,
          receiptHeader,
          receiptFooter,
        }),
      });
      showToast('Business configuration saved.');
      await refreshSession();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save business settings.', 'error');
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/branches', {
        method: 'POST',
        body: JSON.stringify({
          name: newBranchName,
          code: newBranchCode,
          address: newBranchAddress,
        }),
      });
      showToast('Branch created.');
      setNewBranchName('');
      setNewBranchCode('');
      setNewBranchAddress('');
      await refreshSession();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to create branch.', 'error');
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ data: { id: string; name: string } }>('/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: newTenantName,
          currency: newTenantCurrency,
          deploymentMode: newTenantMode,
        }),
      });
      showToast(`Provisioned new isolated business: ${res.data.name}`);
      setNewTenantName('');
      await refreshSession();
      switchTenant(res.data.id);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to provision tenant.', 'error');
    }
  };

  const tz = activeTenant?.timezone || 'Africa/Nairobi';

  return (
    <div className="space-y-6">
      <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            tab === 'users' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Users &amp; RBAC
        </button>
        <button
          type="button"
          onClick={() => setTab('settings')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            tab === 'settings' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          {hasMultipleBranches ? 'Business, Branches & Tenants' : 'Business & Tenants'}
        </button>
        <button
          type="button"
          onClick={() => setTab('audit')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            tab === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Audit Logs
        </button>
        <button
          type="button"
          onClick={() => setTab('sql')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
            tab === 'sql' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          SQL Console
        </button>
      </div>

      {tab === 'users' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display font-semibold text-sm text-slate-900">
                  Staff Accounts &amp; Role Assignments
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Editing completed sales is restricted to the Owner unless explicitly authorized below.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">Staff Member</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Assigned Branches</th>
                    <th className="px-4 py-3 font-medium">Register Access</th>
                    <th className="px-4 py-3 font-medium">Edit Sales Access</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {staff.map((s) => {
                    const isStaffOwner = s.role === 'owner';
                    const isSelf =
                      Boolean(dbUser?.email) &&
                      s.email.toLowerCase() === dbUser!.email.toLowerCase();
                    const activeOwnerCount = staff.filter(
                      (u) => u.role === 'owner' && u.status === 'active'
                    ).length;
                    const cannotDemoteOwner =
                      isStaffOwner && (isSelf || activeOwnerCount <= 1);
                    const cannotDeactivate =
                      s.status === 'active' && (isStaffOwner || isSelf);
                    const hasRoleDefaultRegister =
                      isStaffOwner || s.role === 'cashier' || s.role === 'manager';
                    const hasRegisterAccess =
                      hasRoleDefaultRegister || (s.permissions || []).includes('shifts:manage');
                    const hasSalesEdit = isStaffOwner || (s.permissions || []).includes('sales:edit');
                    return (
                      <tr key={s.id}>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{s.displayName}</div>
                          <div className="text-slate-500">{s.email}</div>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={s.role}
                            disabled={(!isOwner && isStaffOwner) || cannotDemoteOwner}
                            title={
                              cannotDemoteOwner
                                ? 'The active Owner role cannot be removed from your account or the sole owner.'
                                : undefined
                            }
                            onChange={(e) => {
                              const nextRole = e.target.value;
                              setBranchDrafts((current) => {
                                const next = { ...current };
                                delete next[s.id];
                                return next;
                              });
                              setPermissionDrafts((current) => {
                                const next = { ...current };
                                delete next[s.id];
                                return next;
                              });
                              const nextBranchIds = ['owner', 'manager'].includes(nextRole)
                                ? []
                                : (s.branchIds?.length ? s.branchIds : branches[0]?.id ? [branches[0].id] : []);
                              handleUpdateStaff(s.id, {
                                role: nextRole,
                                branchIds: nextBranchIds,
                                defaultBranchId: nextBranchIds[0] || s.defaultBranchId || null,
                              });
                            }}
                            className="border border-slate-300 rounded px-2 py-1 text-xs capitalize disabled:bg-slate-100 disabled:text-slate-600"
                          >
                            {isOwner && <option value="owner">Owner</option>}
                            <option value="manager">Manager</option>
                            <option value="cashier">Cashier</option>
                            <option value="storekeeper">Storekeeper</option>
                            <option value="procurement">Procurement</option>
                            <option value="accountant">Accountant</option>
                          </select>
                          <details className="mt-2">
                            <summary className="cursor-pointer text-[10px] font-semibold text-blue-700 hover:text-blue-900">
                              Manage permissions
                            </summary>
                            {isStaffOwner ? (
                              <p className="mt-1 text-[10px] text-slate-500">Owner accounts always retain all permissions.</p>
                            ) : (
                              <div className="mt-2 space-y-2">
                                <select
                                  multiple
                                  aria-label={`Permissions for ${s.displayName}`}
                                  value={permissionDrafts[s.id] ?? s.permissions ?? []}
                                  onChange={(e) => setPermissionDrafts((current) => ({
                                    ...current,
                                    [s.id]: Array.from(e.target.selectedOptions, (option) => option.value),
                                  }))}
                                  className="w-52 min-h-36 border border-slate-300 rounded px-2 py-1 text-[10px]"
                                >
                                  {ALL_PERMISSIONS.map((permission) => (
                                    <option key={permission} value={permission}>
                                      {permission.replace(/[:_]/g, ' ')}
                                    </option>
                                  ))}
                                </select>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateStaff(s.id, {
                                      permissions: permissionDrafts[s.id] ?? s.permissions ?? [],
                                    })}
                                    className="rounded bg-blue-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-blue-700"
                                  >
                                    Save permissions
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPermissionDrafts((current) => {
                                      const next = { ...current };
                                      delete next[s.id];
                                      return next;
                                    })}
                                    className="text-[10px] text-slate-500 hover:text-slate-800"
                                  >
                                    Reset
                                  </button>
                                </div>
                                <p className="text-[9px] text-slate-500">Hold Ctrl (Windows) or Command (Mac) to select multiple permissions. An empty selection removes all non-owner permissions.</p>
                              </div>
                            )}
                          </details>
                        </td>
                        <td className="px-4 py-3 min-w-48">
                          {['owner', 'manager'].includes(s.role) ? (
                            <span className="text-[11px] font-semibold text-teal-800">All branches</span>
                          ) : (
                            <>
                            <select
                              multiple
                              aria-label={`Assigned branches for ${s.displayName}`}
                              value={branchDrafts[s.id] ?? s.branchIds ?? []}
                              onChange={(e) => setBranchDrafts((current) => ({
                                ...current,
                                [s.id]: Array.from(e.target.selectedOptions, (option) => option.value),
                              }))}
                              className="w-40 min-h-16 border border-slate-300 rounded px-2 py-1 text-[11px]"
                            >
                              {branches.map((branch) => (
                                <option key={branch.id} value={branch.id}>{branch.name}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={(branchDrafts[s.id] ?? s.branchIds ?? []).length === 0}
                              onClick={() => {
                                const nextIds = branchDrafts[s.id] ?? s.branchIds ?? [];
                                handleUpdateStaff(s.id, {
                                  branchIds: nextIds,
                                  defaultBranchId: nextIds.includes(s.defaultBranchId || '')
                                    ? s.defaultBranchId
                                    : nextIds[0] || null,
                                });
                              }}
                              className="mt-1 rounded border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-700 disabled:opacity-40"
                            >
                              Save branches
                            </button>
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {hasRoleDefaultRegister ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded px-2 py-0.5 capitalize">
                              <ShieldCheck className="w-3 h-3" />
                              {s.role} (Default)
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateStaff(s.id, {
                                  authorizeRegisterManage: !hasRegisterAccess,
                                })
                              }
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                                hasRegisterAccess
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                  : 'bg-slate-50 border-slate-300 text-slate-600 hover:bg-slate-100'
                              }`}
                              title={
                                hasRegisterAccess
                                  ? 'Click to revoke cash register open/close permission'
                                  : 'Click to grant permission to open and close cash register'
                              }
                            >
                              {hasRegisterAccess ? (
                                <>
                                  <ShieldCheck className="w-3 h-3" />
                                  Permitted · Revoke
                                </>
                              ) : (
                                <>
                                  <Lock className="w-3 h-3" />
                                  No Access · Grant
                                </>
                              )}
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {isStaffOwner ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded px-2 py-0.5">
                              <ShieldCheck className="w-3 h-3" />
                              Owner (Always)
                            </span>
                          ) : isOwner ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateStaff(s.id, { authorizeSaleEdit: !hasSalesEdit })
                              }
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                                hasSalesEdit
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                  : 'bg-slate-50 border-slate-300 text-slate-600 hover:bg-slate-100'
                              }`}
                              title={
                                hasSalesEdit
                                  ? 'Click to revoke sale editing authorization'
                                  : 'Click to authorize editing completed sales'
                              }
                            >
                              {hasSalesEdit ? (
                                <>
                                  <ShieldCheck className="w-3 h-3" />
                                  Authorized · Revoke
                                </>
                              ) : (
                                <>
                                  <Lock className="w-3 h-3" />
                                  Locked · Authorize
                                </>
                              )}
                            </button>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border ${
                                hasSalesEdit
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-slate-50 border-slate-200 text-slate-500'
                              }`}
                            >
                              {hasSalesEdit ? 'Owner Authorized' : 'Owner Only'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 capitalize font-medium">
                          <span className={s.status === 'active' ? 'text-emerald-700' : 'text-red-700'}>
                            {s.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {isStaffOwner && s.status === 'active' ? (
                            <span
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-teal-200 bg-teal-50 text-[11px] font-semibold text-teal-800"
                              title="The owner account cannot be deactivated."
                            >
                              <Lock className="w-3 h-3" />
                              Protected
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={(!isOwner && isStaffOwner) || cannotDeactivate}
                              title={
                                isSelf && s.status === 'active'
                                  ? 'You cannot deactivate your own active account.'
                                  : undefined
                              }
                              onClick={() =>
                                handleUpdateStaff(s.id, {
                                  status: s.status === 'active' ? 'inactive' : 'active',
                                })
                              }
                              className="px-2.5 py-1 border border-slate-300 rounded text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              {s.status === 'active' ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <form
            onSubmit={handleAddStaff}
            className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
          >
            <h3 className="font-display font-semibold text-sm text-slate-900">
              Invite / Assign Staff User
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                placeholder="e.g., Jane Njeri"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Staff Email</label>
              <input
                type="email"
                required
                value={staffEmail}
                onChange={(e) => setStaffEmail(e.target.value)}
                placeholder="staff@company.co.ke"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Initial Password</label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={staffPassword}
                onChange={(e) => setStaffPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
              <p className="mt-1 text-[10px] text-slate-500">Give this password to the staff member privately. They can change it after signing in.</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <select
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="manager">Manager</option>
                <option value="cashier">Cashier</option>
                <option value="storekeeper">Storekeeper</option>
                <option value="procurement">Procurement Officer</option>
                <option value="accountant">Accountant</option>
                {isOwner && <option value="owner">Owner</option>}
              </select>
            </div>
            {!['owner', 'manager'].includes(staffRole) && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Branches</label>
                <select
                  multiple
                  required
                  value={staffBranchIds}
                  onChange={(e) => setStaffBranchIds(Array.from(e.target.selectedOptions, (option) => option.value))}
                  className="w-full min-h-24 border border-slate-300 rounded-lg px-2 py-2 text-xs"
                >
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>{branch.name}</option>
                  ))}
                </select>
                <p className="mt-1 text-[10px] text-slate-500">Hold Ctrl (Windows) or Command (Mac) to select multiple branches.</p>
              </div>
            )}
            {!['owner', 'cashier', 'manager'].includes(staffRole) && (
              <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={staffAllowRegister}
                  onChange={(e) => setStaffAllowRegister(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">Permit opening &amp; closing register</span>
                  <span className="text-[11px] text-slate-500">
                    Allows this staff member to open, operate, and close the cash register.
                  </span>
                </span>
              </label>
            )}
            {isOwner && staffRole !== 'owner' && (
              <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={staffAllowSaleEdit}
                  onChange={(e) => setStaffAllowSaleEdit(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700"
                />
                <span>
                  <span className="font-medium text-slate-900 block">Authorize editing completed sales</span>
                  <span className="text-[11px] text-slate-500">
                    Allows this user to modify past receipts, items, and payments.
                  </span>
                </span>
              </label>
            )}
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              <Plus className="w-4 h-4" />
              Add Staff User
            </button>
          </form>
        </div>
      )}

      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <h3 className="font-display font-semibold text-sm text-slate-900">
              Business Profile &amp; Operational Policies
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Business Name</label>
                <input
                  type="text"
                  required
                  value={bizName}
                  onChange={(e) => setBizName(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Currency Code</label>
                <input
                  type="text"
                  required
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Timezone</label>
                <input
                  type="text"
                  required
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tax Rate (%)</label>
                <input
                  type="number"
                  step="0.01"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tax Treatment</label>
                <select
                  value={taxMode}
                  onChange={(e) => setTaxMode(e.target.value as 'inclusive' | 'exclusive')}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  <option value="inclusive">Tax Inclusive</option>
                  <option value="exclusive">Tax Exclusive</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Deployment Mode</label>
                <select
                  value={deploymentMode}
                  onChange={(e) => setDeploymentMode(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  <option value="centralized">Centralized Multi-Tenant</option>
                  <option value="dedicated">Dedicated Customer Installation</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={allowNegativeStock}
                  onChange={(e) => setAllowNegativeStock(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Allow negative stock sales (disabled by default per core business rule)
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={enableShifts}
                  onChange={(e) => setEnableShifts(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Require open cash register for POS checkout
              </label>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Receipt Header</label>
              <input
                type="text"
                value={receiptHeader}
                onChange={(e) => setReceiptHeader(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Receipt Footer</label>
              <input
                type="text"
                value={receiptFooter}
                onChange={(e) => setReceiptFooter(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>

            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Save Business Configuration
            </button>
          </form>

          <div className="lg:col-span-5 space-y-6">
            {/* Store Location / Branches */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display font-semibold text-sm text-slate-900">
                  {hasMultipleBranches ? `Business Branches (${branches.length})` : 'Store Location'}
                </h3>
                {!hasMultipleBranches && (
                  <span className="text-[11px] font-medium text-teal-700">
                    Single-store (No branches)
                  </span>
                )}
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {branches.map((b) => (
                  <div key={b.id} className="py-2.5 flex justify-between">
                    <div>
                      <div className="font-medium text-slate-900">{b.name}</div>
                      <div className="text-slate-500">{b.address || '-'}</div>
                    </div>
                    <div className="font-mono font-semibold text-slate-700">{b.code}</div>
                  </div>
                ))}
              </div>
              {!hasMultipleBranches && !showAddBranch ? (
                <button
                  type="button"
                  onClick={() => setShowAddBranch(true)}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline"
                >
                  + Add another branch later
                </button>
              ) : (
                <form onSubmit={handleCreateBranch} className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-slate-800">Add Branch</div>
                    {!hasMultipleBranches && (
                      <button
                        type="button"
                        onClick={() => setShowAddBranch(false)}
                        className="text-[11px] text-slate-500 hover:text-slate-700"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Code (BR02)"
                      value={newBranchCode}
                      onChange={(e) => setNewBranchCode(e.target.value)}
                      className="border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono uppercase"
                    />
                    <input
                      type="text"
                      required
                      placeholder="Branch Name"
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      className="col-span-2 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <input
                    type="text"
                    placeholder="Address"
                    value={newBranchAddress}
                    onChange={(e) => setNewBranchAddress(e.target.value)}
                    className="w-full border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    className="w-full py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                  >
                    Create Branch
                  </button>
                </form>
              )}
            </div>

            {/* Multi-Tenant Provisioner */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-teal-700" />
                <h3 className="font-display font-semibold text-sm text-slate-900">
                  Provision Isolated Tenant Business ({memberships.length})
                </h3>
              </div>
              <p className="text-xs text-slate-500">
                Create a separate commercial hardware tenant with isolated SKUs, inventory balances,
                receipts, and financial reports.
              </p>
              <form onSubmit={handleCreateTenant} className="space-y-2.5">
                <input
                  type="text"
                  required
                  placeholder="New Business Name (e.g., Rift Valley Timber)"
                  value={newTenantName}
                  onChange={(e) => setNewTenantName(e.target.value)}
                  className="w-full border border-slate-300 rounded px-3 py-2 text-xs"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    placeholder="Currency (KES/USD)"
                    value={newTenantCurrency}
                    onChange={(e) => setNewTenantCurrency(e.target.value.toUpperCase())}
                    className="border border-slate-300 rounded px-3 py-2 text-xs font-mono"
                  />
                  <select
                    value={newTenantMode}
                    onChange={(e) => setNewTenantMode(e.target.value)}
                    className="border border-slate-300 rounded px-2.5 py-2 text-xs"
                  >
                    <option value="centralized">Centralized</option>
                    <option value="dedicated">Dedicated</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="w-full py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  Provision New Tenant
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {tab === 'settings' && <MpesaSettingsPanel />}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div className="text-xs text-slate-600">
              Append-only security and operational audit trail for {activeTenant?.name}
            </div>
            <div className="relative w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                placeholder="Filter by action, entity, or actor..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Entity</th>
                  <th className="px-4 py-3 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                      {formatDateTime(log.createdAt, tz)}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{log.actorEmail || 'system'}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      {log.action}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">
                      {log.entityType}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-600 max-w-md truncate">
                      {log.summary ? JSON.stringify(log.summary) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'sql' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h3 className="font-display font-semibold text-sm text-slate-900">Online PostgreSQL SQL Console</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Execute SQL queries online or download a complete schema + data SQL file to migrate to Supabase.
              </p>
            </div>
            <button
              type="button"
              disabled={exportingSql}
              onClick={async () => {
                setExportingSql(true);
                try {
                  const res = await apiFetch<{
                    data: { filename: string; totalRows: number; sql: string };
                  }>('/admin/export-sql');
                  const blob = new Blob([res.data.sql], { type: 'application/sql;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = res.data.filename;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                  showToast(`Exported ${res.data.totalRows} rows to ${res.data.filename}.`);
                } catch (err: unknown) {
                  showToast((err as Error)?.message || 'Failed to export migration SQL.', 'error');
                } finally {
                  setExportingSql(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {exportingSql ? 'Exporting SQL...' : 'Download Migration SQL (.sql)'}
            </button>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setRunningSql(true);
              setSqlError(null);
              setSqlResult(null);
              try {
                const res = await apiFetch<{
                  data: { rows: any[]; rowCount: number; fields: string[] };
                }>('/admin/sql-execute', {
                  method: 'POST',
                  body: JSON.stringify({ query: sqlQuery }),
                });
                setSqlResult(res.data);
                showToast(`Query executed successfully (${res.data.rowCount} rows).`);
              } catch (err: unknown) {
                setSqlError((err as Error)?.message || 'SQL execution failed.');
              } finally {
                setRunningSql(false);
              }
            }}
            className="space-y-3"
          >
            <div className="flex flex-wrap gap-2">
              {[
                'SELECT * FROM products LIMIT 25;',
                'SELECT * FROM sales ORDER BY created_at DESC LIMIT 25;',
                'SELECT * FROM quotations LIMIT 25;',
                'SELECT * FROM inventory_balances LIMIT 25;',
                'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 25;',
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setSqlQuery(sample)}
                  className="px-2.5 py-1 text-[11px] font-mono bg-slate-100 hover:bg-slate-200 text-slate-700 rounded border border-slate-200"
                >
                  {sample.slice(0, 32)}...
                </button>
              ))}
            </div>

            <textarea
              rows={5}
              value={sqlQuery}
              onChange={(e) => setSqlQuery(e.target.value)}
              placeholder="Enter SQL query e.g. SELECT * FROM products;"
              className="w-full font-mono text-xs bg-slate-900 text-emerald-400 p-3.5 rounded-xl border border-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
            />

            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500">
                Authorized for business owners / platform administrators.
              </span>
              <button
                type="submit"
                disabled={runningSql}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
              >
                {runningSql ? 'Executing Query...' : 'Run SQL Query'}
              </button>
            </div>
          </form>

          {sqlError && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs font-mono text-red-800">
              {sqlError}
            </div>
          )}

          {sqlResult && (
            <div className="space-y-2 pt-2 border-t border-slate-200">
              <div className="flex items-center justify-between text-xs text-slate-600 font-medium">
                <span>Result: {sqlResult.rowCount} rows returned</span>
              </div>
              <div className="max-h-96 overflow-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs font-mono border-collapse">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 sticky top-0">
                      {sqlResult.fields.map((f) => (
                        <th key={f} className="px-3 py-2 font-semibold whitespace-nowrap">
                          {f}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sqlResult.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        {sqlResult.fields.map((f) => (
                          <td key={f} className="px-3 py-2 text-slate-800 whitespace-nowrap max-w-xs truncate">
                            {row[f] !== null && row[f] !== undefined
                              ? typeof row[f] === 'object'
                                ? JSON.stringify(row[f])
                                : String(row[f])
                              : 'NULL'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
