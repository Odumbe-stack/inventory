import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getSupabaseClient, initSupabaseClient } from '../lib/supabase';
import type { Branch, CashierShift, DbUser, NextShiftFloatInfo, Tenant, TenantMembership } from '../types/hims';

export interface AuthSessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

interface AuthContextValue {
  supabaseConfigured: boolean;
  authUser: AuthSessionUser | null;
  dbUser: DbUser | null;
  memberships: TenantMembership[];
  onboardingRequired: boolean;
  activeTenant: Tenant | null;
  activeMembership: TenantMembership | null;
  branches: Branch[];
  activeBranchId: string;
  setActiveBranchId: (id: string) => void;
  openShifts: CashierShift[];
  openBranchRegisters: Record<string, CashierShift>;
  nextShiftFloats: Record<string, NextShiftFloatInfo>;
  rolePreview: string;
  setRolePreview: (role: string) => void;
  switchTenant: (tenantId: string) => void;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  signUpWithEmail: (
    email: string,
    password: string,
    fullName?: string
  ) => Promise<{ needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
  hasPermission: (perm: string) => boolean;
  apiFetch: <T = unknown>(path: string, options?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(
    Boolean(getSupabaseClient())
  );
  const [authUser, setAuthUser] = useState<AuthSessionUser | null>(null);
  const [dbUser, setDbUser] = useState<DbUser | null>(null);
  const [memberships, setMemberships] = useState<TenantMembership[]>([]);
  const [onboardingRequired, setOnboardingRequired] = useState<boolean>(false);
  const [activeTenant, setActiveTenant] = useState<Tenant | null>(null);
  const [activeMembership, setActiveMembership] = useState<TenantMembership | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string>('');
  const [openShifts, setOpenShifts] = useState<CashierShift[]>([]);
  const [openBranchRegisters, setOpenBranchRegisters] = useState<Record<string, CashierShift>>({});
  const [nextShiftFloats, setNextShiftFloats] = useState<Record<string, NextShiftFloatInfo>>({});
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [rolePreview, setRolePreview] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const initialSessionTokenRef = useRef<string | null>(null);

  const getAccessToken = useCallback(async (): Promise<string> => {
    const client = getSupabaseClient() || (await initSupabaseClient());
    if (!client) {
      throw new Error('Supabase Auth is not configured.');
    }
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.access_token) {
      throw new Error('Not authenticated.');
    }
    return data.session.access_token;
  }, []);

  const clearWorkspaceState = useCallback(() => {
    setDbUser(null);
    setMemberships([]);
    setOnboardingRequired(false);
    setActiveTenant(null);
    setActiveMembership(null);
    setBranches([]);
    setOpenShifts([]);
    setOpenBranchRegisters({});
    setNextShiftFloats({});
    setLoading(false);
  }, []);

  const apiFetch = useCallback(
    async <T = unknown>(path: string, options: RequestInit = {}): Promise<T> => {
      const token = await getAccessToken();
      const headers = new Headers(options.headers || {});
      headers.set('Authorization', `Bearer ${token}`);
      if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
        headers.set('Content-Type', 'application/json');
      }
      if (selectedTenantId) {
        headers.set('X-Tenant-Id', selectedTenantId);
      }
      if (rolePreview) {
        headers.set('X-Role-Preview', rolePreview);
      }

      const res = await fetch(`/api/v1${path}`, {
        ...options,
        headers,
      });

      const text = await res.text();
      let payload: any = {};
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`Server error (${res.status}): ${text.slice(0, 120)}`);
      }

      if (res.status === 401) {
        setAuthUser(null);
        clearWorkspaceState();
        throw new Error('Your session has expired. Please sign in again.');
      }

