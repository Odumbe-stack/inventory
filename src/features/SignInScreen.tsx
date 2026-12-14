import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

export function SignInScreen() {
  const { supabaseConfigured, signInWithGoogle, signInWithEmail, signUpWithEmail, authError } =
    useAuth();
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
    <main className="min-h-screen bg-white flex items-center justify-center px-5 py-10 sm:px-8">
      <section className="w-full max-w-[440px]">
        <div className="mb-8">
          <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-lg font-bold text-white shadow-sm">
            H
          </div>
          <h1 className="font-display text-[30px] font-bold leading-tight tracking-tight text-slate-950 sm:text-[32px]">
            Sign in to your workspace
          </h1>
          <p className="mt-4 text-base leading-7 text-slate-500 sm:text-[17px]">
            Sign in with your Supabase account email or Google to access your hardware shop,
            inventory, and counter permissions.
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

        {infoMessage && (
          <div role="status" className="mb-5 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-800">
            {infoMessage}
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-5">
          {mode === 'signup' && (
            <div>
              <label htmlFor="signup-name" className="mb-2 block text-sm font-medium text-slate-800">
                Full name
              </label>
              <input
                id="signup-name"
                type="text"
                autoComplete="name"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Your full name"
                className="h-[50px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15"
              />
            </div>
          )}

          <div>
            <label htmlFor="signin-email" className="mb-2 block text-sm font-medium text-slate-800">
              Email
            </label>
            <input
              id="signin-email"
              type="email"
              autoComplete="email"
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
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="h-[50px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || !supabaseConfigured}
            className="flex h-[58px] w-full items-center justify-center rounded-xl bg-teal-700 px-5 text-base font-semibold text-white transition hover:bg-teal-800 focus:outline-none focus:ring-4 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:opacity-50"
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
              className="text-base font-medium text-teal-700 transition hover:text-teal-900 hover:underline"
            >
              {mode === 'signin'
                ? 'Need an account? Create one'
                : 'Already have an account? Sign in'}
            </button>
          </div>
        </form>

        <div className="relative my-6 flex items-center">
          <div className="h-px flex-1 bg-slate-200" />
          <span className="px-3 text-sm text-slate-400">OR</span>
          <div className="h-px flex-1 bg-slate-200" />
        </div>

        <button
          type="button"
          disabled={!supabaseConfigured}
          onClick={signInWithGoogle}
          className="flex h-[56px] w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-800 transition hover:bg-slate-50 focus:outline-none focus:ring-4 focus:ring-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z"
            />
          </svg>
          Continue with Google (Supabase)
        </button>

        <p className="mt-8 text-sm leading-7 text-slate-500">
          First-time sign-in automatically provisions your starter hardware shop with sample
          products, unit conversions, and ledger entries.
        </p>
      </section>
    </main>
  );
}
