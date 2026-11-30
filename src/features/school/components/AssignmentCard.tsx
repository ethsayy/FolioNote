import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Loader2, PencilLine, RotateCcw, Sparkles } from 'lucide-react';
import {
  formatAssignmentTypeLabel,
  formatConfidenceLabel,
  formatDurationRange,
  formatSchoolDateTime,
  formatSubmissionStateLabel,
  getEffectiveEstimate,
} from '../../../shared/schoolFormatters';
import { Button } from '../../../components/ui/Button';
import {
  generateAssignmentAiEstimate,
  isSafeHttpUrl,
  saveAssignmentEstimateOverride,
} from '../schoolApi';
import type { PublicLmsConnection, SchoolAssignmentWithDetails } from '../schoolTypes';

interface AssignmentCardProps {
  assignment: SchoolAssignmentWithDetails;
  variant?: 'overdue' | 'upcoming' | 'no_due_date';
  showCourseLink?: boolean;
  interactiveEstimates?: boolean;
  connection?: PublicLmsConnection | null;
  onAssignmentUpdated?: (
    updated: SchoolAssignmentWithDetails,
    updatedConnection?: PublicLmsConnection | null
  ) => void;
  onRequireAiConsent?: (assignmentId: string) => void;
}

export function AssignmentCard({
  assignment,
  variant = 'upcoming',
  showCourseLink = true,
  interactiveEstimates = false,
  connection = null,
  onAssignmentUpdated,
  onRequireAiConsent,
}: AssignmentCardProps) {
  const [estimatingAi, setEstimatingAi] = useState(false);
  const [editingOverride, setEditingOverride] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const effective = getEffectiveEstimate(assignment.estimate);

  const [difficultyInput, setDifficultyInput] = useState<string>(
    String(effective.difficulty ?? 3)
  );
  const [minMinutesInput, setMinMinutesInput] = useState<string>(
    String(effective.minMinutes ?? 30)
  );
  const [maxMinutesInput, setMaxMinutesInput] = useState<string>(
    String(effective.maxMinutes ?? 60)
  );

  const formattedDue = formatSchoolDateTime(
    assignment.dueAt ?? assignment.dueAtRaw,
    assignment.courseTimeZone
  );
  const resolvedTypeRaw =
    assignment.assignmentType && assignment.assignmentType !== 'other'
      ? assignment.assignmentType
      : effective.aiAssignmentType || assignment.assignmentType;
  const typeLabel = formatAssignmentTypeLabel(resolvedTypeRaw);
  const submissionLabel = formatSubmissionStateLabel(
    assignment.submissionState,
    assignment.isCompleted
  );

  const dueDisplay = formattedDue
    ? variant === 'overdue'
      ? `Overdue · Was due ${formattedDue.formatted}`
      : `Due ${formattedDue.formatted}`
    : 'No due date listed';

  const hasSafeCanvasUrl = isSafeHttpUrl(assignment.sourceUrl);
  const canRunAiDirectly = Boolean(
    connection?.aiDisclosureAcknowledgedAt && connection.aiEstimatesEnabled
  );

  const openEditor = () => {
    setActionError(null);
    setDifficultyInput(String(effective.difficulty ?? 3));
    setMinMinutesInput(String(effective.minMinutes ?? 30));
    setMaxMinutesInput(String(effective.maxMinutes ?? 60));
    setEditingOverride(true);
  };

  const handleGenerateAi = async () => {
    setActionError(null);
    if (!canRunAiDirectly) {
      onRequireAiConsent?.(assignment.id);
      return;
    }

    setEstimatingAi(true);
    try {
      const res = await generateAssignmentAiEstimate(assignment.id, false);
      if (res.assignment && onAssignmentUpdated) {
        onAssignmentUpdated(res.assignment, res.connection);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to estimate this assignment right now.'
      );
    } finally {
      setEstimatingAi(false);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);

    const diffNum = Number(difficultyInput);
    const minNum = Number(minMinutesInput);
    const maxNum = Number(maxMinutesInput);

    if (!Number.isInteger(diffNum) || diffNum < 1 || diffNum > 5) {
      setActionError('Difficulty must be a whole number from 1 to 5.');
      return;
    }
    if (!Number.isInteger(minNum) || minNum < 5 || minNum > 1440) {
      setActionError('Minimum duration must be between 5 and 1,440 minutes.');
      return;
    }
    if (!Number.isInteger(maxNum) || maxNum < minNum || maxNum > 1440) {
      setActionError('Maximum duration must be at least the minimum (up to 1,440 min).');
      return;
    }

    setSavingOverride(true);
    try {
      const res = await saveAssignmentEstimateOverride(assignment.id, {
        difficulty: diffNum,
        minMinutes: minNum,
        maxMinutes: maxNum,
      });
      if (res.assignment && onAssignmentUpdated) {
        onAssignmentUpdated(res.assignment);
      }
      setEditingOverride(false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not save your estimate adjustment.'
      );
    } finally {
      setSavingOverride(false);
    }
  };

  const handleClearOverride = async () => {
    setActionError(null);
    setSavingOverride(true);
    try {
      const res = await saveAssignmentEstimateOverride(assignment.id, { clearOverride: true });
      if (res.assignment && onAssignmentUpdated) {
        onAssignmentUpdated(res.assignment);
      }
      setEditingOverride(false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not clear your custom estimate.'
      );
    } finally {
      setSavingOverride(false);
    }
  };

  return (
    <article className="py-3.5 first:pt-1 last:pb-0">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <Link
              to={`/school/courses/${assignment.courseId}`}
              className="text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
            >
              {assignment.title}
            </Link>
            {assignment.pointsPossible !== null ? (
              <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                · {assignment.pointsPossible} pts
              </span>
            ) : null}
          </div>

          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--text-secondary)]">
            {showCourseLink ? (
              <>
                <span className="font-medium text-[var(--text-primary)]">
                  {assignment.courseCode || assignment.courseName}
                </span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span
              className={`font-mono tabular-nums ${
                variant === 'overdue'
                  ? 'font-semibold text-red-700 dark:text-red-400'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {dueDisplay}
            </span>
            <span aria-hidden="true">·</span>
            <span>{submissionLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{typeLabel}</span>
          </p>

          {assignment.descriptionExcerpt ? (
            <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {assignment.descriptionExcerpt}
            </p>
          ) : null}

          {effective.source !== 'none' || interactiveEstimates ? (
            <div className="mt-2 space-y-1 text-xs">
              {effective.source !== 'none' ? (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--text-primary)]">
                  <span className="font-mono font-semibold tabular-nums">
                    Difficulty {effective.difficulty}/5
                  </span>
                  <span aria-hidden="true" className="text-[var(--text-secondary)]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatDurationRange(effective.minMinutes, effective.maxMinutes)}
                  </span>
                  <span aria-hidden="true" className="text-[var(--text-secondary)]">
                    ·
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    {effective.source === 'student'
                      ? 'Student adjusted'
                      : `AI estimate (${formatConfidenceLabel(effective.aiConfidence)})`}
                  </span>
                </p>
              ) : (
                <p className="text-[var(--text-secondary)]">
                  Workload: <span className="font-medium">Not estimated</span>
                </p>
              )}

              {effective.hasStudentOverride && effective.hasAiEstimate ? (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Original AI estimate: Difficulty {effective.aiDifficulty}/5 ·{' '}
                  {formatDurationRange(effective.aiMinMinutes, effective.aiMaxMinutes)}
                </p>
              ) : null}

              {interactiveEstimates && effective.aiReason ? (
                <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {effective.aiReason}
                </p>
              ) : null}
            </div>
          ) : null}

          {actionError ? (
            <p
              role="alert"
              className="mt-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs text-red-700 dark:text-red-300"
            >
              {actionError}
            </p>
          ) : null}

          {interactiveEstimates && editingOverride ? (
            <form
              onSubmit={(e) => void handleSaveOverride(e)}
              className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--text-secondary)]">Difficulty (1–5)</span>
                  <select
                    aria-label={`Difficulty rating for ${assignment.title}`}
                    value={difficultyInput}
                    onChange={(e) => setDifficultyInput(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    <option value="1">1 — Very light</option>
                    <option value="2">2 — Light</option>
                    <option value="3">3 — Moderate</option>
                    <option value="4">4 — Challenging</option>
                    <option value="5">5 — Heavy</option>
                  </select>
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--text-secondary)]">Min minutes</span>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    step={5}
                    aria-label={`Minimum minutes for ${assignment.title}`}
                    value={minMinutesInput}
                    onChange={(e) => setMinMinutesInput(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--text-secondary)]">Max minutes</span>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    step={5}
                    aria-label={`Maximum minutes for ${assignment.title}`}
                    value={maxMinutesInput}
                    onChange={(e) => setMaxMinutesInput(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  {effective.hasStudentOverride ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={savingOverride}
                      onClick={() => void handleClearOverride()}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {effective.hasAiEstimate ? 'Reset to AI estimate' : 'Clear override'}
                      </span>
                    </Button>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={savingOverride}
                    onClick={() => {
                      setActionError(null);
                      setEditingOverride(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" loading={savingOverride}>
                    Save estimate
                  </Button>
                </div>
              </div>
            </form>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0 pt-0.5">
          {interactiveEstimates ? (
            <>
              <button
                type="button"
                disabled={estimatingAi}
                onClick={() => void handleGenerateAi()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
              >
                {estimatingAi ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                )}
                <span>
                  {estimatingAi
                    ? 'Estimating…'
                    : effective.hasAiEstimate
                      ? 'Re-estimate AI'
                      : 'Estimate with AI'}
                </span>
              </button>

              <button
                type="button"
                onClick={openEditor}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap shrink-0"
              >
                <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Adjust</span>
              </button>
            </>
          ) : null}

          {showCourseLink ? (
            <Link
              to={`/school/courses/${assignment.courseId}`}
              className="text-xs font-medium text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
            >
              Course
            </Link>
          ) : null}
          {hasSafeCanvasUrl ? (
            <a
              href={assignment.sourceUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <span>Canvas</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      </div>
    </article>
  );
}
