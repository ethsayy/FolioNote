import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { ThemeToggle } from '../components/ThemeToggle';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardHeader, CardTitle } from '../components/ui/Card';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import type { AdminLimitTarget, AdminUserLimitSummary } from '../shared/schemas';

const PASSWORD_CHARSET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*-_';

function generateStrongAdminPassword(length = 20): string {
  const bytes = new Uint32Array(length);
  window.crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < length; i += 1) {
    raw += PASSWORD_CHARSET[bytes[i] % PASSWORD_CHARSET.length];
  }
  // Ensure at least 1 uppercase, 1 lowercase, 1 digit, and 1 symbol
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*-_';
  const extra = new Uint32Array(4);
  window.crypto.getRandomValues(extra);
  const chars = raw.split('');
  chars[0] = upper[extra[0] % upper.length];
  chars[1] = lower[extra[1] % lower.length];
  chars[2] = digits[extra[2] % digits.length];
  chars[3] = symbols[extra[3] % symbols.length];
  return chars.join('');
}

const TARGET_LABELS: Record<AdminLimitTarget, string> = {
  all: 'All limits (Notes + Quizzes + Rate limits)',
  notes: 'Note limits only',
  quizzes: 'Quiz limits only',
  rate_limits: 'Rate-limit cooldowns only',
};

