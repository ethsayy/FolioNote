import { Link, useNavigate } from 'react-router-dom';
import { KeyRound, LogOut, ShieldCheck, Trash2, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';
import { Button } from '../components/ui/Button';
import { Card, CardTitle } from '../components/ui/Card';

export function SettingsPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
          Settings
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Manage your account preferences, appearance, and session security.
        </p>
      </div>

      {/* Account Identity */}
      <Card>
        <div className="flex items-center gap-2.5">
          <User className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          <CardTitle>Account</CardTitle>
        </div>

        <dl className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--border-hairline)] pt-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium text-[var(--text-secondary)]">Username</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[var(--text-primary)]">
              {user?.username}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-[var(--text-secondary)]">Member since</dt>
            <dd className="mt-1 font-mono text-sm tabular-nums text-[var(--text-primary)]">
              {user?.createdAt ? new Date(user.createdAt).toLocaleDateString() : '—'}
            </dd>
          </div>
        </dl>
      </Card>

      {/* Appearance */}
      <Card className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <CardTitle>Theme</CardTitle>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Light mode uses warm white and orange; dark mode uses near-black and blue.
            Saved to your account.
          </p>
        </div>
        <ThemeToggle persistToAccount showLabel />
      </Card>

      {/* Recovery Key Reminder (never reveals stored key) */}
      <Card>
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
          <div>
            <CardTitle>Account recovery key</CardTitle>
            <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
              Your one-time recovery key was shown only during registration and is stored
              solely as a cryptographic hash. FolioNote cannot display or retrieve the
              original key. Keep your saved copy in a safe place if you ever need to reset
              your password.
            </p>
          </div>
        </div>
      </Card>

      {/* Privacy & Session Actions */}
      <Card className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
          <div>
            <CardTitle>Privacy &amp; sign out</CardTitle>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Review how lesson material is processed in our{' '}
              <Link to="/privacy" className="font-medium text-[var(--accent-primary)] hover:underline">
                Privacy &amp; AI Notice
              </Link>
              .
            </p>
          </div>
        </div>

        <Button variant="secondary" onClick={() => void handleSignOut()}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>Sign out</span>
        </Button>
      </Card>

      {/* Delete Account Placeholder (Phase 7) */}
      <Card>
        <div className="flex items-start gap-3">
          <Trash2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
          <div>
            <CardTitle>Delete account</CardTitle>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Permanent account deletion requiring password re-authentication, typed username
              confirmation, and full file/database cleanup will be enabled in Phase 7.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
