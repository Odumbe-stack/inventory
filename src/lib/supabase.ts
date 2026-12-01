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

function isValidApiKey(value: string): boolean {
  // Supabase legacy anon JWTs and newer sb_publishable_* keys are both valid.
  return Boolean(value) && !/\s/.test(value);
}

function createSafeSupabaseClient(url: string, anonKey: string): SupabaseClient | null {
  if (!isValidHttpUrl(url) || !isValidApiKey(anonKey)) {
    return null;
  }
  try {
    return createClient(url, anonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    });
  } catch {
    return null;
  }
}

const buildTimeUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const buildTimeAnonKey = (
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  ''
).trim();

let cachedClient: SupabaseClient | null = createSafeSupabaseClient(buildTimeUrl, buildTimeAnonKey);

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
    cachedClient = createSafeSupabaseClient(url, anonKey);
    return cachedClient;
  } catch {
    return null;
  }
}
