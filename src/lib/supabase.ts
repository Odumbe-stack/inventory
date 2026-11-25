import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const buildTimeUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const buildTimeAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

let cachedClient: SupabaseClient | null =
  buildTimeUrl && buildTimeAnonKey
    ? createClient(buildTimeUrl, buildTimeAnonKey, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
        },
      })
    : null;

export function getSupabaseClient(): SupabaseClient | null {
  return cachedClient;
}

export async function initSupabaseClient(): Promise<SupabaseClient | null> {
  if (cachedClient) return cachedClient;

  try {
    const res = await fetch('/api/v1/auth/config');
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { configured?: boolean; supabaseUrl?: string; supabaseAnonKey?: string };
    };
    const url = json.data?.supabaseUrl?.trim() || '';
    const anonKey = json.data?.supabaseAnonKey?.trim() || '';
    if (!url || !anonKey) return null;

    cachedClient = createClient(url, anonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    });
    return cachedClient;
  } catch {
    return null;
  }
}
