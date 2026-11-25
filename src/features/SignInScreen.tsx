import { useAuth } from '../context/AuthContext';
import { ShieldCheck, Boxes, ShoppingCart, BarChart3 } from 'lucide-react';

export function SignInScreen() {
  const { signInWithGoogle, authError } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
        <div className="lg:col-span-7 p-8 lg:p-10 flex flex-col justify-between bg-slate-900 text-slate-100">
          <div>
            <div className="flex items-center gap-3 mb-8">
              <div className="w-9 h-9 rounded-lg bg-teal-600 flex items-center justify-center font-display font-bold text-white">
                H
              </div>
              <span className="font-display font-bold text-xl tracking-tight text-white">HIMS</span>
            </div>
            <h1 className="font-display text-3xl font-bold text-white tracking-tight leading-tight text-balance">
              Hardware Inventory Management &amp; Point of Sale
            </h1>
            <p className="mt-4 text-sm text-slate-300 leading-relaxed max-w-md">
              Built for commercial hardware retailers managing cement, steel, electrical cable,
              paint, timber, and plumbing stock across units of measure.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-slate-300 border-t border-slate-800 pt-6">
            <div className="flex items-start gap-2.5">
              <ShoppingCart className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Transactional POS</div>
                <div className="text-slate-400 mt-0.5">Split payments, unit pricing &amp; receipts</div>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Boxes className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Unit Ledger Control</div>
                <div className="text-slate-400 mt-0.5">Rolls, pallets, tins &amp; base stock reconciliation</div>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <BarChart3 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Margin &amp; Shift Reports</div>
                <div className="text-slate-400 mt-0.5">Gross profit snapshots &amp; cash variance</div>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">Multi-Tenant Isolation</div>
                <div className="text-slate-400 mt-0.5">RBAC permissions &amp; append-only audit logs</div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 p-8 lg:p-10 flex flex-col justify-center bg-white">
          <h2 className="font-display text-xl font-bold text-slate-900">Sign in to your workspace</h2>
          <p className="text-sm text-slate-500 mt-2 leading-relaxed">
            Authenticate with your Google account to access your hardware shop, inventory, and
            assigned counter permissions.
          </p>

          {authError && (
            <div className="mt-5 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">
              {authError}
            </div>
          )}

          <button
            type="button"
            onClick={signInWithGoogle}
            className="mt-6 w-full inline-flex items-center justify-center gap-3 px-4 py-3 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-teal-600 focus:ring-offset-2"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z"
              />
            </svg>
            Sign in with Google
          </button>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            First-time sign-in automatically provisions your starter hardware shop with sample
            products, unit conversions, and ledger entries.
          </p>
        </div>
      </div>
    </div>
  );
}
