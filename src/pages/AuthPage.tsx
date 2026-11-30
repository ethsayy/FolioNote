import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { ThemeToggle } from '../components/ThemeToggle';

type AuthMode = 'login' | 'register' | 'recover';

interface AuthPageProps {
  mode: AuthMode;
}

export function AuthPage({ mode }: AuthPageProps) {
  const { login, register, recoverPassword } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const switchMode = (nextMode: AuthMode) => {
    setErrorMessage(null);
    setPassword('');
    setConfirmPassword('');
    setRecoveryKey('');
    if (nextMode === 'login') navigate('/login');
    else if (nextMode === 'register') navigate('/register');
    else navigate('/recover');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        const role = await login({ username, password });
        navigate(role === 'admin' ? '/admin' : '/', { replace: true });
      } else if (mode === 'register') {
        await register({ username, password, confirmPassword });
      } else {
        await recoverPassword({
          username,
          recoveryKey,
          newPassword: password,
          confirmNewPassword: confirmPassword,
        });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else if (err instanceof TypeError) {
        setErrorMessage('Unable to reach the server. Please check your connection and try again.');
      } else if (err instanceof Error && err.message) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to reach the server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const headingText =
    mode === 'login'
      ? 'Sign in to your study workspace'
      : mode === 'register'
        ? 'Create a student account'
        : 'Reset password with recovery key';

  const subtitleText =
    mode === 'login'
      ? 'Enter your username and password to open your private notes and quizzes.'
      : mode === 'register'
        ? 'Username and password only. No email address or phone number required.'
        : 'Enter your normalized username, one-time recovery key, and a new password.';

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="mx-auto grid min-h-screen max-w-6xl grid-cols-1 items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12 lg:gap-14">
        {/* Left editorial overview */}
        <section className="lg:col-span-6">
          <p className="text-sm font-semibold tracking-wide text-[var(--accent-primary)]">
            FolioNote
          </p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-[var(--text-primary)] sm:text-4xl lg:text-5xl">
            Structured study notes and grounded quizzes from your lesson files.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-[var(--text-secondary)]">
            Built for senior high school and incoming college students. Upload teacher
            presentations, handouts, or scans, organize notes in your private library,
            and review with source-grounded practice questions.
          </p>

          <dl className="mt-8 grid grid-cols-1 gap-5 border-t border-[var(--border-hairline)] pt-6 sm:grid-cols-3">
            <div>
              <dt className="text-sm font-semibold text-[var(--text-primary)]">
                01. Private by default
              </dt>
              <dd className="mt-1 text-sm text-[var(--text-secondary)]">
                Username-only accounts with isolated notes and private exports.
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-[var(--text-primary)]">
                02. Editable &amp; DOCX ready
              </dt>
              <dd className="mt-1 text-sm text-[var(--text-secondary)]">
                Refine structured study notes and export matching Word files.
              </dd>
            </div>
            <div>
              <dt className="text-sm font-semibold text-[var(--text-primary)]">
                03. Recovery key safety
              </dt>
              <dd className="mt-1 text-sm text-[var(--text-secondary)]">
                One-time recovery key generated at signup instead of email reset.
              </dd>
            </div>
          </dl>
        </section>

        {/* Right authentication card */}
        <section className="lg:col-span-6">
          <div className="mx-auto w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-sm sm:p-8">
            <div
              role="tablist"
              aria-label="Account access mode"
              className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-subtle)] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => switchMode('login')}
                className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'login'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                onClick={() => switchMode('register')}
                className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'register'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Create account
              </button>
            </div>

            <div className="mt-6">
              <h2 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
                {headingText}
              </h2>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{subtitleText}</p>
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4" noValidate>
              <div>
                <label
                  htmlFor="auth-username"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Username
                </label>
                <input
                  id="auth-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. alex_santos"
                  className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                />
                {mode === 'register' ? (
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    3–32 characters: letters, numbers, underscores, hyphens, or periods.
                  </p>
                ) : null}
              </div>

              {mode === 'recover' ? (
                <div>
                  <label
                    htmlFor="auth-recovery-key"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Account recovery key
                  </label>
                  <input
                    id="auth-recovery-key"
                    name="recoveryKey"
                    type="text"
                    required
                    value={recoveryKey}
                    onChange={(e) => setRecoveryKey(e.target.value)}
                    placeholder="FN-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  {mode === 'recover' ? 'New password' : 'Password'}
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="auth-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2.5 pl-3.5 pr-11 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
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
                {mode !== 'login' ? (
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    At least 8 characters including a letter and a number or symbol.
                  </p>
                ) : null}
              </div>

              {mode !== 'login' ? (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    {mode === 'recover' ? 'Confirm new password' : 'Confirm password'}
                  </label>
                  <input
                    id="auth-confirm-password"
                    name="confirmPassword"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>
              ) : null}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white transition-transform duration-150 ease-out hover:bg-[var(--accent-primary-hover)] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer"
              >
                {submitting
                  ? 'Processing…'
                  : mode === 'login'
                    ? 'Sign in'
                    : mode === 'register'
                      ? 'Create account'
                      : 'Reset password'}
              </button>
            </form>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-4 text-xs text-[var(--text-secondary)]">
              {mode === 'recover' ? (
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  Back to sign in
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode('recover')}
                  className="font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  Forgot password? Use recovery key
                </button>
              )}

              <div className="flex items-center gap-3">
                <Link
                  to="/admin"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                >
                  Admin
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/privacy"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                >
                  Privacy &amp; AI notice
                </Link>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Lower-right theme toggle per PROJECT.md Section 10 */}
      <div className="fixed bottom-5 right-5 z-30">
        <ThemeToggle persistToAccount={false} showLabel />
      </div>
    </div>
  );
}
