'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api, redirectToLogin } from '@/lib/api';
import {
  AuthUser,
  PermissionKey,
  hasPermission,
  hasAnyPermission,
  normalizeUserPermissions,
} from '@/lib/permissions';

interface PermissionContextValue {
  user: AuthUser | null;
  loading: boolean;
  isAdmin: boolean;
  can: (key: PermissionKey) => boolean;
  canAny: (keys: PermissionKey[]) => boolean;
  refreshUser: () => Promise<void>;
}

const PermissionContext = createContext<PermissionContextValue>({
  user: null,
  loading: true,
  isAdmin: false,
  can: () => false,
  canAny: () => false,
  refreshUser: async () => {},
});

function parseCachedUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('rased_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.id) return null;
    const norm = normalizeUserPermissions(parsed.permissions);
    return {
      id: parsed.id,
      company_id: parsed.company_id || '',
      name: parsed.name || '',
      email: parsed.email || '',
      role: parsed.role || 'viewer',
      permissions: norm.permissions,
      allowed_branch_ids: Array.isArray(parsed.allowed_branch_ids)
        ? parsed.allowed_branch_ids
        : norm.allowed_branch_ids,
      is_active: parsed.is_active !== false,
    };
  } catch {
    return null;
  }
}

export function PermissionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const live = await api.get<any>('/users/me');
      if (live && live.id) {
        const norm = normalizeUserPermissions(live.permissions);
        const normalized: AuthUser = {
          id: live.id,
          company_id: live.company_id || '',
          name: live.name || '',
          email: live.email || '',
          role: live.role || 'supervisor',
          permissions: norm.permissions,
          allowed_branch_ids: Array.isArray(live.allowed_branch_ids)
            ? live.allowed_branch_ids
            : norm.allowed_branch_ids,
          is_active: live.is_active !== false,
        };
        setUser(normalized);
        try {
          localStorage.setItem('rased_user', JSON.stringify(normalized));
        } catch {}
      }
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('تعطيل') || msg.includes('الجلسة')) {
        redirectToLogin();
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = parseCachedUser();
    if (cached) {
      setUser(cached);
    }
    refreshUser();
  }, [refreshUser]);

  const can = useCallback((key: PermissionKey) => hasPermission(user, key), [user]);
  const canAny = useCallback((keys: PermissionKey[]) => hasAnyPermission(user, keys), [user]);
  const isAdmin = user?.role === 'admin';

  return (
    <PermissionContext.Provider value={{ user, loading, isAdmin, can, canAny, refreshUser }}>
      {children}
    </PermissionContext.Provider>
  );
}

export function usePermissions() {
  return useContext(PermissionContext);
}
