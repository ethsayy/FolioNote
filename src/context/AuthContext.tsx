import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { apiRequest } from '../lib/api';
import { setWorkspaceCacheUser } from '../lib/workspaceCache';
import { useTheme } from './ThemeContext';
import type {
  AdminSessionStatus,
  PublicUser,
  ThemeMode,
  UserProfile,
} from '../shared/schemas';

export interface RecoveryNotice {
  key: string;
  username: string;
  reason: 'registration' | 'recovery' | 'rotation';
}

interface AuthContextValue {
  user: PublicUser | null;
  profile: UserProfile | null;
  adminSession: AdminSessionStatus | null;
  loading: boolean;
  recoveryNotice: RecoveryNotice | null;
  register: (input: {
    username: string;
    password: string;
    confirmPassword: string;
  }) => Promise<void>;
  login: (input: { username: string; password: string }) => Promise<'user' | 'admin'>;
  logout: () => Promise<void>;
  refreshAdminSession: () => Promise<AdminSessionStatus | null>;
  bootstrapAdmin: (input: { password: string; confirmPassword: string }) => Promise<void>;
  loginAdmin: (input: { username: string; password: string }) => Promise<void>;
  logoutAdmin: () => Promise<void>;
  recoverPassword: (input: {
    username: string;
    recoveryKey: string;
    newPassword: string;
    confirmNewPassword: string;
  }) => Promise<void>;
  rotateRecoveryKey: (password: string) => Promise<void>;
  deleteAccount: (input: {
    password: string;
    usernameConfirmation: string;
    confirmPermanentDeletion: boolean;
  }) => Promise<void>;
  acknowledgeRecoveryKey: () => void;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { theme, applyAccountTheme } = useTheme();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [adminSession, setAdminSession] = useState<AdminSessionStatus | null>(null);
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
        setWorkspaceCacheUser(data.user.id);
        setUser(data.user);
        setProfile(data.profile);
        applyAccountTheme(data.profile.theme);
      } else {
        setWorkspaceCacheUser(null);
        setUser(null);
        setProfile(null);
      }
    } catch {
      setWorkspaceCacheUser(null);
      setUser(null);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [applyAccountTheme]);

  const refreshAdminSession = useCallback(async (): Promise<AdminSessionStatus | null> => {
    try {
      const data = await apiRequest<AdminSessionStatus>('/api/admin/session');
      setAdminSession(data);
      return data;
    } catch {
      setAdminSession(null);
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    const onUnauthorized = () => {
      setWorkspaceCacheUser(null);
      void refreshSession();
    };
    const onAdminUnauthorized = () => {
      void refreshAdminSession();
    };
    window.addEventListener('folionote:unauthorized', onUnauthorized);
    window.addEventListener('folionote:admin-unauthorized', onAdminUnauthorized);
    return () => {
      window.removeEventListener('folionote:unauthorized', onUnauthorized);
      window.removeEventListener('folionote:admin-unauthorized', onAdminUnauthorized);
    };
  }, [refreshSession, refreshAdminSession]);

  const verifyCookiePersisted = useCallback(async (): Promise<boolean> => {
    try {
      const check = await apiRequest<{ authenticated: boolean }>('/api/auth/session');
      return Boolean(check.authenticated);
    } catch {
      return false;
    }
  }, []);

  const verifyAdminCookiePersisted = useCallback(async (): Promise<AdminSessionStatus | null> => {
    try {
      const check = await apiRequest<AdminSessionStatus>('/api/admin/session');
      setAdminSession(check);
      return check.authenticated ? check : null;
    } catch {
      return null;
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
        setWorkspaceCacheUser(data.user.id);
        setUser(data.user);
        setProfile(data.profile);
        applyAccountTheme(data.profile.theme);
      } else {
        setWorkspaceCacheUser(null);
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
    async (input: { username: string; password: string }): Promise<'user' | 'admin'> => {
      const data = await apiRequest<
        | { isAdmin: true; admin: { username: string } }
        | { isAdmin?: false; user: PublicUser; profile: UserProfile }
      >('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      });

      if ('isAdmin' in data && data.isAdmin) {
        const verifiedAdmin = await verifyAdminCookiePersisted();
        setWorkspaceCacheUser(null);
        setUser(null);
        setProfile(null);
        if (!verifiedAdmin) {
          throw new Error(
            'Your browser blocked the admin session cookie inside this embedded frame. Allow partitioned/third-party cookies for this site or open the app URL in its own browser tab.'
          );
        }
        return 'admin';
      }

      const persisted = await verifyCookiePersisted();
      if (!persisted) {
        setWorkspaceCacheUser(null);
        setUser(null);
        setProfile(null);
        throw new Error(
          'Your browser blocked the session cookie inside this embedded frame. Allow partitioned/third-party cookies for this site or open the app URL in its own browser tab.'
        );
      }

      const userData = data as { user: PublicUser; profile: UserProfile };
      setWorkspaceCacheUser(userData.user.id);
      setUser(userData.user);
      setProfile(userData.profile);
      applyAccountTheme(userData.profile.theme);
      return 'user';
    },
    [applyAccountTheme, verifyCookiePersisted, verifyAdminCookiePersisted]
  );

  const bootstrapAdmin = useCallback(
    async (input: { password: string; confirmPassword: string }) => {
      await apiRequest<{ initialized: boolean; admin: { username: string } }>(
        '/api/admin/bootstrap',
        {
          method: 'POST',
          body: JSON.stringify(input),
        }
      );
      const verified = await verifyAdminCookiePersisted();
      if (!verified) {
        throw new Error(
          'Your browser blocked the admin session cookie inside this embedded frame. Allow partitioned/third-party cookies for this site or open the app URL in its own browser tab.'
        );
      }
      setWorkspaceCacheUser(null);
      setUser(null);
      setProfile(null);
    },
    [verifyAdminCookiePersisted]
  );

  const loginAdmin = useCallback(
    async (input: { username: string; password: string }) => {
      await apiRequest<{ authenticated: boolean; admin: { username: string } }>(
        '/api/admin/login',
        {
          method: 'POST',
          body: JSON.stringify(input),
        }
      );
      const verified = await verifyAdminCookiePersisted();
      if (!verified) {
        throw new Error(
          'Your browser blocked the admin session cookie inside this embedded frame. Allow partitioned/third-party cookies for this site or open the app URL in its own browser tab.'
        );
      }
      setWorkspaceCacheUser(null);
      setUser(null);
      setProfile(null);
    },
    [verifyAdminCookiePersisted]
  );

  const logoutAdmin = useCallback(async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/admin/logout', { method: 'POST' });
    } finally {
      await refreshAdminSession();
    }
  }, [refreshAdminSession]);

  const logout = useCallback(async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
      });
    } finally {
      setWorkspaceCacheUser(null);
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

      setWorkspaceCacheUser(null);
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

  const rotateRecoveryKey = useCallback(
    async (password: string) => {
      const data = await apiRequest<{ rotated: boolean; newRecoveryKey: string }>(
        '/api/auth/rotate-recovery-key',
        {
          method: 'POST',
          body: JSON.stringify({ password }),
        }
      );

      setRecoveryNotice({
        key: data.newRecoveryKey,
        username: user?.username ?? '',
        reason: 'rotation',
      });
    },
    [user?.username]
  );

  const deleteAccount = useCallback(
    async (input: {
      password: string;
      usernameConfirmation: string;
      confirmPermanentDeletion: boolean;
    }) => {
      await apiRequest<{ deleted: boolean }>('/api/auth/delete-account', {
        method: 'POST',
        body: JSON.stringify(input),
      });

      setWorkspaceCacheUser(null);
      setUser(null);
      setProfile(null);
      setRecoveryNotice(null);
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
        adminSession,
        loading,
        recoveryNotice,
        register,
        login,
        logout,
        refreshAdminSession,
        bootstrapAdmin,
        loginAdmin,
        logoutAdmin,
        recoverPassword,
        rotateRecoveryKey,
        deleteAccount,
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
