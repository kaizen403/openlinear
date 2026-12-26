"use client";

import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import {
  User,
  Repository,
  fetchCurrentUser,
  getActiveRepository,
  logout as apiLogout,
  startLogin,
} from '@/lib/api';
import { initTokenStore } from '@/lib/api/token-store';

interface AuthContextType {
  user: User | null;
  activeRepository: Repository | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  pendingTwoFactorToken: string | null;
  clearPendingTwoFactor: () => void;
  beginTwoFactor: (tempToken: string) => void;
  refreshUser: () => Promise<void>;
  refreshActiveRepository: () => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [activeRepository, setActiveRepository] = useState<Repository | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingTwoFactorToken, setPendingTwoFactorToken] = useState<string | null>(null);
  const authRequestId = useRef(0);

  const loadUser = useCallback(async (): Promise<{ stale: boolean; user: User | null }> => {
    const requestId = ++authRequestId.current;
    try {
      const userData = await fetchCurrentUser();
      if (requestId !== authRequestId.current) {
        return { stale: true, user: null };
      }
      setUser(userData);
      return { stale: false, user: userData };
    } catch {
      if (requestId !== authRequestId.current) {
        return { stale: true, user: null };
      }
      setUser(null);
      return { stale: false, user: null };
    }
  }, []);

  const refreshUser = useCallback(async () => {
    await loadUser();
  }, [loadUser]);

  const refreshActiveRepository = useCallback(async () => {
    try {
      const project = await getActiveRepository();
      setActiveRepository(project);
    } catch {
      setActiveRepository(null);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await initTokenStore();
      let result: { stale: boolean; user: User | null } = { stale: false, user: null };
      try {
        // Re-bind every launch to the active GitHub CLI account so a stored
        // session from the other `gh` login cannot mix the two accounts.
        const login = await startLogin();
        if (login.status === 'signed_in') {
          result = await loadUser();
        } else if (login.status === 'two_factor_required') {
          setPendingTwoFactorToken(login.tempToken);
        } else {
          result = await loadUser();
        }
      } catch {
        result = await loadUser();
      }
      if (result.stale) return;
      if (result.user) {
        await refreshActiveRepository();
      }
      setIsLoading(false);
    })();
  }, [loadUser, refreshActiveRepository]);

  const logout = useCallback(() => {
    apiLogout();
    setUser(null);
    setActiveRepository(null);
    setPendingTwoFactorToken(null);
  }, []);

  const clearPendingTwoFactor = useCallback(() => {
    setPendingTwoFactorToken(null);
  }, []);

  const beginTwoFactor = useCallback((tempToken: string) => {
    setPendingTwoFactorToken(tempToken);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleAuthExpired = () => {
      setUser(null);
      setActiveRepository(null);
      void (async () => {
        try {
          const login = await startLogin();
          if (login.status === 'signed_in') {
            const result = await loadUser();
            if (!result.stale && result.user) {
              await refreshActiveRepository();
            }
          }
        } catch {
          // Stay on the current page.
        }
      })();
    };

    window.addEventListener('auth:expired', handleAuthExpired);
    return () => window.removeEventListener('auth:expired', handleAuthExpired);
  }, [loadUser, refreshActiveRepository]);

  return (
    <AuthContext.Provider
      value={{
        user,
        activeRepository,
        isLoading,
        isAuthenticated: !!user,
        pendingTwoFactorToken,
        clearPendingTwoFactor,
        beginTwoFactor,
        refreshUser,
        refreshActiveRepository,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
