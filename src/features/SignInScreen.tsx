import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { ShieldCheck, Boxes, ShoppingCart, BarChart3 } from 'lucide-react';

export function SignInScreen() {
  const { authProvider, signInWithGoogle, signInWithEmail, signUpWithEmail, authError } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setInfoMessage(null);
    try {
      if (mode === 'signin') {
        await signInWithEmail(email, password);
      } else {
        const res = await signUpWithEmail(email, password, fullName);
        if (res.needsEmailConfirmation) {
          setInfoMessage('Account created. Check your email inbox to confirm before signing in.');
          setMode('signin');
        }
      }
    } catch {
      // Error surfaced via authError in context
    } finally {
      setSubmitting(false);
    }
  };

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
            {authProvider === 'supabase'
              ? 'Sign in with your Supabase account email or Google to access your hardware shop.'
              : 'Authenticate with your Google account to access your hardware shop, inventory, and assigned counter permissions.'}
          </p>

          {authError && (
            <div className="mt-5 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">
              {authError}
            </div>
          )}

          {infoMessage && (
            <div className="mt-5 p-3 rounded-lg border border-teal-200 bg-teal-50 text-xs text-teal-800">
              {infoMessage}
            </div>
          )}

          {authProvider === 'supabase' && (
            <form onSubmit={handleEmailSubmit} className="mt-5 space-y-3">
              {mode === 'signup' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g., Fredrick Odumbe"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-50"
              >
                {submitting
                  ? 'Please wait...'
                  : mode === 'signin'
                    ? 'Sign in with Email'
                    : 'Create Account'}
              </button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => {
                    setMode(mode === 'signin' ? 'signup' : 'signin');
                    setInfoMessage(null);
                  }}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline"
                >
                  {mode === 'signin'
                    ? 'Need an account? Create one'
                    : 'Already have an account? Sign in'}
                </button>
              </div>
              <div className="relative py-2">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase">
                  <span className="bg-white px-2 text-slate-400">Or</span>
                </div>
              </div>
            </form>
          )}

          <button
            type="button"
            onClick={signInWithGoogle}
            className={`${
              authProvider === 'supabase'
                ? 'w-full inline-flex items-center justify-center gap-3 px-4 py-2.5 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors'
                : 'mt-6 w-full inline-flex items-center justify-center gap-3 px-4 py-3 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-teal-600 focus:ring-offset-2'
            }`}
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
