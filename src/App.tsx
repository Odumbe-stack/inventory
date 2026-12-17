import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/ui/Toast';
import { WorkspacePanelProvider } from './components/ui/Modal';
import { AppShell, NavSectionKey } from './components/layout/AppShell';
import { SignInScreen } from './features/SignInScreen';
import { BusinessOnboarding } from './features/BusinessOnboarding';

// Keep the initial workspace bundle small. Each major screen is downloaded only
// when the user opens it, instead of loading every feature during sign-in.
const DashboardView = lazy(() => import('./features/DashboardView').then((m) => ({ default: m.DashboardView })));
const PosView = lazy(() => import('./features/PosView').then((m) => ({ default: m.PosView })));
const QuotationsView = lazy(() => import('./features/QuotationsView').then((m) => ({ default: m.QuotationsView })));
const SalesAndReturnsView = lazy(() => import('./features/SalesAndReturnsView').then((m) => ({ default: m.SalesAndReturnsView })));
const ShiftsView = lazy(() => import('./features/ShiftsView').then((m) => ({ default: m.ShiftsView })));
const ProductsAndUnitsView = lazy(() => import('./features/ProductsAndUnitsView').then((m) => ({ default: m.ProductsAndUnitsView })));
const InventoryView = lazy(() => import('./features/InventoryView').then((m) => ({ default: m.InventoryView })));
const PurchasingView = lazy(() => import('./features/PurchasingView').then((m) => ({ default: m.PurchasingView })));
const CustomersView = lazy(() => import('./features/CustomersView').then((m) => ({ default: m.CustomersView })));
const ExpensesView = lazy(() => import('./features/ExpensesView').then((m) => ({ default: m.ExpensesView })));
const ReportsView = lazy(() => import('./features/ReportsView').then((m) => ({ default: m.ReportsView })));
const AdminView = lazy(() => import('./features/AdminView').then((m) => ({ default: m.AdminView })));

function SectionLoading() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-live="polite">
      <div className="text-sm font-medium text-slate-600">Loading section...</div>
    </div>
  );
}

function BusinessWorkspace() {
  const { authUser, activeTenant, branches, loading, authError, signOut, hasPermission, onboardingRequired } = useAuth();
  const restoredNavigationKey = useRef<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavSectionKey>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('invoice')) return 'sales';
    }
    return 'dashboard';
  });

  // Restore the last workspace section per signed-in user and business.
  // sessionStorage is tab-scoped and stores navigation only, never credentials or payment state.
  const navigationStorageKey = authUser && activeTenant
    ? `gbmp:last-section:${authUser.uid}:${activeTenant.id}`
    : null;

  useLayoutEffect(() => {
    if (!navigationStorageKey) {
      restoredNavigationKey.current = null;
      return;
    }

    if (restoredNavigationKey.current !== navigationStorageKey) {
      const legacyNavigationStorageKey = authUser && activeTenant
        ? `hims:last-section:${authUser.uid}:${activeTenant.id}`
        : null;
      const savedSection =
        window.sessionStorage.getItem(navigationStorageKey) ||
        (legacyNavigationStorageKey
          ? window.sessionStorage.getItem(legacyNavigationStorageKey)
          : null);
      const validSections: NavSectionKey[] = [
        'dashboard', 'pos', 'quotations', 'sales', 'returns', 'shifts',
        'products', 'inventory', 'transfers', 'purchasing', 'customers',
        'expenses', 'reports', 'admin-users', 'admin-settings', 'admin-audit',
      ];
      const requiredPermission: Partial<Record<NavSectionKey, string>> = {
        pos: 'pos:sell',
        quotations: 'pos:sell',
        returns: 'returns:process',
        inventory: 'inventory:view',
        transfers: 'inventory:transfer',
        reports: 'reports:view',
        'admin-users': 'admin:users',
        'admin-settings': 'admin:settings',
        'admin-audit': 'admin:audit',
      };
      const savedPermission = savedSection ? requiredPermission[savedSection as NavSectionKey] : undefined;
      const savedSectionIsAllowed = !savedPermission || hasPermission(savedPermission);
      if (savedSection && validSections.includes(savedSection as NavSectionKey) && savedSectionIsAllowed) {
        setActiveNav(savedSection as NavSectionKey);
      }
      restoredNavigationKey.current = navigationStorageKey;
      return;
    }

    window.sessionStorage.setItem(navigationStorageKey, activeNav);
  }, [navigationStorageKey, activeNav, hasPermission]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Loading workspace...</div>
      </div>
    );
  }

  if (!authUser) {
    return <SignInScreen />;
  }

  if (onboardingRequired) {
    return <BusinessOnboarding />;
  }

  if (authError && !activeTenant) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-red-200 rounded-xl p-6 text-center space-y-3">
          <h2 className="font-display font-semibold text-base text-slate-900">
            Unable to load business workspace
          </h2>
          <p className="text-xs text-red-700">{authError}</p>
          <button
            type="button"
            onClick={signOut}
            className="inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
          >
            Sign out &amp; switch account
          </button>
        </div>
      </div>
    );
  }

  const renderSection = () => {
    switch (activeNav) {
      case 'dashboard':
        return <DashboardView onNavigate={setActiveNav} />;
      case 'pos':
        return <PosView onNavigate={setActiveNav} />;
      case 'quotations':
        return <QuotationsView />;
      case 'sales':
        return <SalesAndReturnsView initialTab="sales" onNavigate={setActiveNav} />;
      case 'returns':
        return <SalesAndReturnsView initialTab="returns" onNavigate={setActiveNav} />;
      case 'shifts':
        return <ShiftsView />;
      case 'products':
        return <ProductsAndUnitsView />;
      case 'inventory':
        return <InventoryView initialTab="balances" />;
      case 'transfers':
        return <InventoryView initialTab={branches.length > 1 ? 'transfers' : 'balances'} />;
      case 'purchasing':
        return <PurchasingView />;
      case 'customers':
        return <CustomersView />;
      case 'expenses':
        return <ExpensesView />;
      case 'reports':
        return <ReportsView />;
      case 'admin-users':
        return <AdminView initialTab="users" />;
      case 'admin-settings':
        return <AdminView initialTab="settings" />;
      case 'admin-audit':
        return <AdminView initialTab="audit" />;
      default:
        return <DashboardView onNavigate={setActiveNav} />;
    }
  };

  if (activeNav === 'pos') {
    return (
      <Suspense fallback={<SectionLoading />}>
        <PosView onNavigate={setActiveNav} />
      </Suspense>
    );
  }

  return (
    <AppShell activeNav={activeNav} onNavigate={setActiveNav}>
      <Suspense fallback={<SectionLoading />}>{renderSection()}</Suspense>
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <WorkspacePanelProvider>
          <BusinessWorkspace />
        </WorkspacePanelProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
