import { useState } from 'react';
import type { FormEvent } from 'react';
import { Building2, CheckCircle2, ChevronRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getOnboardingIndustries } from '../platform/industryRegistry';

export function BusinessOnboarding() {
  const { apiFetch, refreshSession, authUser, signOut } = useAuth();
  const industries = getOnboardingIndustries();
  const [businessName, setBusinessName] = useState('');
  const [industryKey, setIndustryKey] = useState(industries[0]?.key || '');
  const [branchName, setBranchName] = useState('Main Branch');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!businessName.trim() || !industryKey) {
      setError('Enter your business name and select an industry.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: businessName.trim(),
          industryKey,
          branchName: branchName.trim() || 'Main Branch',
          branchCode: 'MAIN',
        }),
      });
      await refreshSession();
    } catch (err) {
      setError((err as Error).message || 'Unable to create your business. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 flex items-center justify-center">
      <section className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-9">
        <div className="mb-8 flex items-center gap-3">
          <div className="rounded-xl bg-teal-50 p-3 text-teal-700"><Building2 className="h-6 w-6" /></div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">GBMP setup</p>
            <h1 className="text-2xl font-bold text-slate-900">Set up your business</h1>
            <p className="mt-1 text-sm text-slate-500">Signed in as {authUser?.email || 'your account'}</p>
          </div>
        </div>

        <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-teal-700" />
            <div>
              <p className="text-sm font-semibold text-slate-800">Choose the business type first</p>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                GBMP will create a separate workspace profile for your selected industry. Some industry workflows are being introduced in stages; choosing an industry does not activate unfinished modules.
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={submit} className="space-y-6">
          <div>
            <label htmlFor="gbmp-business-name" className="mb-2 block text-sm font-semibold text-slate-700">Business name</label>
            <input id="gbmp-business-name" required maxLength={160} value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder="e.g. Bentos Hardware" className="w-full rounded-lg border border-slate-300 px-4 py-3 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100" />
          </div>

          <fieldset>
            <legend className="mb-3 text-sm font-semibold text-slate-700">Select your industry</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {industries.map((industry) => (
                <label key={industry.key} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${industryKey === industry.key ? 'border-teal-600 bg-teal-50 ring-1 ring-teal-600' : 'border-slate-200 hover:border-slate-300'}`}>
                  <input type="radio" name="industryKey" value={industry.key} checked={industryKey === industry.key} onChange={() => setIndustryKey(industry.key)} className="mt-1 accent-teal-700" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-800">{industry.label}</span>
                    <span className="mt-1 block text-xs leading-5 text-slate-500">{industry.description}</span>
                    <span className="mt-2 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-teal-700">
                      {industry.availability === 'operational' ? 'Core workspace available' : 'Industry profile setup'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor="gbmp-branch-name" className="mb-2 block text-sm font-semibold text-slate-700">First branch / location</label>
            <input id="gbmp-branch-name" maxLength={100} value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Main Branch" className="w-full rounded-lg border border-slate-300 px-4 py-3 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100" />
          </div>

          {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

          <div className="flex flex-col-reverse gap-3 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" onClick={() => void signOut()} className="text-sm font-medium text-slate-500 hover:text-slate-800">Sign out</button>
            <button type="submit" disabled={submitting || !businessName.trim() || !industryKey} className="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">
              {submitting ? 'Creating workspace…' : 'Create business workspace'} <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
