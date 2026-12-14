import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Role } from '@rr/shared';
import { api, refreshSession, setAccessToken } from './api';

export interface User {
  id: number;
  email: string;
  fullName: string;
  role: Role;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (input: { email: string; password: string; fullName: string; phone?: string }) => Promise<User>;
  setup: (input: { setupCode: string; email: string; password: string; fullName: string }) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  useEffect(() => {
    // Restore the session from the HttpOnly refresh cookie on page load.
    (async () => {
      try {
        if (await refreshSession()) setUser((await api<{ user: User }>('/auth/me')).user);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api<{ accessToken: string; user: User }>('/auth/login', { method: 'POST', body: { email, password } });
    setAccessToken(res.accessToken);
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(async (input: { email: string; password: string; fullName: string; phone?: string }) => {
    const res = await api<{ accessToken: string; user: User }>('/auth/register', { method: 'POST', body: input });
    setAccessToken(res.accessToken);
    setUser(res.user);
    return res.user;
  }, []);

  const setup = useCallback(
    async (input: { setupCode: string; email: string; password: string; fullName: string }) => {
      const res = await api<{ accessToken: string; user: User }>('/auth/setup', { method: 'POST', body: input });
      setAccessToken(res.accessToken);
      setUser(res.user);
      await qc.invalidateQueries({ queryKey: ['config'] });
      return res.user;
    },
    [qc],
  );

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    setUser(null);
    qc.clear();
  }, [qc]);

  return <AuthContext.Provider value={{ user, loading, login, register, setup, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export const homePathFor = (role: Role) => (role === 'ADMIN' ? '/admin' : role === 'WAITER' ? '/waiter' : '/book');
