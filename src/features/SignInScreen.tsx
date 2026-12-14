import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

export function SignInScreen() {
  const { supabaseConfigured, signInWithEmail, sendPasswordReset, authError } = useAuth();
  const [resetRequested, setResetRequested] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handlePasswordReset = async () => {
    if (!email.trim()) return;
    setSubmitting(true);
    try {
      await sendPasswordReset(email);
      setResetRequested(true);
    } catch (error) {
      window.alert((error as Error).message || 'Unable to send password reset email.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await signInWithEmail(email, password);
    } catch {
      // Error surfaced via authError in context
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-white flex items-center justify-center px-5 py-10 sm:px-8">
      <section className="w-full max-w-[440px]">
        <div className="mb-8">
          <div className="mb-5 inline-flex h-11 min-w-11 items-center justify-center rounded-xl bg-teal-700 px-3 text-sm font-bold tracking-wider text-white shadow-sm">
            HIMS
          </div>
          <h1 className="font-display text-[30px] font-bold leading-tight tracking-tight text-slate-950 sm:text-[32px]">
            Sign in to your workspace
          </h1>
          <p className="mt-4 text-base leading-7 text-slate-500 sm:text-[17px]">
            Sign in with the email and password provided by your hardware shop owner to access
            your workspace, inventory, and counter permissions.
          </p>
        </div>

        {!supabaseConfigured && (
          <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">Supabase Auth setup needed</p>
            <p className="mt-1 leading-6">
              Add <span className="font-mono">SUPABASE_URL</span> and{' '}
              <span className="font-mono">SUPABASE_ANON_KEY</span> from Supabase Project Settings
              to your environment variables, then reload.
            </p>
          </div>
        )}

        {authError && (
          <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {authError}
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-5">
          <div>
            <label htmlFor="signin-email" className="mb-2 block text-sm font-medium text-slate-800">
              Email
            </label>
            <input
              id="signin-email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="h-[50px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15"
            />
          </div>

          <div>
            <label htmlFor="signin-password" className="mb-2 block text-sm font-medium text-slate-800">
              Password
            </label>
            <input
              id="signin-password"
              type="password"
              autoComplete="current-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="h-[50px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15"
            />
          </div>

          <div className="text-right -mt-2">
            <button type="button" onClick={handlePasswordReset} disabled={!email.trim() || submitting} className="text-xs font-medium text-teal-700 hover:text-teal-900 disabled:opacity-40">
              Forgot password?
            </button>
          </div>
          {resetRequested && <p role="status" className="text-xs text-emerald-700">If an account exists for that email, a password reset link has been sent.</p>}
          <button
            type="submit"
            disabled={submitting || !supabaseConfigured}
            className="flex h-[58px] w-full items-center justify-center rounded-xl bg-teal-700 px-5 text-base font-semibold text-white transition hover:bg-teal-800 focus:outline-none focus:ring-4 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Please wait...' : 'Sign in'}
          </button>
        </form>

        <p className="mt-8 text-sm leading-7 text-slate-500">
          Accounts are created and managed by the hardware shop owner. If you need access or
          cannot sign in, please contact your owner or system administrator.
        </p>
      </section>
    </main>
  );
}