export function AdminPage() {
  const {
    adminSession,
    refreshAdminSession,
    bootstrapAdmin,
    loginAdmin,
    logoutAdmin,
  } = useAuth();

  const [initializing, setInitializing] = useState(true);

  // Setup / Login form state
  const [loginUsername, setLoginUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedGenerated, setCopiedGenerated] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Admin dashboard state
  const [users, setUsers] = useState<AdminUserLimitSummary[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [directoryError, setDirectoryError] = useState<string | null>(null);

  // Reset form state
  const [targetUsername, setTargetUsername] = useState('ethsayy');
  const [resetTarget, setResetTarget] = useState<AdminLimitTarget>('all');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  // Rotate admin password state
  const [currentAdminPassword, setCurrentAdminPassword] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [confirmNewAdminPassword, setConfirmNewAdminPassword] = useState('');
  const [showRotatePasswords, setShowRotatePasswords] = useState(false);
  const [copiedRotated, setCopiedRotated] = useState(false);
  const [rotatingPassword, setRotatingPassword] = useState(false);
  const [rotateFeedback, setRotateFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const loadUsers = useCallback(async (search = '') => {
    setLoadingUsers(true);
    setDirectoryError(null);
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const data = await apiRequest<{ users: AdminUserLimitSummary[] }>(
        `/api/admin/users${qs}`
      );
      setUsers(data.users);
    } catch (err) {
      setDirectoryError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Could not load registered accounts.'
      );
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      const status = await refreshAdminSession();
      if (!active) return;
      if (status?.adminUsername) {
        setLoginUsername(status.adminUsername);
      }
      setInitializing(false);
      if (status?.authenticated) {
        void loadUsers('');
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [refreshAdminSession, loadUsers]);

  const handleGenerateSetupPassword = () => {
    const generated = generateStrongAdminPassword();
    setPassword(generated);
    setConfirmPassword(generated);
    setShowPassword(true);
    setCopiedGenerated(false);
    setAuthError(null);
  };

  const handleCopySetupPassword = async () => {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedGenerated(true);
      setTimeout(() => setCopiedGenerated(false), 2000);
    } catch {
      setCopiedGenerated(false);
    }
  };

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await bootstrapAdmin({ password, confirmPassword });
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      void loadUsers('');
    } catch (err) {
      setAuthError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Could not initialize the admin account.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await loginAdmin({ username: loginUsername, password });
      setPassword('');
      setShowPassword(false);
      void loadUsers('');
    } catch (err) {
      setAuthError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Could not sign in as admin.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleResetLimits = async (
    username: string,
    target: AdminLimitTarget
  ): Promise<void> => {
    const normalized = username.trim().toLowerCase();
    if (!normalized) {
      setResetFeedback({
        kind: 'error',
        message: 'Enter a username to reset limits for.',
      });
      return;
    }

    setResetSubmitting(true);
    setResetFeedback(null);
    try {
      const result = await apiRequest<{
        reset: boolean;
        target: AdminLimitTarget;
        username: string;
        releasedNoteCount: number;
        releasedQuizCount: number;
        clearedRateLimitBuckets: number;
        user: AdminUserLimitSummary;
      }>('/api/admin/limits/reset', {
        method: 'POST',
        body: JSON.stringify({ username: normalized, target }),
      });

      setUsers((prev) =>
        prev.some((u) => u.id === result.user.id)
          ? prev.map((u) => (u.id === result.user.id ? result.user : u))
          : [result.user, ...prev]
      );

      const details: string[] = [];
      if (target === 'notes' || target === 'all') {
        details.push(`${result.releasedNoteCount} note limit entry(s) released`);
      }
      if (target === 'quizzes' || target === 'all') {
        details.push(`${result.releasedQuizCount} quiz limit entry(s) released`);
      }
      if (target === 'rate_limits' || target === 'all') {
        details.push(`${result.clearedRateLimitBuckets} rate-limit bucket(s) cleared`);
      }

      setResetFeedback({
        kind: 'success',
        message: `Reset complete for ${result.username}: ${details.join(', ')}.`,
      });
    } catch (err) {
      setResetFeedback({
        kind: 'error',
        message:
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to reset user limits.',
      });
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleResetFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleResetLimits(targetUsername, resetTarget);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void loadUsers(searchQuery);
  };

  const handleGenerateRotatedPassword = () => {
    const generated = generateStrongAdminPassword();
    setNewAdminPassword(generated);
    setConfirmNewAdminPassword(generated);
    setShowRotatePasswords(true);
    setCopiedRotated(false);
    setRotateFeedback(null);
  };

  const handleCopyRotatedPassword = async () => {
    if (!newAdminPassword) return;
    try {
      await navigator.clipboard.writeText(newAdminPassword);
      setCopiedRotated(true);
      setTimeout(() => setCopiedRotated(false), 2000);
    } catch {
      setCopiedRotated(false);
    }
  };

  const handleRotatePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRotateFeedback(null);
    setRotatingPassword(true);
    try {
      await apiRequest<{ rotated: boolean }>('/api/admin/rotate-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: currentAdminPassword,
          newPassword: newAdminPassword,
          confirmNewPassword: confirmNewAdminPassword,
        }),
      });
      setCurrentAdminPassword('');
      setNewAdminPassword('');
      setConfirmNewAdminPassword('');
      setShowRotatePasswords(false);
      setRotateFeedback({
        kind: 'success',
        message: 'Admin password updated and previous admin sessions revoked.',
      });
    } catch (err) {
      setRotateFeedback({
        kind: 'error',
        message:
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Could not update admin password.',
      });
    } finally {
      setRotatingPassword(false);
    }
  };

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
        <div className="text-sm font-medium">Loading admin console…</div>
      </div>
    );
  }

  const adminUsername = adminSession?.adminUsername ?? 'admin';
  const isAuthenticated = Boolean(adminSession?.authenticated);
  const needsSetup = Boolean(adminSession?.needsSetup);

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] px-4 py-10 sm:px-6">
        <div className="mx-auto max-w-md">
          <div className="mb-6 flex items-center justify-between gap-4">
            <Link
              to="/login"
              className="text-sm font-medium text-[var(--accent-primary)] hover:underline"
            >
              &larr; Student sign in
            </Link>
            <ThemeToggle persistToAccount={false} showLabel />
          </div>

          <Card>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>FolioNote Administration</span>
            </div>

            <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
              {needsSetup ? 'Initialize admin account' : 'Admin console sign in'}
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              {needsSetup
                ? `Set the password for the "${adminUsername}" account. Generate a strong password and store it somewhere safe.`
                : `Sign in with the "${adminUsername}" account to inspect and reset user note, quiz, and rate limits.`}
            </p>

            {authError ? (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            ) : null}

            {needsSetup ? (
              <form
                onSubmit={(e) => void handleBootstrapSubmit(e)}
                className="mt-6 space-y-4"
                noValidate
              >
                <div>
                  <label
                    htmlFor="admin-setup-username"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Admin username
                  </label>
                  <input
                    id="admin-setup-username"
                    type="text"
                    readOnly
                    value={adminUsername}
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="admin-setup-password"
                      className="block text-sm font-medium text-[var(--text-primary)]"
                    >
                      Admin password
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateSetupPassword}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      Generate strong password
                    </button>
                  </div>
                  <div className="relative mt-1.5">
                    <input
                      id="admin-setup-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2.5 pl-3.5 pr-11 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {password ? (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                      <span className="truncate font-mono text-[var(--text-primary)]">
                        {showPassword ? password : '••••••••••••••••'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopySetupPassword()}
                        className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline shrink-0 cursor-pointer"
                      >
                        {copiedGenerated ? (
                          <>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            Copy password
                          </>
                        )}
                      </button>
                    </div>
                  ) : null}
                </div>

                <div>
                  <label
                    htmlFor="admin-setup-confirm"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Confirm admin password
                  </label>
                  <input
                    id="admin-setup-confirm"
                    name="confirmPassword"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter admin password"
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  loading={authSubmitting}
                  className="w-full"
                >
                  {authSubmitting ? 'Initializing…' : 'Set admin password & open console'}
                </Button>
              </form>
            ) : (
              <form
                onSubmit={(e) => void handleLoginSubmit(e)}
                className="mt-6 space-y-4"
                noValidate
              >
                <div>
                  <label
                    htmlFor="admin-login-username"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Username
                  </label>
                  <input
                    id="admin-login-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    required
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-login-password"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="admin-login-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter admin password"
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2.5 pl-3.5 pr-11 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  loading={authSubmitting}
                  className="w-full"
                >
                  {authSubmitting ? 'Signing in…' : 'Sign in to admin console'}
                </Button>
              </form>
            )}
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
            <div>
              <span className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
                FolioNote Admin
              </span>
              <span className="ml-3 hidden text-xs text-[var(--text-secondary)] sm:inline">
                Signed in as {adminSession?.admin?.username ?? adminUsername} · Quotas:{' '}
                {adminSession?.quotas.dailyNoteQuota ?? 6} notes/day ·{' '}
                {adminSession?.quotas.dailyQuizQuota ?? 20} quizzes/day
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <ThemeToggle persistToAccount={false} />
            <Link
              to="/login"
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
            >
              Student login
            </Link>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void logoutAdmin()}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {/* Direct Limit Reset Card */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Reset limits by username</CardTitle>
              <CardDescription>
                Release daily note quotas, quiz quotas, and per-user rate-limit cooldowns without deleting saved notes or quizzes.
              </CardDescription>
            </div>
          </CardHeader>

          {resetFeedback ? (
            <div
              role="status"
              className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3 text-sm ${
                resetFeedback.kind === 'success'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                  : 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
              }`}
            >
              {resetFeedback.kind === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{resetFeedback.message}</span>
            </div>
          ) : null}

          <form
            onSubmit={handleResetFormSubmit}
            className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-12 md:items-end"
          >
            <div className="md:col-span-5">
              <label
                htmlFor="reset-username-input"
                className="block text-sm font-medium text-[var(--text-primary)]"
              >
                Target username
              </label>
              <input
                id="reset-username-input"
                type="text"
                required
                value={targetUsername}
                onChange={(e) => setTargetUsername(e.target.value)}
                placeholder="e.g. ethsayy"
                className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              />
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="reset-scope-select"
                className="block text-sm font-medium text-[var(--text-primary)]"
              >
                Limit scope
              </label>
              <select
                id="reset-scope-select"
                value={resetTarget}
                onChange={(e) => setResetTarget(e.target.value as AdminLimitTarget)}
                className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              >
                {(Object.keys(TARGET_LABELS) as AdminLimitTarget[]).map((key) => (
                  <option key={key} value={key}>
                    {TARGET_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <Button
                type="submit"
                variant="primary"
                size="lg"
                loading={resetSubmitting}
                className="w-full"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {resetSubmitting ? 'Resetting…' : 'Reset limits'}
              </Button>
            </div>
          </form>
        </Card>

        {/* Registered Users & Quota Directory */}
        <Card>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Registered accounts &amp; usage</CardTitle>
              <CardDescription>
                Inspect active note and quiz quota counts and reset any user with one click.
              </CardDescription>
            </div>

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by username"
                  aria-label="Filter users by username"
                  className="w-48 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none sm:w-56"
                />
              </div>
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                loading={loadingUsers}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Refresh
              </Button>
            </form>
          </div>

          {directoryError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{directoryError}</span>
            </div>
          ) : null}

          <div className="mt-5 divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)]">
            {loadingUsers && users.length === 0 ? (
              <div className="p-6 text-center text-sm text-[var(--text-secondary)]">
                Loading accounts…
              </div>
            ) : users.length === 0 ? (
              <div className="p-6 text-center text-sm text-[var(--text-secondary)]">
                No registered student accounts matched.
              </div>
            ) : (
              users.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <UserCheck
                        className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                        {entry.username}
                      </span>
                      {entry.deletionStatus !== 'active' ? (
                        <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                          ({entry.deletionStatus})
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--text-secondary)]">
                      <span>
                        Notes today:{' '}
                        <strong className="text-[var(--text-primary)]">
                          {entry.noteQuota.usedToday}/{entry.noteQuota.dailyLimit}
                        </strong>{' '}
                        ({entry.totalActiveNoteUsage} total recorded)
                      </span>
                      <span>
                        Quizzes today:{' '}
                        <strong className="text-[var(--text-primary)]">
                          {entry.quizQuota.usedToday}/{entry.quizQuota.dailyLimit}
                        </strong>{' '}
                        ({entry.totalActiveQuizUsage} total recorded)
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={resetSubmitting}
                      onClick={() => {
                        setTargetUsername(entry.username);
                        setResetTarget('notes');
                        void handleResetLimits(entry.username, 'notes');
                      }}
                    >
                      Reset notes
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={resetSubmitting}
                      onClick={() => {
                        setTargetUsername(entry.username);
                        setResetTarget('quizzes');
                        void handleResetLimits(entry.username, 'quizzes');
                      }}
                    >
                      Reset quizzes
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={resetSubmitting}
                      onClick={() => {
                        setTargetUsername(entry.username);
                        setResetTarget('all');
                        void handleResetLimits(entry.username, 'all');
                      }}
                    >
                      Reset all
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>

        {/* Admin Password Security */}
        <Card>
          <div className="flex items-start gap-3">
            <KeyRound className="mt-0.5 h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <div>
              <CardTitle>Admin password security</CardTitle>
              <CardDescription>
                {adminSession?.envPasswordConfigured
                  ? 'Admin sign-in is currently controlled by the ADMIN_PASSWORD environment variable. Update it in Settings > Secrets if you want to change the password.'
                  : 'Rotate the database-stored password for the admin account. Rotating revokes all other active admin sessions.'}
              </CardDescription>
            </div>
          </div>

          {!adminSession?.envPasswordConfigured ? (
            <>
              {rotateFeedback ? (
                <div
                  role="status"
                  className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3 text-sm ${
                    rotateFeedback.kind === 'success'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                      : 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {rotateFeedback.kind === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{rotateFeedback.message}</span>
                </div>
              ) : null}

              <form
                onSubmit={(e) => void handleRotatePasswordSubmit(e)}
                className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3"
                noValidate
              >
                <div>
                  <label
                    htmlFor="admin-current-password"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Current password
                  </label>
                  <input
                    id="admin-current-password"
                    type={showRotatePasswords ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={currentAdminPassword}
                    onChange={(e) => setCurrentAdminPassword(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="admin-new-password"
                      className="block text-sm font-medium text-[var(--text-primary)]"
                    >
                      New password
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateRotatedPassword}
                      className="text-xs font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      Generate
                    </button>
                  </div>
                  <input
                    id="admin-new-password"
                    type={showRotatePasswords ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-confirm-new-password"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Confirm new password
                  </label>
                  <input
                    id="admin-confirm-new-password"
                    type={showRotatePasswords ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmNewAdminPassword}
                    onChange={(e) => setConfirmNewAdminPassword(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>

                <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-4 text-xs">
                    <button
                      type="button"
                      onClick={() => setShowRotatePasswords((prev) => !prev)}
                      className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
                    >
                      {showRotatePasswords ? 'Hide passwords' : 'Show passwords'}
                    </button>
                    {newAdminPassword ? (
                      <button
                        type="button"
                        onClick={() => void handleCopyRotatedPassword()}
                        className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {copiedRotated ? (
                          <>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            Copied new password
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            Copy generated password
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>

                  <Button
                    type="submit"
                    variant="secondary"
                    size="md"
                    loading={rotatingPassword}
                  >
                    {rotatingPassword ? 'Updating…' : 'Update admin password'}
                  </Button>
                </div>
              </form>
            </>
          ) : null}
        </Card>
      </main>
    </div>
  );
}
