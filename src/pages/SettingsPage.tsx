import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, KeyRound, LogOut, RefreshCw, ShieldCheck, Trash2, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { ThemeToggle } from '../components/ThemeToggle';
import { Button } from '../components/ui/Button';
import { Card, CardTitle } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { Dialog } from '../components/ui/Dialog';

export function SettingsPage() {
  const { user, logout, rotateRecoveryKey, deleteAccount } = useAuth();
  const navigate = useNavigate();

  // Rotate recovery key dialog state
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotatePassword, setRotatePassword] = useState('');
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  // Permanent account deletion dialog state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteUsername, setDeleteUsername] = useState('');
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const openRotateDialog = () => {
    setRotatePassword('');
    setRotateError(null);
    setRotateOpen(true);
  };

  const closeRotateDialog = () => {
    if (rotating) return;
    setRotateOpen(false);
    setRotatePassword('');
    setRotateError(null);
  };

  const handleRotateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rotatePassword) {
      setRotateError('Enter your current password to rotate your recovery key.');
      return;
    }

    setRotating(true);
    setRotateError(null);
    try {
      await rotateRecoveryKey(rotatePassword);
      setRotateOpen(false);
      setRotatePassword('');
    } catch (err) {
      setRotateError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Could not rotate recovery key.'
      );
    } finally {
      setRotating(false);
    }
  };

  const openDeleteDialog = () => {
    setDeletePassword('');
    setDeleteUsername('');
    setConfirmPermanent(false);
    setDeleteError(null);
    setDeleteOpen(true);
  };

  const closeDeleteDialog = () => {
    if (deleting) return;
    setDeleteOpen(false);
    setDeletePassword('');
    setDeleteUsername('');
    setConfirmPermanent(false);
    setDeleteError(null);
  };

  const handleDeleteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setDeleteError(null);

    if (!deletePassword) {
      setDeleteError('Enter your current password.');
      return;
    }

    const normalizedInput = deleteUsername.trim().toLowerCase();
    if (!normalizedInput || normalizedInput !== (user?.username ?? '')) {
      setDeleteError(`Type your exact username (${user?.username ?? ''}) to confirm deletion.`);
      return;
    }

    if (!confirmPermanent) {
      setDeleteError('Check the permanent deletion confirmation box to proceed.');
      return;
    }

    setDeleting(true);
    try {
      await deleteAccount({
        password: deletePassword,
        usernameConfirmation: deleteUsername,
        confirmPermanentDeletion: confirmPermanent,
      });
      setDeleteOpen(false);
      navigate('/login', { replace: true });
    } catch (err) {
      setDeleteError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Account deletion could not be completed.'
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
          Settings
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Manage your account preferences, appearance, recovery key, and permanent data removal.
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

      {/* Recovery Key Reminder + Rotation */}
      <Card className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
          <div>
            <CardTitle>Account recovery key</CardTitle>
            <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
              FolioNote stores only a cryptographic hash of your recovery key and cannot retrieve
              the previous key. If you misplaced it, you can invalidate the old key and generate a
              new one after verifying your current password.
            </p>
          </div>
        </div>

        <Button
          variant="secondary"
          data-testid="open-rotate-key-dialog"
          onClick={openRotateDialog}
          className="self-start sm:self-center"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>Rotate recovery key</span>
        </Button>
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

      {/* Permanent Account Deletion */}
      <Card className="border-red-500/35 bg-red-500/[0.03]">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="flex items-start gap-3">
            <Trash2 className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
            <div>
              <CardTitle>Delete account</CardTitle>
              <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                Permanently delete your account, active sessions, study notes, study groups,
                quizzes, quiz attempts, custom formatting profiles, uploaded source files, and
                saved DOCX exports. Your username is released only after full cleanup succeeds.
              </p>
            </div>
          </div>

          <Button
            variant="danger"
            data-testid="open-delete-account-dialog"
            onClick={openDeleteDialog}
            className="self-start sm:self-center"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Delete account</span>
          </Button>
        </div>
      </Card>

      {/* Rotate Recovery Key Dialog */}
      <Dialog
        open={rotateOpen}
        onClose={closeRotateDialog}
        title="Rotate recovery key"
        description="Re-enter your current password to invalidate your old recovery key and generate a new one-time key."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleRotateSubmit(e)} className="space-y-4">
          {rotateError ? (
            <div
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300"
            >
              {rotateError}
            </div>
          ) : null}

          <div>
            <label
              htmlFor="rotate-key-password"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Current password
            </label>
            <input
              id="rotate-key-password"
              data-testid="rotate-key-password"
              type="password"
              autoComplete="current-password"
              value={rotatePassword}
              onChange={(e) => setRotatePassword(e.target.value)}
              disabled={rotating}
              placeholder="Enter your password"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <Button variant="secondary" onClick={closeRotateDialog} disabled={rotating}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={rotating}
              data-testid="confirm-rotate-key"
            >
              {rotating ? 'Generating key…' : 'Generate new key'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Account Confirmation Dialog */}
      <Dialog
        open={deleteOpen}
        onClose={closeDeleteDialog}
        title="Delete account permanently"
        description="This permanently erases all of your FolioNote files and database records."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleDeleteSubmit(e)} className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3.5 text-xs leading-relaxed text-[var(--text-primary)]">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
              aria-hidden="true"
            />
            <p>
              All active sessions are revoked immediately, and your saved notes, groups, quizzes,
              attempts, custom formatting profiles, uploads, and DOCX exports will be permanently
              deleted.
            </p>
          </div>

          {deleteError ? (
            <div
              role="alert"
              data-testid="delete-account-error"
              className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300"
            >
              {deleteError}
            </div>
          ) : null}

          <div>
            <label
              htmlFor="delete-account-password"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Current password
            </label>
            <input
              id="delete-account-password"
              data-testid="delete-account-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              disabled={deleting}
              placeholder="Re-enter your current password"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="delete-account-username"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Type <span className="font-mono font-semibold">{user?.username}</span> to confirm
            </label>
            <input
              id="delete-account-username"
              data-testid="delete-account-username"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={deleteUsername}
              onChange={(e) => setDeleteUsername(e.target.value)}
              disabled={deleting}
              placeholder={user?.username ?? 'username'}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <Checkbox
            id="confirm-permanent-deletion"
            checked={confirmPermanent}
            onChange={setConfirmPermanent}
            disabled={deleting}
            label="I understand that deleting my account permanently removes all study data and cannot be undone."
          />

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <Button variant="secondary" onClick={closeDeleteDialog} disabled={deleting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={deleting}
              data-testid="confirm-delete-account"
            >
              {deleting ? 'Deleting account…' : 'Permanently delete account'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
