import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckSquare, Loader2, Sparkles, Square } from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  formatUtcResetTime,
  QUIZ_QUESTION_TYPES,
  validateQuizConfig,
  type QuizQuestionTypeId,
} from '../shared/fileValidation';
import type { QuotaStatus, QuizSummaryRecord, QuizTakingRecord } from '../shared/schemas';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Dialog } from './ui/Dialog';
import { Slider } from './ui/Slider';

export interface QuizConfigNoteOption {
  id: string;
  title: string;
  groupName?: string | null;
}

interface QuizConfigDialogProps {
  open: boolean;
  onClose: () => void;
  availableNotes: QuizConfigNoteOption[];
  initialNoteIds: string[];
  allowNoteSelection?: boolean;
  defaultTitle?: string;
}

interface QuizzesListResponse {
  quizzes: QuizSummaryRecord[];
  quota: QuotaStatus;
}

interface GenerateQuizResponse {
  quiz: QuizTakingRecord;
  quota: QuotaStatus;
  replayed: boolean;
}

function createQuizIdempotencyKey(): string {
  return `quiz_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function QuizConfigDialog({
  open,
  onClose,
  availableNotes,
  initialNoteIds,
  allowNoteSelection = false,
  defaultTitle = '',
}: QuizConfigDialogProps) {
  const navigate = useNavigate();

  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>(initialNoteIds);
  const [quizTitle, setQuizTitle] = useState(defaultTitle);
  const [questionCount, setQuestionCount] = useState(8);
  const [selectedTypes, setSelectedTypes] = useState<QuizQuestionTypeId[]>([
    'multiple_choice',
    'identification',
  ]);
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;

    const validIds = new Set(availableNotes.map((n) => n.id));
    const filteredInitial = initialNoteIds.filter((id) => validIds.has(id));
    if (filteredInitial.length > 0) {
      setSelectedNoteIds(filteredInitial);
    } else if (availableNotes.length === 1) {
      setSelectedNoteIds([availableNotes[0].id]);
    } else {
      setSelectedNoteIds([]);
    }

    setQuizTitle(defaultTitle);
    setErrorMessage(null);
    idempotencyKeyRef.current = null;

    let active = true;
    setLoadingQuota(true);
    apiRequest<QuizzesListResponse>('/api/quizzes')
      .then((res) => {
        if (active) setQuota(res.quota);
      })
      .catch(() => {
        // Non-blocking: quota enforcement still happens server-side
      })
      .finally(() => {
        if (active) setLoadingQuota(false);
      });

    return () => {
      active = false;
    };
  }, [open, availableNotes, initialNoteIds, defaultTitle]);

  const selectedNotes = useMemo(() => {
    const idSet = new Set(selectedNoteIds);
    return availableNotes.filter((n) => idSet.has(n.id));
  }, [availableNotes, selectedNoteIds]);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = null;
  };

  const toggleNote = (noteId: string) => {
    if (generating) return;
    resetIdempotency();
    setErrorMessage(null);
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  };

  const toggleQuestionType = (id: QuizQuestionTypeId, checked: boolean) => {
    if (generating) return;
    resetIdempotency();
    setErrorMessage(null);
    setSelectedTypes((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id)
    );
  };

  const suggestedTitle = useMemo(() => {
    if (selectedNotes.length === 1) {
      return `${selectedNotes[0].title} — Quiz`;
    }
    if (selectedNotes.length > 1) {
      return `Combined Quiz (${selectedNotes.length} notes)`;
    }
    return 'Practice Quiz';
  }, [selectedNotes]);

  const quotaExhausted = quota !== null && quota.remaining <= 0;

  const handleGenerate = async () => {
    if (selectedNoteIds.length === 0) {
      setErrorMessage('Select at least one study note to generate a quiz.');
      return;
    }

    const check = validateQuizConfig({ questionCount, selectedTypes });
    if (!check.valid) {
      setErrorMessage(check.error);
      return;
    }

    if (quotaExhausted && quota) {
      setErrorMessage(
        `Daily quiz limit reached (${quota.usedToday}/${quota.dailyLimit} used). Resets in ${formatUtcResetTime()}.`
      );
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createQuizIdempotencyKey();
    }

    setGenerating(true);
    setErrorMessage(null);

    try {
      const response = await apiRequest<GenerateQuizResponse>('/api/quizzes/generate', {
        method: 'POST',
        body: JSON.stringify({
          title: quizTitle.trim() || undefined,
          noteIds: selectedNoteIds,
          questionCount,
          questionTypes: selectedTypes,
          idempotencyKey: idempotencyKeyRef.current,
        }),
      });

      setQuota(response.quota);
      onClose();
      navigate(`/quizzes/${response.quiz.id}`);
    } catch (err) {
      idempotencyKeyRef.current = null;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to generate quiz right now. Please try again.'
      );
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!generating) onClose();
      }}
      title={selectedNotes.length > 1 ? 'Configure combined quiz' : 'Configure practice quiz'}
      description={
        selectedNotes.length === 1
          ? `Questions will be generated strictly from "${selectedNotes[0].title}".`
          : selectedNotes.length > 1
            ? `Questions will be combined across ${selectedNotes.length} selected notes, with source attribution per item.`
            : 'Choose at least one saved note, question count, and question types.'
      }
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-5">
        {allowNoteSelection && availableNotes.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-[var(--text-primary)]">
                Source notes ({selectedNoteIds.length} selected)
              </span>
              {availableNotes.length > 1 ? (
                <button
                  type="button"
                  disabled={generating}
                  onClick={() => {
                    resetIdempotency();
                    setErrorMessage(null);
                    setSelectedNoteIds((prev) =>
                      prev.length === availableNotes.length
                        ? []
                        : availableNotes.slice(0, 20).map((n) => n.id)
                    );
                  }}
                  className="text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer disabled:opacity-50"
                >
                  {selectedNoteIds.length === availableNotes.length
                    ? 'Clear selection'
                    : 'Select visible'}
                </button>
              ) : null}
            </div>
            <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2">
              {availableNotes.map((noteItem) => {
                const checked = selectedNoteIds.includes(noteItem.id);
                return (
                  <button
                    key={noteItem.id}
                    type="button"
                    disabled={generating}
                    onClick={() => toggleNote(noteItem.id)}
                    aria-pressed={checked}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                      checked
                        ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {checked ? (
                        <CheckSquare
                          className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <Square className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{noteItem.title}</span>
                    </span>
                    {noteItem.groupName ? (
                      <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                        {noteItem.groupName}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div>
          <label
            htmlFor="quiz-config-title"
            className="block text-sm font-medium text-[var(--text-primary)]"
          >
            Quiz title (optional)
          </label>
          <input
            id="quiz-config-title"
            type="text"
            maxLength={160}
            disabled={generating}
            value={quizTitle}
            onChange={(e) => {
              resetIdempotency();
              setQuizTitle(e.target.value);
            }}
            placeholder={suggestedTitle}
            className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
          />
        </div>

        <div className="space-y-1.5">
          <Slider
            label="Number of questions"
            min={5}
            max={50}
            value={questionCount}
            unitLabel="questions"
            disabled={generating}
            onChange={(val) => {
              resetIdempotency();
              setErrorMessage(null);
              setQuestionCount(val);
            }}
          />
          {questionCount > 15 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              5–10 questions generate fastest; larger quizzes are split into parallel batches.
            </p>
          ) : null}
        </div>

        <fieldset className="space-y-2.5" disabled={generating}>
          <legend className="text-sm font-medium text-[var(--text-primary)]">
            Question types (select at least one)
          </legend>
          <div className="grid grid-cols-1 gap-2.5">
            {QUIZ_QUESTION_TYPES.map((qType) => (
              <Checkbox
                key={qType.id}
                checked={selectedTypes.includes(qType.id)}
                disabled={generating}
                onChange={(checked) => toggleQuestionType(qType.id, checked)}
                label={qType.label}
                description={qType.description}
              />
            ))}
          </div>
        </fieldset>

        {/* Pre-generation summary & independent quiz quota */}
        <div className="space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 px-3.5 py-3 text-xs text-[var(--text-secondary)]">
          <div>
            Summary:{' '}
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {questionCount}
            </span>{' '}
            questions ·{' '}
            <span className="font-medium text-[var(--text-primary)]">
              {selectedTypes.length > 0
                ? selectedTypes
                    .map((id) => QUIZ_QUESTION_TYPES.find((t) => t.id === id)?.label)
                    .join(', ')
                : 'None selected'}
            </span>{' '}
            ·{' '}
            <span className="font-medium text-[var(--text-primary)]">
              {selectedNotes.length === 1
                ? '1 note'
                : `${selectedNotes.length} notes`}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span>
              Daily quiz quota:{' '}
              {loadingQuota ? (
                <span>Checking…</span>
              ) : quota ? (
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {quota.usedToday} / {quota.dailyLimit} used ({quota.remaining} left)
                </span>
              ) : (
                <span>Separate from daily note quota</span>
              )}
            </span>
            <span>Resets at 00:00 UTC</span>
          </div>
        </div>

        {errorMessage ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hairline)] pt-4">
          <Button variant="ghost" disabled={generating} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={generating}
            disabled={selectedNoteIds.length === 0 || selectedTypes.length === 0 || quotaExhausted}
            onClick={() => void handleGenerate()}
          >
            {generating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Generating quiz…</span>
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>Generate quiz</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
