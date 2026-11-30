import { useState } from 'react';
import { Check, Copy, Download, KeyRound, ShieldAlert } from 'lucide-react';
import type { RecoveryNotice } from '../context/AuthContext';

interface RecoveryKeyModalProps {
  notice: RecoveryNotice;
  onAcknowledge: () => void;
}

export function RecoveryKeyModal({ notice, onAcknowledge }: RecoveryKeyModalProps) {
  const [copied, setCopied] = useState(false);
  const [confirmedSaved, setConfirmedSaved] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(notice.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be restricted; user can still select or download
    }
  };

  const handleDownloadTxt = () => {
    const body = [
      'FolioNote Account Recovery Key',
      `Username: ${notice.username}`,
      `Recovery Key: ${notice.key}`,
      `Generated: ${new Date().toISOString()}`,
      '',
      'Store this key in a safe offline location. It is shown only once.',
      'If you lose both your password and this recovery key, your account cannot be recovered.',
    ].join('\n');

    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `folionote-recovery-key-${notice.username}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const isRecovery = notice.reason === 'recovery';
  const isSettingsRotation = notice.reason === 'rotation';
  const isReplacement = isRecovery || isSettingsRotation;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="recovery-modal-title"
              className="text-xl font-bold tracking-tight text-[var(--text-primary)]"
            >
              {isReplacement ? 'Save your new recovery key' : 'Save your account recovery key'}
            </h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {isRecovery
                ? 'Your password has been reset and your previous recovery key is now invalid. Save this replacement key before signing in.'
                : isSettingsRotation
                  ? 'Your previous recovery key has been invalidated. Save this replacement key offline before returning to Settings.'
                  : 'FolioNote does not use email or phone numbers. This one-time key is the only way to reset your password if you forget it.'}
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-4">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-secondary)]">
            <span>Account: {notice.username}</span>
            <span>Shown once only</span>
          </div>
          <p
            data-testid="one-time-recovery-key"
            className="mt-2 select-all break-all font-mono text-base font-semibold tracking-wide text-[var(--text-primary)]"
          >
            {notice.key}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy key</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownloadTxt}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download .txt</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-[var(--text-primary)]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <p>
            Only a cryptographic hash of this key is stored. FolioNote cannot display or retrieve
            it again after you close this dialog.
          </p>
        </div>

        <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={confirmedSaved}
            onChange={(e) => setConfirmedSaved(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[var(--border-hairline)] accent-[var(--accent-primary)]"
          />
          <span>I have saved this recovery key somewhere safe.</span>
        </label>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            disabled={!confirmedSaved}
            onClick={onAcknowledge}
            className="rounded-lg bg-[var(--accent-primary)] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer whitespace-nowrap shrink-0"
          >
            {isRecovery
              ? 'Continue to Sign In'
              : isSettingsRotation
                ? 'Return to Settings'
                : 'Enter Study Workspace'}
          </button>
        </div>
      </div>
    </div>
  );
}
