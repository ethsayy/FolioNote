import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { apiRequest } from '../lib/api';
import { useTheme } from './ThemeContext';
import type { PublicUser, ThemeMode, UserProfile } from '../shared/schemas';

export interface RecoveryNotice {
  key: string;
  username: string;
  reason: 'registration' | 'recovery';
}

interface AuthContextValue {
  user: PublicUser | null;
  profile: UserProfile | null;
  loading: boolean;
  recoveryNotice: RecoveryNotice | null;
  register: (input: {
    username: string;
    password: string;
    confirmPassword: string;
  }) => Promise<void>;
  login: (input: { username: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  recoverPassword: (input: {
    username: string;
    recoveryKey: string;
    newPassword: string;
    confirmNewPassword: string;
  }) => Promise<void>;
  acknowledgeRecoveryKey: () => void;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { theme, applyAccountTheme } = useTheme();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [recoveryNotice, setRecoveryNotice] = useState<RecoveryNotice | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const data = await apiRequest<{
        authenticated: boolean;
        user: PublicUser | null;
        profile: UserProfile | null;
      }>('/api/auth/session');
      if (data.authenticated && data.user && data.profile) {
        setUser(data.user);
        setProfile(data.profile);
        applyAccountTheme(data.profile.theme);
      } else {
        setUser(null);
        setProfile(null);
      }
    } catch {
      setUser(null);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [applyAccountTheme]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    const onUnauthorized = () => {
      void refreshSession();
    };
    window.addEventListener('folionote:unauthorized', onUnauthorized);
    return () => window.removeEventListener('folionote:unauthorized', onUnauthorized);
  }, [refreshSession]);

  const verifyCookiePersisted = useCallback(async (): Promise<boolean> => {
    try {
      const check = await apiRequest<{ authenticated: boolean }>('/api/auth/session');
      return Boolean(check.authenticated);
    } catch {
      return false;
    }
  }, []);

  const register = useCallback(
    async (input: { username: string; password: string; confirmPassword: string }) => {
      const data = await apiRequest<{
        user: PublicUser;
        profile: UserProfile;
        recoveryKey: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          ...input,
          theme: theme as ThemeMode,
        }),
      });

      const persisted = await verifyCookiePersisted();
      if (persisted) {
        setUser(data.user);
        setProfile(data.profile);
        applyAccountTheme(data.profile.theme);
      } else {
        setUser(null);
        setProfile(null);
      }

      setRecoveryNotice({
        key: data.recoveryKey,
        username: data.user.username,
        reason: 'registration',
      });
    },
    [theme, applyAccountTheme, verifyCookiePersisted]
  );

  const login = useCallback(
    async (input: { username: string; password: string }) => {
      const data = await apiRequest<{ user: PublicUser; profile: UserProfile }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify(input),
        }
      );

      const persisted = await verifyCookiePersisted();
      if (!persisted) {
        setUser(null);
        setProfile(null);
        throw new Error(
          'Your browser blocked the session cookie inside this embedded frame. Allow partitioned/third-party cookies for this site or open the app URL in its own browser tab.'
        );
      }

      setUser(data.user);
      setProfile(data.profile);
      applyAccountTheme(data.profile.theme);
    },
    [applyAccountTheme, verifyCookiePersisted]
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
      });
    } finally {
      setUser(null);
      setProfile(null);
      setRecoveryNotice(null);
    }
  }, []);

  const recoverPassword = useCallback(
    async (input: {
      username: string;
      recoveryKey: string;
      newPassword: string;
      confirmNewPassword: string;
    }) => {
      const data = await apiRequest<{ recovered: boolean; newRecoveryKey: string }>(
        '/api/auth/recover',
        {
          method: 'POST',
          body: JSON.stringify(input),
        }
      );

      setUser(null);
      setProfile(null);
      setRecoveryNotice({
        key: data.newRecoveryKey,
        username: input.username.trim().toLowerCase(),
        reason: 'recovery',
      });
    },
    []
  );

  const acknowledgeRecoveryKey = useCallback(() => {
    setRecoveryNotice(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        recoveryNotice,
        register,
        login,
        logout,
        recoverPassword,
        acknowledgeRecoveryKey,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
