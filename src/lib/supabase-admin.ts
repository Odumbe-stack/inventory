import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function pickFirstValidUrl(...candidates: Array<string | undefined>): string {
  for (const raw of candidates) {
    const trimmed = (raw || '').trim();
    if (isValidHttpUrl(trimmed)) return trimmed;
  }
  return '';
}

function pickFirstValidKey(...candidates: Array<string | undefined>): string {
  for (const raw of candidates) {
    const trimmed = (raw || '').trim();
    if (trimmed && !/\\s/.test(trimmed) && !trimmed.includes('=')) return trimmed;
  }
  return '';
}

const supabaseUrl = pickFirstValidUrl(process.env.SUPABASE_URL, process.env.VITE_SUPABASE_URL);

// Token verification only needs a public anon/publishable key. Do not use the
// service-role/secret key here: modern sb_secret_* keys are not valid API keys
// for Auth's getUser endpoint and must remain reserved for server admin tasks.
const supabaseKey = pickFirstValidKey(
  process.env.SUPABASE_ANON_KEY,
  process.env.SUPABASE_PUBLISHABLE_KEY,
  process.env.VITE_SUPABASE_ANON_KEY,
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY
);

let supabaseAdminClient: SupabaseClient | null = null;
if (supabaseUrl && supabaseKey) {
  try {
    supabaseAdminClient = createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  } catch (err) {
    console.warn('[AI Studio] Invalid Supabase auth verification configuration:', err);
    supabaseAdminClient = null;
  }
}

export const isServerSupabaseAuthConfigured = Boolean(supabaseAdminClient);

export interface VerifiedAuthIdentity {
  uid: string;
  email: string;
  name: string | null;
}

export async function verifySupabaseToken(token: string): Promise<VerifiedAuthIdentity> {
  if (!supabaseAdminClient) {
    throw new Error('Supabase Auth is not configured on the server.');
  }

  const { data, error } = await supabaseAdminClient.auth.getUser(token);
  if (error || !data.user) {
    throw new Error(error?.message || 'Invalid or expired Supabase session token.');
  }

  const user = data.user;
  const email = user.email || `${user.id}@users.local`;
  const metadata = (user.user_metadata || {}) as Record<string, unknown>;
  const name =
    (typeof metadata.full_name === 'string' && metadata.full_name.trim()) ||
    (typeof metadata.name === 'string' && metadata.name.trim()) ||
    null;

  return {
    uid: user.id,
    email,
    name,
  };
}
