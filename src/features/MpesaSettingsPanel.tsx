import React, { useCallback, useEffect, useState } from 'react';
import { Building2, CheckCircle2, CircleAlert, Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { MpesaTransactionHistory } from './MpesaTransactionHistory';

interface MpesaBusinessConfig {
  business_shortcode: string;
  account_type: 'paybill' | 'till';
  environment: 'sandbox' | 'production';
  c2b_registration_status: string;
  c2b_registered_at: string | null;
  is_active: boolean;
}

const fieldClass = 'w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500';

export function MpesaSettingsPanel() {
  const { apiFetch, hasPermission } = useAuth();
  const { showToast } = useToast();
  const canManage = hasPermission('admin:settings');
  const [config, setConfig] = useState<MpesaBusinessConfig | null>(null);
  const [shortcode, setShortcode] = useState('');
  const [accountType, setAccountType] = useState<'paybill' | 'till'>('paybill');
  const [environment, setEnvironment] = useState<'sandbox' | 'production'>('sandbox');
  const [consumerKey, setConsumerKey] = useState('');
  const [consumerSecret, setConsumerSecret] = useState('');
  const [passkey, setPasskey] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [loadError, setLoadError] = useState('');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const response = await apiFetch<{ data: MpesaBusinessConfig | null }>('/mpesa/business-config');
      setConfig(response.data);
      if (response.data) {
        setShortcode(response.data.business_shortcode);
        setAccountType(response.data.account_type);
        setEnvironment(response.data.environment);
      }
    } catch (error) {
      setLoadError((error as Error).message || 'Unable to load M-Pesa settings.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => { if (canManage) void loadConfig(); }, [canManage, loadConfig]);

  const saveConfig = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const response = await apiFetch<{ data: MpesaBusinessConfig; message: string }>('/mpesa/business-config', {
        method: 'PUT',
        body: JSON.stringify({ businessShortcode: shortcode, accountType, environment, consumerKey, consumerSecret, passkey }),
      });
      setConfig(response.data);
      setConsumerKey('');
      setConsumerSecret('');
      setPasskey('');
      showToast('Daraja credentials encrypted and saved. Safaricom callback registration is still required.');
    } catch (error) {
      showToast((error as Error).message || 'Unable to save M-Pesa settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const registerCallbacks = async () => {
    setRegistering(true);
    try {
      const response = await apiFetch<{ data: { status: string; shortcode: string; environment: string }; message: string }>('/mpesa/c2b/register', { method: 'POST', body: JSON.stringify({}) });
      showToast(response.message || 'Safaricom accepted the callback registration.');
      await loadConfig();
    } catch (error) {
      showToast((error as Error).message || 'C2B callback registration failed.', 'error');
    } finally {
      setRegistering(false);
    }
  };

  if (!canManage) return null;

  return (
    <section className="lg:col-span-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center"><Building2 className="w-5 h-5" /></div>
        <div>
          <h3 className="font-display font-semibold text-sm text-slate-900">M-Pesa Paybill / Till Integration</h3>
          <p className="text-xs text-slate-500 mt-1">Connect this business's own Safaricom Daraja account. Credentials are encrypted by the server and never displayed again.</p>
        </div>
      </div>
      <div className="p-5 space-y-5">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading M-Pesa configuration…</div>
        ) : (
          <>
            {loadError && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{loadError}</div>}
            {config && (
              <div className={`rounded-lg border p-3 flex flex-wrap items-center justify-between gap-2 ${config.is_active ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
                <div className="flex items-center gap-2 text-sm font-medium">
                  {config.is_active ? <CheckCircle2 className="w-4 h-4 text-emerald-700" /> : <CircleAlert className="w-4 h-4 text-amber-700" />}
                  {config.is_active ? 'C2B callbacks registered and active' : 'Configuration saved · C2B not active'}
                </div>
                <span className="text-xs text-slate-600">Shortcode {config.business_shortcode} · {config.environment} · {config.account_type}</span>
              </div>
            )}
            <form onSubmit={saveConfig} className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Business shortcode</label>
                <input required inputMode="numeric" pattern="[0-9]{5,7}" maxLength={7} value={shortcode} onChange={e => setShortcode(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 123456" className={fieldClass} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Account type</label>
                <select value={accountType} onChange={e => setAccountType(e.target.value as 'paybill' | 'till')} className={fieldClass}>
                  <option value="paybill">Paybill</option><option value="till">Buy Goods / Till</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Daraja environment</label>
                <select value={environment} onChange={e => setEnvironment(e.target.value as 'sandbox' | 'production')} className={fieldClass}>
                  <option value="sandbox">Sandbox (testing)</option><option value="production">Production (real payments)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Consumer Key</label>
                <input required autoComplete="off" value={consumerKey} onChange={e => setConsumerKey(e.target.value)} placeholder="Paste Daraja consumer key" className={fieldClass} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Consumer Secret</label>
                <input required type="password" autoComplete="new-password" value={consumerSecret} onChange={e => setConsumerSecret(e.target.value)} placeholder="Paste Daraja consumer secret" className={fieldClass} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Lipa Na M-Pesa passkey (required for STK Push; leave blank to retain the saved passkey)</label>
                <input type="password" autoComplete="new-password" required={!config} value={passkey} onChange={e => setPasskey(e.target.value)} placeholder="Paste business passkey" className={fieldClass} />
              </div>
              <div className="md:col-span-2 xl:col-span-3 flex flex-wrap items-center gap-3">
                <button type="submit" disabled={saving || !shortcode || !consumerKey || !consumerSecret || (!config && !passkey)} className="inline-flex items-center gap-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white">
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}{saving ? 'Encrypting & saving…' : 'Save encrypted credentials'}
                </button>
                {config && <button type="button" onClick={loadConfig} disabled={loading} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">Refresh status</button>}
              </div>
            </form>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><ShieldCheck className="w-4 h-4 text-teal-700" /> Safaricom C2B callback registration</div>
              <p className="text-xs text-slate-600">Before Paybill receipts can appear in the cashier's receipt picker, the server must have its HTTPS confirmation URL, validation URL and callback token configured. Safaricom must accept registration for this shortcode.</p>
              <button type="button" onClick={registerCallbacks} disabled={registering || !config || config.c2b_registration_status === 'registered'} className="inline-flex items-center gap-2 rounded-lg border border-teal-700 px-4 py-2 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50">
                {registering && <Loader2 className="w-4 h-4 animate-spin" />}{registering ? 'Registering with Safaricom…' : config?.c2b_registration_status === 'registered' ? 'Callbacks registered' : 'Register C2B callbacks'}
              </button>
              <p className="text-[11px] text-slate-500">Do not paste Daraja secrets into support chats. Only the business owner or authorized settings administrator should configure this connection. Choosing Production can involve real customer payments once the integration is activated.</p>
            </div>
          </>
        )}
      </div>
      <div className="px-5 pb-5">
        <MpesaTransactionHistory />
      </div>
    </section>
  );
}
