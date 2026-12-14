import React, { useState } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  FileCheck,
  Receipt,
  RotateCcw,
  Clock,
  Package,
  Boxes,
  ArrowLeftRight,
  Truck,
  Users,
  Wallet,
  BarChart3,
  ShieldCheck,
  Building2,
  LogOut,
  Menu,
  X,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useWorkspacePanel } from '../ui/Modal';

export type NavSectionKey =
  | 'dashboard'
  | 'pos'
  | 'quotations'
  | 'sales'
  | 'returns'
  | 'shifts'
  | 'products'
  | 'inventory'
  | 'transfers'
  | 'purchasing'
  | 'customers'
  | 'expenses'
  | 'reports'
  | 'admin-users'
  | 'admin-settings'
  | 'admin-audit';

interface NavItem {
  key: NavSectionKey;
  label: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: string;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'Overview', icon: LayoutDashboard },
  { key: 'pos', label: 'POS Counter', group: 'Sales', icon: ShoppingCart, permission: 'pos:sell' },
  { key: 'quotations', label: 'Quotations', group: 'Sales', icon: FileCheck, permission: 'pos:sell' },
  { key: 'sales', label: 'Sales History', group: 'Sales', icon: Receipt },
  { key: 'returns', label: 'Returns & Refunds', group: 'Sales', icon: RotateCcw, permission: 'returns:process' },
  { key: 'shifts', label: 'Cash Register', group: 'Sales', icon: Clock, permission: 'shifts:manage' },
  { key: 'products', label: 'Products & Units', group: 'Inventory', icon: Package },
  { key: 'inventory', label: 'Stock & Ledger', group: 'Inventory', icon: Boxes, permission: 'inventory:view' },
  { key: 'transfers', label: 'Branch Transfers', group: 'Inventory', icon: ArrowLeftRight, permission: 'inventory:transfer' },
  { key: 'purchasing', label: 'Purchasing & GRN', group: 'Purchasing', icon: Truck },
  { key: 'customers', label: 'Customers & Credit', group: 'Customers', icon: Users },
  { key: 'expenses', label: 'Expenses & Payments', group: 'Finance', icon: Wallet },
  { key: 'reports', label: 'Business Reports', group: 'Reports', icon: BarChart3, permission: 'reports:view' },
  { key: 'admin-users', label: 'Users & Roles', group: 'Administration', icon: ShieldCheck, permission: 'admin:users' },
  { key: 'admin-settings', label: 'Business & Tenants', group: 'Administration', icon: Building2, permission: 'admin:settings' },
  { key: 'admin-audit', label: 'Audit Logs', group: 'Administration', icon: ShieldCheck, permission: 'admin:audit' },
];

interface AppShellProps {
  activeNav: NavSectionKey;
  onNavigate: (key: NavSectionKey) => void;
  children: React.ReactNode;
}

