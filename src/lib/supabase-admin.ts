import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const supabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

export const isServerSupabaseAuthConfigured = Boolean(supabaseUrl && supabaseKey);

const supabaseAdminClient: SupabaseClient | null = isServerSupabaseAuthConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })
  : null;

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
