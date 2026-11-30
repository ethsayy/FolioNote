import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

interface ThemeToggleProps {
  persistToAccount?: boolean;
  showLabel?: boolean;
  className?: string;
}

export function ThemeToggle({
  persistToAccount = false,
  showLabel = false,
  className = '',
}: ThemeToggleProps) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={() => void toggleTheme(persistToAccount)}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      aria-pressed={isDark}
      className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-medium text-[var(--text-primary)] shadow-sm transition-transform duration-150 ease-out hover:-translate-y-0.5 active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] whitespace-nowrap shrink-0 cursor-pointer ${className}`}
    >
      {isDark ? (
        <Moon className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
      ) : (
        <Sun className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
      )}
      {showLabel ? <span>{isDark ? 'Dark mode' : 'Light mode'}</span> : null}
    </button>
  );
}
