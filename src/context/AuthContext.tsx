import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as fbSignOut, User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import type { Branch, CashierShift, DbUser, Tenant, TenantMembership } from '../types/hims';

interface AuthContextValue {
  firebaseUser: User | null;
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
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
  hasPermission: (perm: string) => boolean;
  apiFetch: <T = unknown>(path: string, options?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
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

  const apiFetch = useCallback(
    async <T = unknown>(path: string, options: RequestInit = {}): Promise<T> => {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Not authenticated.');
      }
      const token = await currentUser.getIdToken();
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
    [selectedTenantId, rolePreview]
  );

  const loadMe = useCallback(
    async (user: User, tenantOverride?: string, previewOverride?: string) => {
      try {
        setAuthError(null);
        const token = await user.getIdToken();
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
    [selectedTenantId, rolePreview]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      if (user) {
        loadMe(user);
      } else {
        setDbUser(null);
        setMemberships([]);
        setActiveTenant(null);
        setActiveMembership(null);
        setBranches([]);
        setOpenShifts([]);
        setLoading(false);
      }
    });
    return () => unsub();
  }, [loadMe]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      setAuthError((err as Error)?.message || 'Sign-in was cancelled or failed.');
    }
  };

  const signOut = async () => {
    await fbSignOut(auth);
    setSelectedTenantId('');
    setRolePreview('');
    setActiveBranchId('');
  };

  const switchTenant = (tenantId: string) => {
    setSelectedTenantId(tenantId);
    setActiveBranchId('');
    setRolePreview('');
    if (firebaseUser) {
      loadMe(firebaseUser, tenantId, '');
    }
  };

  const refreshSession = useCallback(async () => {
    if (firebaseUser) {
      await loadMe(firebaseUser);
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
          if (firebaseUser) loadMe(firebaseUser, undefined, r);
        },
        switchTenant,
        loading,
        authError,
        signInWithGoogle,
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
