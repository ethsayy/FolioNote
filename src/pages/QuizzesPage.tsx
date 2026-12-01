import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  ClipboardCheck,
  History,
  Play,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
} from '../lib/workspaceCache';
import { formatUtcResetTime, QUIZ_QUESTION_TYPES } from '../shared/fileValidation';
import type {
  NoteSummaryRecord,
  QuotaStatus,
  QuizQuestionType,
  QuizSummaryRecord,
} from '../shared/schemas';
import { QuizConfigDialog } from '../components/QuizConfigDialog';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';

interface QuizzesListResponse {
  quizzes: QuizSummaryRecord[];
  quota: QuotaStatus;
}

function getQuestionTypeLabel(type: QuizQuestionType): string {
  return QUIZ_QUESTION_TYPES.find((item) => item.id === type)?.label ?? type;
}

export function QuizzesPage() {
  const cachedQuizzes = getWorkspaceCache<QuizzesListResponse>('quizzes:list');
  const cachedNotes = getWorkspaceCache<NoteSummaryRecord[]>('notes-library:notes');

  const [quizzes, setQuizzes] = useState<QuizSummaryRecord[]>(
    () => cachedQuizzes?.quizzes ?? []
  );
  const [quota, setQuota] = useState<QuotaStatus | null>(() => cachedQuizzes?.quota ?? null);
  const [notes, setNotes] = useState<NoteSummaryRecord[]>(() => cachedNotes ?? []);
  const [loading, setLoading] = useState(() => !cachedQuizzes);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [quizConfigOpen, setQuizConfigOpen] = useState(false);
  const [quizToDelete, setQuizToDelete] = useState<QuizSummaryRecord | null>(null);
  const [deletingQuiz, setDeletingQuiz] = useState(false);

  const loadQuizzes = useCallback(async () => {
    setLoadError(null);
    try {
      const [quizRes, notesRes] = await Promise.all([
        apiRequest<QuizzesListResponse>('/api/quizzes'),
        apiRequest<{ notes: NoteSummaryRecord[] }>('/api/notes?sort=newest').catch(() => ({
          notes: [],
        })),
      ]);
      setQuizzes(quizRes.quizzes);
      setQuota(quizRes.quota);
      setNotes(notesRes.notes);
      setWorkspaceCache('quizzes:list', quizRes);
      if (notesRes.notes.length > 0) {
        setWorkspaceCache('notes-library:notes', notesRes.notes);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load your quiz history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuizzes();
  }, [loadQuizzes]);

  const noteOptions = useMemo(
    () =>
      notes.map((n) => ({
        id: n.id,
        title: n.title,
        groupName: n.groupName,
      })),
    [notes]
  );

  const handleConfirmDelete = async () => {
    if (!quizToDelete) return;
    setDeletingQuiz(true);
    try {
      await apiRequest<{ deleted: boolean }>(
        `/api/quizzes/${encodeURIComponent(quizToDelete.id)}`,
        { method: 'DELETE' }
      );
      const removedTitle = quizToDelete.title;
      setQuizToDelete(null);
      setActionNotice(`Deleted quiz "${removedTitle}" and its saved attempts.`);
      invalidateWorkspaceCache('quizzes:list');
      await loadQuizzes();
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Could not delete quiz.');
      setQuizToDelete(null);
    } finally {
      setDeletingQuiz(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link
            to="/notes"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Notes Library</span>
          </Link>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Quizzes &amp; Attempt History
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Practice quizzes generated strictly from your saved study notes, with saved scores and
            answer reviews.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Button
            variant="primary"
            disabled={noteOptions.length === 0}
            onClick={() => setQuizConfigOpen(true)}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>New quiz</span>
          </Button>
        </div>
      </section>

      {/* Independent Daily Quiz Quota Strip */}
      {quota ? (
        <section
          aria-label="Daily quiz quota"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-xs"
        >
          <div className="flex items-center gap-2.5 text-[var(--text-primary)]">
            <ClipboardCheck
              className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>
              Daily quiz generation quota:{' '}
              <span className="font-mono font-semibold tabular-nums">
                {quota.usedToday} / {quota.dailyLimit}
              </span>{' '}
              used today (
              <span className="font-mono font-semibold tabular-nums">{quota.remaining}</span>{' '}
              remaining)
            </span>
          </div>
          <span className="text-[var(--text-secondary)]">
            Separate from note quota · Resets in {formatUtcResetTime()}
          </span>
        </section>
      ) : null}

      {actionNotice ? (
        <p
          role="status"
          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
        >
          {actionNotice}
        </p>
      ) : null}

      {/* Quiz List */}
      <section aria-label="Saved quizzes">
        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : loadError ? (
          <Card className="p-8 text-center">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {loadError}
            </p>
          </Card>
        ) : quizzes.length === 0 ? (
          <Card className="p-10 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
              <History className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">
              No quizzes generated yet
            </h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
              Open any study note or select multiple notes in your library to build a grounded
              practice quiz with instant grading and answer explanations.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              {noteOptions.length > 0 ? (
                <Button variant="primary" onClick={() => setQuizConfigOpen(true)}>
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                  <span>Generate first quiz</span>
                </Button>
              ) : (
                <Link
                  to="/notes"
                  className="inline-flex items-center justify-center rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap shrink-0"
                >
                  Open Notes Library
                </Link>
              )}
            </div>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {quizzes.map((quiz) => (
              <Card key={quiz.id} interactive className="flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        to={`/quizzes/${quiz.id}`}
                        className="block text-base font-semibold text-[var(--text-primary)] hover:text-[var(--accent-primary)]"
                      >
                        {quiz.title}
                      </Link>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          {quiz.questionCount}
                        </span>{' '}
                        questions · Created {new Date(quiz.createdAt).toLocaleDateString()}
                      </p>
                    </div>

                    {quiz.bestScore !== null ? (
                      <div className="shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 text-right">
                        <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                          Best
                        </div>
                        <div className="font-mono text-sm font-bold tabular-nums text-[var(--text-primary)]">
                          {quiz.bestScore}%
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Question types */}
                  <div className="flex flex-wrap gap-1.5">
                    {quiz.questionTypes.map((type) => (
                      <span
                        key={type}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        {getQuestionTypeLabel(type)}
                      </span>
                    ))}
                  </div>

                  {/* Source notes */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]">
                    <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Notes:</span>
                    {quiz.sourceNoteIds.map((sourceId, idx) => (
                      <Link
                        key={sourceId}
                        to={`/notes/${sourceId}`}
                        className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)] hover:underline"
                      >
                        {quiz.sourceNoteTitles[idx] ?? 'Study Note'}
                        {idx < quiz.sourceNoteIds.length - 1 ? ',' : ''}
                      </Link>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
                  <div className="text-[var(--text-secondary)]">
                    {quiz.attemptCount === 0 ? (
                      <span>Not attempted yet</span>
                    ) : (
                      <span>
                        <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          {quiz.attemptCount}
                        </span>{' '}
                        attempt{quiz.attemptCount === 1 ? '' : 's'} · Latest:{' '}
                        <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          {quiz.latestScore}%
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setQuizToDelete(quiz)}
                      aria-label={`Delete ${quiz.title}`}
                      className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>

                    {quiz.attemptCount > 0 ? (
                      <Link
                        to={`/quizzes/${quiz.id}?view=latest`}
                        className="font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:underline whitespace-nowrap"
                      >
                        Review latest
                      </Link>
                    ) : null}

                    <Link
                      to={`/quizzes/${quiz.id}`}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-primary)] px-2.5 py-1 font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap"
                    >
                      <Play className="h-3 w-3" aria-hidden="true" />
                      <span>{quiz.attemptCount > 0 ? 'Retake' : 'Take quiz'}</span>
                    </Link>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <QuizConfigDialog
        open={quizConfigOpen}
        onClose={() => setQuizConfigOpen(false)}
        availableNotes={noteOptions}
        initialNoteIds={[]}
        allowNoteSelection
      />

      {/* Delete Quiz Confirmation Dialog */}
      <Dialog
        open={Boolean(quizToDelete)}
        onClose={() => {
          if (!deletingQuiz) setQuizToDelete(null);
        }}
        title="Delete quiz"
        description="This permanently removes the quiz and all saved attempt scores."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            Are you sure you want to delete{' '}
            <span className="font-semibold">&ldquo;{quizToDelete?.title}&rdquo;</span>?
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={deletingQuiz}
              onClick={() => setQuizToDelete(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deletingQuiz}
              onClick={() => void handleConfirmDelete()}
            >
              Delete quiz
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
