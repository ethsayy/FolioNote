import { ShieldCheck, Sparkles } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { Dialog } from '../../../components/ui/Dialog';

interface AiDisclosureModalProps {
  open: boolean;
  loading?: boolean;
  error?: string | null;
  onAccept: () => void;
  onDecline: () => void;
  onClose: () => void;
}

export function AiDisclosureModal({
  open,
  loading = false,
  error = null,
  onAccept,
  onDecline,
  onClose,
}: AiDisclosureModalProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="AI workload estimates & privacy"
      description="Optional Gemini-assisted effort estimates for your synced Canvas coursework."
    >
      <div className="space-y-4 text-sm text-[var(--text-secondary)]">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>What is sent to Gemini</span>
          </div>
          <p className="text-xs leading-relaxed">
            When you click <span className="font-medium text-[var(--text-primary)]">Estimate with AI</span>,
            FolioNote sends only the assignment title, sanitized description text (truncated to
            3,500 characters), points possible, submission type, and course name/code.
          </p>
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span>What stays private on FolioNote</span>
          </div>
          <p className="text-xs leading-relaxed">
            Your Canvas access token, grades, course files, classmates&apos; activity, and
            unrelated study notes are never sent. You can adjust any estimate manually or turn off
            AI estimates at any time.
          </p>
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={onDecline}
          >
            Keep AI estimates off
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={loading}
            onClick={onAccept}
          >
            Acknowledge &amp; enable AI estimates
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