export function AppShell({ activeNav, onNavigate, children }: AppShellProps) {
  const {
    dbUser,
    memberships,
    activeTenant,
    activeMembership,
    branches,
    activeBranchId,
    setActiveBranchId,
    openShifts,
    openBranchRegisters,
    rolePreview,
    setRolePreview,
    switchTenant,
    signOut,
    updatePassword,
    hasPermission,
  } = useAuth();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const workspacePanel = useWorkspacePanel();
  const hasActivePanel = Boolean(workspacePanel?.hasActivePanel);
  const setHostEl = workspacePanel?.setHostEl;

  const hasMultipleBranches = branches.length > 1;
  const visibleItems = NAV_ITEMS.filter(
    (item) =>
      (item.key !== 'transfers' || hasMultipleBranches) &&
      (!item.permission || hasPermission(item.permission))
  );
  const groups = Array.from(new Set(visibleItems.map((i) => i.group)));
  const currentItem = NAV_ITEMS.find((i) => i.key === activeNav);
  const activeBranch = branches.find((b) => b.id === activeBranchId);
  const currentBranchShift = openShifts.find((s) => s.branchId === activeBranchId);
  const branchOpenRegister = openBranchRegisters[activeBranchId];
  const otherUserOpenRegister =
    branchOpenRegister && !currentBranchShift ? branchOpenRegister : undefined;

  const handleSelectNav = (key: NavSectionKey) => {
    onNavigate(key);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-slate-900 text-slate-100 flex flex-col border-r border-slate-800 transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center font-display font-bold text-white text-sm shrink-0">
              H
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-base tracking-tight text-white truncate">
                HIMS
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white p-1"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Business Tenant Selector */}
        <div className="px-4 py-3 border-b border-slate-800 space-y-2">
          <label className="block text-[11px] font-medium text-slate-400">Active Business</label>
          <select
            value={activeTenant?.id || ''}
            onChange={(e) => switchTenant(e.target.value)}
            className="w-full bg-slate-800 border border-slate-700 text-slate-100 text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-teal-500"
          >
            {memberships.map((m) => (
              <option key={m.tenantId} value={m.tenantId}>
                {m.tenantName}
              </option>
            ))}
          </select>
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>
              Role: <span className="text-slate-200 font-medium capitalize">{activeMembership?.effectiveRole}</span>
            </span>
            <span className="font-mono">{activeTenant?.currency}</span>
          </div>
        </div>

        {/* Navigation Groups */}
        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {groups.map((group) => (
            <div key={group}>
              <div className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-400">
                {group}
              </div>
              <div className="space-y-0.5">
                {visibleItems
                  .filter((i) => i.group === group)
                  .map((item) => {
                    const Icon = item.icon;
                    const isActive = activeNav === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => handleSelectNav(item.key)}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                          isActive
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </nav>

        {/* User Footer */}
        <div className="p-4 border-t border-slate-800 space-y-3 shrink-0">
          {activeMembership?.role === 'owner' && (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                UAT Role Preview
              </label>
              <select
                value={rolePreview}
                onChange={(e) => setRolePreview(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 text-slate-200 text-xs rounded-lg px-2 py-1.5"
              >
                <option value="">Owner (Full Access)</option>
                <option value="manager">Manager</option>
                <option value="cashier">Cashier</option>
                <option value="storekeeper">Storekeeper</option>
                <option value="procurement">Procurement Officer</option>
                <option value="accountant">Accountant</option>
              </select>
            </div>
          )}
          <details className="text-xs">
            <summary className="cursor-pointer text-teal-300 hover:text-teal-200 font-medium">Change password</summary>
            <form
              className="mt-2 space-y-2"
              onSubmit={async (event) => {
                event.preventDefault();
                setPasswordMessage('');
                if (newPassword.length < 8) {
                  setPasswordMessage('Use at least 8 characters.');
                  return;
                }
                if (newPassword !== confirmPassword) {
                  setPasswordMessage('Passwords do not match.');
                  return;
                }
                setSavingPassword(true);
                try {
                  await updatePassword(newPassword);
                  setNewPassword('');
                  setConfirmPassword('');
                  setPasswordMessage('Password updated successfully.');
                } catch (error) {
                  setPasswordMessage((error as Error).message || 'Unable to update password.');
                } finally {
                  setSavingPassword(false);
                }
              }}
            >
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                aria-label="New password"
                placeholder="New password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-white placeholder:text-slate-400"
              />
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                aria-label="Confirm new password"
                placeholder="Confirm new password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-white placeholder:text-slate-400"
              />
              <button type="submit" disabled={savingPassword} className="rounded-md bg-teal-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                {savingPassword ? 'Updating…' : 'Update password'}
              </button>
              {passwordMessage && <p role="status" className="text-[11px] text-slate-300">{passwordMessage}</p>}
            </form>
          </details>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">
                {dbUser?.fullName || dbUser?.email}
              </div>
              <div className="text-[11px] text-slate-400 truncate">{dbUser?.email}</div>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors shrink-0"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-1.5 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                {currentItem?.group || 'Overview'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 hidden sm:inline shrink-0" />
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {currentItem?.label || 'Dashboard'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Branch Selector (shown only when business has multiple branches) */}
            {hasMultipleBranches && (
              <div className="flex items-center gap-2">
                <label htmlFor="branch-select" className="text-xs text-slate-500 hidden md:inline whitespace-nowrap">
                  Branch
                </label>
                <select
                  id="branch-select"
                  value={activeBranchId}
                  onChange={(e) => setActiveBranchId(e.target.value)}
                  className="bg-slate-50 border border-slate-300 text-slate-900 text-xs font-medium rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-teal-600 max-w-[190px]"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {activeTenant?.enableShifts && (
              <button
                type="button"
                onClick={() => handleSelectNav('shifts')}
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
                  currentBranchShift
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                    : otherUserOpenRegister
                      ? 'border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200'
                      : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                {currentBranchShift
                  ? hasMultipleBranches
                    ? `Register Open (${activeBranch?.code || ''})`
                    : 'Register Open'
                  : otherUserOpenRegister
                    ? `Register Locked · ${otherUserOpenRegister.cashierName || otherUserOpenRegister.cashierEmail}`
                    : 'Register Closed'}
              </button>
            )}

            {hasPermission('pos:sell') && activeNav !== 'pos' && (
              <button
                type="button"
                onClick={() => handleSelectNav('pos')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                Open POS
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          <div ref={setHostEl} className={hasActivePanel ? 'space-y-4' : 'hidden'} />
          <div className={hasActivePanel ? 'hidden' : ''}>{children}</div>
        </main>
      </div>
    </div>
  );
}
