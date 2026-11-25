import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as fbSignOut } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import { isSupabaseAuthConfigured, supabase } from '../lib/supabase';
import type { Branch, CashierShift, DbUser, Tenant, TenantMembership } from '../types/hims';

export interface AuthSessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

interface AuthContextValue {
  authProvider: 'supabase' | 'firebase';
  firebaseUser: AuthSessionUser | null;
  dbUser: DbUser | null;
  memberships: TenantMembership[];
  activeTenant: Tenant | null;
  activeMembership: TenantMembership | null;
  branches: Branch[];
  activeBranchId: string;
  setActiveBranchId: (id: string) => void;
  openShifts: CashierShift[];
  rolePreview: string;
  setRolePreview: (role: string) => void;
  switchTenant: (tenantId: string) => void;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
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
  const authProvider: 'supabase' | 'firebase' = isSupabaseAuthConfigured ? 'supabase' : 'firebase';

  const [firebaseUser, setFirebaseUser] = useState<AuthSessionUser | null>(null);
  const [dbUser, setDbUser] = useState<DbUser | null>(null);
  const [memberships, setMemberships] = useState<TenantMembership[]>([]);
  const [activeTenant, setActiveTenant] = useState<Tenant | null>(null);
  const [activeMembership, setActiveMembership] = useState<TenantMembership | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string>('');
  const [openShifts, setOpenShifts] = useState<CashierShift[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [rolePreview, setRolePreview] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const getAccessToken = useCallback(async (): Promise<string> => {
    if (isSupabaseAuthConfigured && supabase) {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.access_token) {
        throw new Error('Not authenticated.');
      }
      return data.session.access_token;
    }

    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Not authenticated.');
    }
    return currentUser.getIdToken();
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

      if (!res.ok) {
        throw new Error(payload.error || `Request failed (${res.status})`);
      }
      return payload as T;
    },
    [getAccessToken, selectedTenantId, rolePreview]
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

        if (!res.ok) {
          throw new Error(json.error || 'Failed to load business profile.');
        }

        const data = json.data;
        setDbUser(data.user);
        setMemberships(data.memberships);
        setActiveTenant(data.activeTenant);
        setActiveMembership(data.activeMembership);
        setBranches(data.branches || []);
        setOpenShifts(data.openShifts || []);
        if (data.activeTenant?.id) {
          setSelectedTenantId(data.activeTenant.id);
        }
        if (data.branches?.length > 0) {
          setActiveBranchId((prev) => {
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
    [getAccessToken, selectedTenantId, rolePreview]
  );

  const clearWorkspaceState = useCallback(() => {
    setDbUser(null);
    setMemberships([]);
    setActiveTenant(null);
    setActiveMembership(null);
    setBranches([]);
    setOpenShifts([]);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (isSupabaseAuthConfigured && supabase) {
      let active = true;
      supabase.auth.getSession().then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setAuthError(error.message);
          clearWorkspaceState();
          return;
        }
        const supUser = data.session?.user;
        if (supUser && data.session?.access_token) {
          const meta = (supUser.user_metadata || {}) as Record<string, unknown>;
          setFirebaseUser({
            uid: supUser.id,
            email: supUser.email ?? null,
            displayName: typeof meta.full_name === 'string' ? meta.full_name : null,
          });
          loadMe(data.session.access_token);
        } else {
          setFirebaseUser(null);
          clearWorkspaceState();
        }
      });

      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!active) return;
        if (session?.user && session.access_token) {
          const meta = (session.user.user_metadata || {}) as Record<string, unknown>;
          setFirebaseUser({
            uid: session.user.id,
            email: session.user.email ?? null,
            displayName: typeof meta.full_name === 'string' ? meta.full_name : null,
          });
          loadMe(session.access_token);
        } else {
          setFirebaseUser(null);
          clearWorkspaceState();
        }
      });

      return () => {
        active = false;
        subscription.unsubscribe();
      };
    }

    const unsub = onAuthStateChanged(auth, async (user) => {
      if (user) {
        setFirebaseUser({
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
        });
        const token = await user.getIdToken();
        loadMe(token);
      } else {
        setFirebaseUser(null);
        clearWorkspaceState();
      }
    });
    return () => unsub();
  }, [clearWorkspaceState, loadMe]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      if (isSupabaseAuthConfigured && supabase) {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo: window.location.origin },
        });
        if (error) throw error;
        return;
      }
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      setAuthError((err as Error)?.message || 'Sign-in was cancelled or failed.');
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setAuthError(null);
    if (!supabase) {
      setAuthError('Email sign-in requires Supabase Auth configuration.');
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setAuthError(error.message);
      throw error;
    }
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    fullName?: string
  ): Promise<{ needsEmailConfirmation: boolean }> => {
    setAuthError(null);
    if (!supabase) {
      throw new Error('Email sign-up requires Supabase Auth configuration.');
    }
    const { data, error } = await supabase.auth.signUp({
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
    if (isSupabaseAuthConfigured && supabase) {
      await supabase.auth.signOut();
    } else {
      await fbSignOut(auth);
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
    if (firebaseUser) {
      loadMe(undefined, tenantId, '');
    }
  };

  const refreshSession = useCallback(async () => {
    if (firebaseUser) {
      await loadMe();
    }
  }, [firebaseUser, loadMe]);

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
        authProvider,
        firebaseUser,
        dbUser,
        memberships,
        activeTenant,
        activeMembership,
        branches,
        activeBranchId,
        setActiveBranchId,
        openShifts,
        rolePreview,
        setRolePreview: (r: string) => {
          setRolePreview(r);
          if (firebaseUser) loadMe(undefined, undefined, r);
        },
        switchTenant,
        loading,
        authError,
        signInWithGoogle,
        signInWithEmail,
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
