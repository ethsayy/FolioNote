import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { apiRequest } from '../lib/api';
import type { ThemeMode, UserProfile } from '../shared/schemas';

const STORAGE_KEY = 'folionote_theme';

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (next: ThemeMode, persistToAccount?: boolean) => Promise<void>;
  toggleTheme: (persistToAccount?: boolean) => Promise<void>;
  applyAccountTheme: (accountTheme: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function applyDomTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota errors
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);

  useEffect(() => {
    applyDomTheme(theme);
  }, [theme]);

  const applyAccountTheme = useCallback((accountTheme: ThemeMode) => {
    setThemeState(accountTheme);
    applyDomTheme(accountTheme);
  }, []);

  const setTheme = useCallback(async (next: ThemeMode, persistToAccount = false) => {
    setThemeState(next);
    applyDomTheme(next);
    if (persistToAccount) {
      try {
        await apiRequest<{ profile: UserProfile }>('/api/profile/theme', {
          method: 'PATCH',
          body: JSON.stringify({ theme: next }),
        });
      } catch {
        // Keep local preference if offline/unauthenticated
      }
    }
  }, []);

  const toggleTheme = useCallback(
    async (persistToAccount = false) => {
      const next: ThemeMode = theme === 'light' ? 'dark' : 'light';
      await setTheme(next, persistToAccount);
    },
    [theme, setTheme]
  );

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme, applyAccountTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