      if (!res.ok) {
        throw new Error(payload.error || `Request failed (${res.status})`);
      }
      return payload as T;
    },
    [getAccessToken, selectedTenantId, rolePreview, clearWorkspaceState]
  );

  const loadMe = useCallback(
    async (tokenOverride?: string, tenantOverride?: string, previewOverride?: string) => {
      try {
        setAuthError(null);
        const token = tokenOverride || (await getAccessToken());
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
        };
        const tId = tenantOverride ?? selectedTenantId;
        if (tId) headers['X-Tenant-Id'] = tId;
        const rPrev = previewOverride ?? rolePreview;
        if (rPrev) headers['X-Role-Preview'] = rPrev;

        const res = await fetch('/api/v1/me', { headers });
        const text = await res.text();
        let json: any = {};
        try {
          json = text ? JSON.parse(text) : {};
        } catch {
          throw new Error(`Server error (${res.status}): ${text.slice(0, 120)}`);
        }

        if (res.status === 401) {
          setAuthUser(null);
          clearWorkspaceState();
          throw new Error('Your session has expired. Please sign in again.');
        }

        if (!res.ok) {
          throw new Error(json.error || 'Failed to load business profile.');
        }

        const data = json.data;
        if (data.onboardingRequired === true) {
          setDbUser(data.user);
          setMemberships([]);
          setOnboardingRequired(true);
          setActiveTenant(null);
          setActiveMembership(null);
          setBranches([]);
          setOpenShifts([]);
          setOpenBranchRegisters({});
          setNextShiftFloats({});
          setSelectedTenantId('');
          setActiveBranchId('');
          return;
        }

        setOnboardingRequired(false);
        setDbUser(data.user);
        setMemberships(data.memberships);
        setActiveTenant(data.activeTenant);
        setActiveMembership(data.activeMembership);
        setBranches(data.branches || []);
        setOpenShifts(data.openShifts || []);
        setOpenBranchRegisters(data.openBranchRegisters || {});
        setNextShiftFloats(data.nextShiftFloats || {});
        if (data.activeTenant?.id) {
          setSelectedTenantId(data.activeTenant.id);
        }
        if (data.branches?.length > 0) {
          const branchStorageKey = data.activeTenant?.id
            ? `hims:active-branch:${data.user.id}:${data.activeTenant.id}`
            : null;
          const savedBranchId = branchStorageKey && typeof window !== 'undefined'
            ? window.sessionStorage.getItem(branchStorageKey)
            : null;
          const savedBranchIsValid = savedBranchId && data.branches.some((b: Branch) => b.id === savedBranchId);
          setActiveBranchId((prev) => {
            if (savedBranchIsValid) return savedBranchId;
            const exists = data.branches.some((b: Branch) => b.id === prev);
            if (exists) return prev;
            return data.activeMembership?.defaultBranchId || data.branches[0].id;
          });
        }
      } catch (err: unknown) {
        setAuthError((err as Error)?.message || 'Failed to load account.');
      } finally {
        setLoading(false);
      }
    },
    [getAccessToken, selectedTenantId, rolePreview, clearWorkspaceState]
  );

  const loadMeRef = useRef(loadMe);
  loadMeRef.current = loadMe;

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    (async () => {
      const client = await initSupabaseClient();
      if (!active) return;

      if (!client) {
        setSupabaseConfigured(false);
        setAuthUser(null);
        clearWorkspaceState();
        return;
      }

      setSupabaseConfigured(true);

      const { data, error } = await client.auth.getSession();
      if (!active) return;

      if (error) {
        setAuthError(error.message);
        setAuthUser(null);
        clearWorkspaceState();
      } else if (data.session?.user && data.session?.access_token) {
        const supUser = data.session.user;
        const meta = (supUser.user_metadata || {}) as Record<string, unknown>;
        setAuthUser({
          uid: supUser.id,
          email: supUser.email ?? null,
          displayName: typeof meta.full_name === 'string' ? meta.full_name : null,
        });
        initialSessionTokenRef.current = data.session.access_token;
        loadMeRef.current(data.session.access_token);
      } else {
        setAuthUser(null);
        clearWorkspaceState();
      }

      const {
        data: { subscription },
      } = client.auth.onAuthStateChange((_event, session) => {
        if (!active) return;
        // getSession() already loaded this session; ignore Supabase's duplicate INITIAL_SESSION event.
        if (_event === 'INITIAL_SESSION' && session?.access_token === initialSessionTokenRef.current) return;
        if (session?.user && session.access_token) {
          const meta = (session.user.user_metadata || {}) as Record<string, unknown>;
          setAuthUser({
            uid: session.user.id,
            email: session.user.email ?? null,
            displayName: typeof meta.full_name === 'string' ? meta.full_name : null,
          });
          loadMeRef.current(session.access_token);
        } else {
          setAuthUser(null);
          clearWorkspaceState();
        }
      });

      unsubscribe = () => subscription.unsubscribe();
    })();

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [clearWorkspaceState]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      const client = getSupabaseClient() || (await initSupabaseClient());
      if (!client) {
        setAuthError('Supabase Auth environment variables are not configured yet.');
        return;
      }
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin },
      });
      if (error) throw error;
    } catch (err: unknown) {
      setAuthError((err as Error)?.message || 'Google sign-in failed.');
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setAuthError(null);
    const client = getSupabaseClient() || (await initSupabaseClient());
    if (!client) {
      const msg = 'Supabase Auth environment variables are not configured yet.';
      setAuthError(msg);
      throw new Error(msg);
    }
    const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setAuthError(error.message);
      throw error;
    }
  };

  const sendPasswordReset = async (email: string) => {
    const client = getSupabaseClient() || (await initSupabaseClient());
    if (!client) throw new Error('Supabase Auth is not configured.');
    const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin,
    });
    if (error) throw error;
  };

  const updatePassword = async (password: string) => {
    const client = getSupabaseClient() || (await initSupabaseClient());
    if (!client) throw new Error('Supabase Auth is not configured.');
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    fullName?: string
  ): Promise<{ needsEmailConfirmation: boolean }> => {
    setAuthError(null);
    const client = getSupabaseClient() || (await initSupabaseClient());
    if (!client) {
      const msg = 'Supabase Auth environment variables are not configured yet.';
      setAuthError(msg);
      throw new Error(msg);
    }
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: fullName?.trim() ? { data: { full_name: fullName.trim() } } : undefined,
    });
    if (error) {
      setAuthError(error.message);
      throw error;
    }
    return { needsEmailConfirmation: !data.session };
  };

  const signOut = async () => {
    const client = getSupabaseClient();
    if (client) {
      await client.auth.signOut();
    }
    setSelectedTenantId('');
    setRolePreview('');
    setActiveBranchId('');
    setAuthError(null);
  };

  const switchTenant = (tenantId: string) => {
    setSelectedTenantId(tenantId);
    setActiveBranchId('');
    setRolePreview('');
    if (authUser) {
      loadMe(undefined, tenantId, '');
    }
  };

  const refreshSession = useCallback(async () => {
    if (authUser) {
      await loadMe();
    }
  }, [authUser, loadMe]);

  const updateActiveBranchId = (id: string) => {
    setActiveBranchId(id);
    if (typeof window !== 'undefined' && dbUser?.id && activeTenant?.id) {
      window.sessionStorage.setItem(`hims:active-branch:${dbUser.id}:${activeTenant.id}`, id);
    }
  };

  const hasPermission = useCallback(
    (perm: string) => {
      const perms = activeMembership?.effectivePermissions || [];
      return perms.includes(perm);
    },
    [activeMembership]
  );

  return (
    <AuthContext.Provider
      value={{
        supabaseConfigured,
        authUser,
        dbUser,
        memberships,
        onboardingRequired,
        activeTenant,
        activeMembership,
        branches,
        activeBranchId,
        setActiveBranchId: updateActiveBranchId,
        openShifts,
        openBranchRegisters,
        nextShiftFloats,
        rolePreview,
        setRolePreview: (r: string) => {
          setRolePreview(r);
          if (authUser) loadMe(undefined, undefined, r);
        },
        switchTenant,
        loading,
        authError,
        signInWithGoogle,
        signInWithEmail,
        sendPasswordReset,
        updatePassword,
        signUpWithEmail,
        signOut,
        refreshSession,
        hasPermission,
        apiFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
