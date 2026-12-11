import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, ApiError, setCsrfToken } from '../api/httpClient';

export interface AuthUser {
  userId: string;
  username: string;
  displayName: string;
  role: 'TEAM' | 'JUDGE' | 'ADMIN' | 'SUPER_ADMIN';
  teamId: string | null;
  teamCode: string | null;
  teamName: string | null;
  teamStatus: string | null;
  apiOnboardingCompleted: boolean;
  apiKeyStatus: 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED';
  apiKeyVerifiedAt: string | null;
  apiKeyUpdatedAt: string | null;
  apiKeyReplacementCount: number;
  imageGenerationVerified?: boolean;
  imageGenerationModel?: string | null;
  imageGenerationVerifiedAt?: string | null;
  imageGenerationErrorCode?: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiRequest<{ user: AuthUser; csrfToken: string }>('/auth/me');
      setCsrfToken(data.csrfToken);
      setUser(data.user);
    } catch (err) {
      // Only clear auth state on explicit 401/403 so transient Wi-Fi drops or 5xx blips never kick users out
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setUser(null);
        setCsrfToken('');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const isPublicDisplay = typeof window !== 'undefined' && window.location.pathname === '/display';
    if (isPublicDisplay) {
      setLoading(false);
      return;
    }
    void refreshMe();
    const onFocus = () => {
      void refreshMe();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshMe]);

  const login = async (username: string, password: string) => {
    const data = await apiRequest<{ user: AuthUser; csrfToken: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setCsrfToken(data.csrfToken);
    setUser(data.user);
    return data.user;
  };

  const logout = async () => {
    await apiRequest('/auth/logout', { method: 'POST' }).catch(() => {});
    setCsrfToken('');
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, refreshMe }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
