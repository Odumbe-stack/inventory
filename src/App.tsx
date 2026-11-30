import { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/ui/Toast';
import { WorkspacePanelProvider } from './components/ui/Modal';
import { AppShell, NavSectionKey } from './components/layout/AppShell';
import { SignInScreen } from './features/SignInScreen';
import { DashboardView } from './features/DashboardView';
import { PosView } from './features/PosView';
import { QuotationsView } from './features/QuotationsView';
import { SalesAndReturnsView } from './features/SalesAndReturnsView';
import { ShiftsView } from './features/ShiftsView';
import { ProductsAndUnitsView } from './features/ProductsAndUnitsView';
import { InventoryView } from './features/InventoryView';
import { PurchasingView } from './features/PurchasingView';
import { CustomersView } from './features/CustomersView';
import { ExpensesView } from './features/ExpensesView';
import { ReportsView } from './features/ReportsView';
import { AdminView } from './features/AdminView';

function HimsWorkspace() {
  const { authUser, activeTenant, branches, loading, authError, signOut } = useAuth();
  const [activeNav, setActiveNav] = useState<NavSectionKey>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('invoice')) return 'sales';
    }
    return 'dashboard';
  });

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
    return <PosView onNavigate={setActiveNav} />;
  }

  return (
    <AppShell activeNav={activeNav} onNavigate={setActiveNav}>
      {renderSection()}
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <WorkspacePanelProvider>
          <HimsWorkspace />
        </WorkspacePanelProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
