import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  List,
  MinusCircle,
  RotateCcw,
  Send,
  SquareStack,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { QUIZ_QUESTION_TYPES } from '../shared/fileValidation';
import type {
  QuizAnswerSubmission,
  QuizAttemptRecord,
  QuizAttemptSummary,
  QuizQuestionForTaking,
  QuizQuestionGrade,
  QuizQuestionType,
  QuizTakingRecord,
} from '../shared/schemas';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';

interface QuizDetailResponse {
  quiz: QuizTakingRecord;
  attempts: QuizAttemptSummary[];
}

interface DraftAnswerState {
  selectedOptionIndex: number | null;
  textAnswer: string;
  itemAnswers: string[];
}

type ViewLayoutMode = 'single' | 'list';

function getTypeLabel(type: QuizQuestionType): string {
  return QUIZ_QUESTION_TYPES.find((item) => item.id === type)?.label ?? type;
}

function buildEmptyDrafts(questions: QuizQuestionForTaking[]): Record<string, DraftAnswerState> {
  const map: Record<string, DraftAnswerState> = {};
  for (const q of questions) {
    map[q.id] = {
      selectedOptionIndex: null,
      textAnswer: '',
      itemAnswers:
        q.type === 'enumeration'
          ? Array.from({ length: q.expectedItemCount ?? 3 }, () => '')
          : [],
    };
  }
  return map;
}

function isQuestionAnswered(
  q: QuizQuestionForTaking,
  draft: DraftAnswerState | undefined
): boolean {
  if (!draft) return false;
  if (q.type === 'multiple_choice') {
    return draft.selectedOptionIndex !== null;
  }
  if (q.type === 'enumeration') {
    return draft.itemAnswers.some((item) => item.trim().length > 0);
  }
  return draft.textAnswer.trim().length > 0;
}

export function QuizRunnerPage() {
  const { quizId } = useParams<{ quizId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [quiz, setQuiz] = useState<QuizTakingRecord | null>(null);
  const [attempts, setAttempts] = useState<QuizAttemptSummary[]>([]);
  const [activeAttempt, setActiveAttempt] = useState<QuizAttemptRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('single');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, DraftAnswerState>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [unansweredConfirmOpen, setUnansweredConfirmOpen] = useState(false);
  const [loadingAttemptId, setLoadingAttemptId] = useState<string | null>(null);

  const loadAttemptById = useCallback(
    async (targetQuizId: string, attemptId: string) => {
      setLoadingAttemptId(attemptId);
      setSubmitError(null);
      try {
        const res = await apiRequest<{ attempt: QuizAttemptRecord }>(
          `/api/quizzes/${encodeURIComponent(targetQuizId)}/attempts/${encodeURIComponent(attemptId)}`
        );
        setActiveAttempt(res.attempt);
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : 'Unable to load saved quiz attempt.');
      } finally {
        setLoadingAttemptId(null);
      }
    },
    []
  );

  useEffect(() => {
    if (!quizId) return;
    let active = true;
    setLoading(true);
    setLoadError(null);
    setActiveAttempt(null);
    setCurrentIndex(0);

    apiRequest<QuizDetailResponse>(`/api/quizzes/${encodeURIComponent(quizId)}`)
      .then(async (res) => {
        if (!active) return;
        setQuiz(res.quiz);
        setAttempts(res.attempts);
        setDrafts(buildEmptyDrafts(res.quiz.questions));

        const requestedAttempt = searchParams.get('attempt');
        const viewParam = searchParams.get('view');
        const targetAttemptId =
          requestedAttempt ??
          (viewParam === 'latest' && res.attempts.length > 0 ? res.attempts[0].id : null);

        if (targetAttemptId) {
          await loadAttemptById(res.quiz.id, targetAttemptId);
        }
      })
      .catch((err) => {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load quiz.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [quizId, loadAttemptById]);

  const answeredCount = useMemo(() => {
    if (!quiz) return 0;
    return quiz.questions.filter((q) => isQuestionAnswered(q, drafts[q.id])).length;
  }, [quiz, drafts]);

  const unansweredCount = (quiz?.questions.length ?? 0) - answeredCount;

  const updateMultipleChoice = (questionId: string, optionIndex: number) => {
    setSubmitError(null);
    setDrafts((prev) => ({
      ...prev,
      [questionId]: {
        ...(prev[questionId] ?? { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] }),
        selectedOptionIndex: optionIndex,
      },
    }));
  };

  const updateTextAnswer = (questionId: string, value: string) => {
    setSubmitError(null);
    setDrafts((prev) => ({
      ...prev,
      [questionId]: {
        ...(prev[questionId] ?? { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] }),
        textAnswer: value,
      },
    }));
  };

  const updateEnumerationItem = (questionId: string, itemIdx: number, value: string) => {
    setSubmitError(null);
    setDrafts((prev) => {
      const current = prev[questionId] ?? {
        selectedOptionIndex: null,
        textAnswer: '',
        itemAnswers: [],
      };
      const nextItems = [...current.itemAnswers];
      nextItems[itemIdx] = value;
      return {
        ...prev,
        [questionId]: {
          ...current,
          itemAnswers: nextItems,
        },
      };
    });
  };

  const submitQuizAnswers = async () => {
    if (!quiz) return;
    setUnansweredConfirmOpen(false);
    setSubmitting(true);
    setSubmitError(null);

    try {
      const answers: QuizAnswerSubmission[] = quiz.questions.map((q) => {
        const draft = drafts[q.id];
        if (q.type === 'multiple_choice') {
          return {
            questionId: q.id,
            selectedOptionIndex: draft?.selectedOptionIndex ?? null,
          };
        }
        if (q.type === 'enumeration') {
          return {
            questionId: q.id,
            itemAnswers: draft?.itemAnswers ?? [],
          };
        }
        return {
          questionId: q.id,
          textAnswer: draft?.textAnswer ?? '',
        };
      });

      const res = await apiRequest<{ attempt: QuizAttemptRecord }>(
        `/api/quizzes/${encodeURIComponent(quiz.id)}/attempts`,
        {
          method: 'POST',
          body: JSON.stringify({ answers }),
        }
      );

      setActiveAttempt(res.attempt);
      setAttempts((prev) => [
        {
          id: res.attempt.id,
          quizId: res.attempt.quizId,
          score: res.attempt.score,
          earnedPoints: res.attempt.earnedPoints,
          maxPoints: res.attempt.maxPoints,
          submittedAt: res.attempt.submittedAt,
        },
        ...prev,
      ]);
      setSearchParams({ attempt: res.attempt.id }, { replace: true });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to submit your answers. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestSubmit = () => {
    if (!quiz) return;
    if (unansweredCount > 0) {
      setUnansweredConfirmOpen(true);
      return;
    }
    void submitQuizAnswers();
  };

  const handleStartRetry = () => {
    if (!quiz) return;
    setDrafts(buildEmptyDrafts(quiz.questions));
    setActiveAttempt(null);
    setCurrentIndex(0);
    setSubmitError(null);
    setSearchParams({}, { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (loadError || !quiz) {
    return (
      <Card className="p-8 text-center">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">Quiz not available</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {loadError ?? 'This quiz could not be found or belongs to another account.'}
        </p>
        <div className="mt-5 flex justify-center">
          <Link
            to="/quizzes"
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Quizzes</span>
          </Link>
        </div>
      </Card>
    );
  }

  const renderQuestionCard = (q: QuizQuestionForTaking, idx: number) => {
    const draft = drafts[q.id] ?? {
      selectedOptionIndex: null,
      textAnswer: '',
      itemAnswers: [],
    };
    const letterCodes = ['A', 'B', 'C', 'D', 'E'];

    return (
      <Card key={q.id} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-semibold tabular-nums text-[var(--accent-primary)]">
              Question {idx + 1} of {quiz.questions.length}
            </span>
            <span aria-hidden="true" className="text-[var(--text-secondary)]">
              ·
            </span>
            <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">
              {getTypeLabel(q.type)}
            </span>
          </div>

          <Link
            to={`/notes/${q.sourceNoteId}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>From: {q.sourceNoteTitle}</span>
          </Link>
        </div>

        <p className="text-base font-medium leading-relaxed text-[var(--text-primary)]">
          {q.prompt}
        </p>

        {q.type === 'multiple_choice' && q.options ? (
          <div role="radiogroup" aria-label={`Options for question ${idx + 1}`} className="space-y-2.5">
            {q.options.map((optionText, optIdx) => {
              const isSelected = draft.selectedOptionIndex === optIdx;
              return (
                <label
                  key={optIdx}
                  className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]/70 text-[var(--text-primary)] font-medium'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]/50'
                  }`}
                >
                  <input
                    type="radio"
                    name={`question-${q.id}`}
                    checked={isSelected}
                    onChange={() => updateMultipleChoice(q.id, optIdx)}
                    className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent-primary)] cursor-pointer"
                  />
                  <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] mt-0.5">
                    {letterCodes[optIdx] ?? optIdx + 1}.
                  </span>
                  <span className="flex-1 leading-relaxed">{optionText}</span>
                </label>
              );
            })}
          </div>
        ) : null}

        {q.type === 'fill_in_blank' || q.type === 'identification' ? (
          <div>
            <label
              htmlFor={`answer-input-${q.id}`}
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              {q.type === 'fill_in_blank'
                ? 'Enter the missing term or short phrase'
                : 'Enter the matching concept, term, or name'}
            </label>
            <input
              id={`answer-input-${q.id}`}
              type="text"
              maxLength={400}
              value={draft.textAnswer}
              onChange={(e) => updateTextAnswer(q.id, e.target.value)}
              placeholder="Type your answer…"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
          </div>
        ) : null}

        {q.type === 'enumeration' ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">
                {q.orderMatters ? 'Exact order required' : 'Any order accepted'}
              </span>
              {q.partialCreditRule ? ` · ${q.partialCreditRule}` : ''}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {Array.from({ length: q.expectedItemCount ?? 3 }).map((_, itemIdx) => (
                <div key={itemIdx}>
                  <label
                    htmlFor={`enum-${q.id}-${itemIdx}`}
                    className="block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Item {itemIdx + 1}
                  </label>
                  <input
                    id={`enum-${q.id}-${itemIdx}`}
                    type="text"
                    maxLength={300}
                    value={draft.itemAnswers[itemIdx] ?? ''}
                    onChange={(e) => updateEnumerationItem(q.id, itemIdx, e.target.value)}
                    placeholder={`Enter item ${itemIdx + 1}…`}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                  />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Card>
    );
  };

  const renderGradeCard = (r: QuizQuestionGrade, idx: number) => {
    const statusConfig =
      r.status === 'correct'
        ? {
            label: 'Correct',
            Icon: CheckCircle2,
            badgeClass:
              'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
          }
        : r.status === 'partial'
          ? {
              label: 'Partial credit',
              Icon: MinusCircle,
              badgeClass:
                'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
            }
          : {
              label: 'Incorrect',
              Icon: XCircle,
              badgeClass:
                'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300',
            };

    const letterCodes = ['A', 'B', 'C', 'D', 'E'];

    return (
      <Card key={r.questionId} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              Q{idx + 1}
            </span>
            <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">
              {getTypeLabel(r.type)}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-semibold ${statusConfig.badgeClass}`}
            >
              <statusConfig.Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{statusConfig.label}</span>
              <span className="font-mono tabular-nums">
                ({r.pointsEarned}/{r.pointsPossible})
              </span>
            </span>
          </div>

          <Link
            to={`/notes/${r.sourceNoteId}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Source: {r.sourceNoteTitle}</span>
          </Link>
        </div>

        <p className="text-base font-medium leading-relaxed text-[var(--text-primary)]">
          {r.prompt}
        </p>

        {r.type === 'multiple_choice' && r.options ? (
          <div className="space-y-2 text-sm">
            {r.options.map((optText, optIdx) => {
              const isCorrectOption = r.correctOptionIndex === optIdx;
              const isUserChoice = r.selectedOptionIndex === optIdx;
              return (
                <div
                  key={optIdx}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 ${
                    isCorrectOption
                      ? 'border-emerald-500/45 bg-emerald-500/10 text-[var(--text-primary)]'
                      : isUserChoice
                        ? 'border-red-500/40 bg-red-500/10 text-[var(--text-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                  }`}
                >
                  <span>
                    <span className="mr-2 font-mono text-xs font-semibold">
                      {letterCodes[optIdx] ?? optIdx + 1}.
                    </span>
                    {optText}
                  </span>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {isUserChoice ? <span>Your choice</span> : null}
                    {isCorrectOption ? (
                      <span className="text-emerald-700 dark:text-emerald-300">
                        Correct answer
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {r.type === 'fill_in_blank' || r.type === 'identification' ? (
          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
              <div className="font-medium text-[var(--text-secondary)]">Your answer</div>
              <div className="mt-1 text-sm font-medium text-[var(--text-primary)]">
                {r.userTextAnswer && r.userTextAnswer.trim() ? r.userTextAnswer : '— (No answer)'}
              </div>
            </div>
            <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3">
              <div className="font-medium text-emerald-800 dark:text-emerald-300">
                Accepted answer{(r.acceptedAnswers?.length ?? 0) > 1 ? 's' : ''}
              </div>
              <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">
                {r.acceptedAnswers?.join(' / ') ?? '—'}
              </div>
            </div>
          </div>
        ) : null}

        {r.type === 'enumeration' ? (
          <div className="space-y-3 text-xs">
            {r.partialCreditRule ? (
              <p className="text-[var(--text-secondary)]">
                Rule: {r.partialCreditRule}
              </p>
            ) : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                <div className="font-medium text-[var(--text-secondary)]">Your submitted items</div>
                <ul className="mt-1.5 space-y-1 text-sm text-[var(--text-primary)]">
                  {(r.userItemAnswers ?? []).some((x) => x.trim()) ? (
                    (r.userItemAnswers ?? []).map((item, i) => (
                      <li key={i} className="font-mono text-xs">
                        {i + 1}. {item.trim() || '—'}
                      </li>
                    ))
                  ) : (
                    <li className="text-[var(--text-secondary)]">No items submitted</li>
                  )}
                </ul>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/65 p-3">
                <div className="font-medium text-[var(--text-secondary)]">
                  Expected items ({r.orderMatters ? 'exact order' : 'any order'})
                </div>
                <ul className="mt-1.5 space-y-1 text-sm">
                  {(r.expectedItems ?? []).map((expected, i) => {
                    const matched = r.matchedItems?.[i] ?? false;
                    return (
                      <li key={i} className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[var(--text-primary)]">
                          {i + 1}. {expected}
                        </span>
                        <span
                          className={`font-semibold ${
                            matched
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-red-700 dark:text-red-300'
                          }`}
                        >
                          {matched ? 'Matched' : 'Missed'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </div>
        ) : null}

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">Explanation: </span>
          {r.explanation}
        </div>
      </Card>
    );
  };

  const singleQuestion = quiz.questions[currentIndex];

  const attemptCounts = useMemo(() => {
    if (!activeAttempt) return null;
    let correct = 0;
    let partial = 0;
    let incorrect = 0;
    for (const r of activeAttempt.payload.results) {
      if (r.status === 'correct') correct += 1;
      else if (r.status === 'partial') partial += 1;
      else incorrect += 1;
    }
    return { correct, partial, incorrect };
  }, [activeAttempt]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="space-y-4 border-b border-[var(--border-hairline)] pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/quizzes"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Quizzes</span>
          </Link>

          {!activeAttempt ? (
            <div
              role="group"
              aria-label="Quiz view mode"
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-1 text-xs"
            >
              <button
                type="button"
                aria-pressed={layoutMode === 'single'}
                onClick={() => setLayoutMode('single')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  layoutMode === 'single'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <SquareStack className="h-3.5 w-3.5" aria-hidden="true" />
                <span>One at a time</span>
              </button>
              <button
                type="button"
                aria-pressed={layoutMode === 'list'}
                onClick={() => setLayoutMode('list')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  layoutMode === 'list'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All questions</span>
              </button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
              {quiz.title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)]">
              <span>
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {quiz.questions.length}
                </span>{' '}
                questions
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {quiz.questionTypes.map((t) => getTypeLabel(t)).join(', ')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="flex flex-wrap items-center gap-1.5">
                Notes:{' '}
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
              </span>
            </div>
          </div>

          {attempts.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label htmlFor="past-attempts-select" className="text-xs font-medium text-[var(--text-secondary)]">
                Saved attempts:
              </label>
              <select
                id="past-attempts-select"
                value={activeAttempt?.id ?? ''}
                disabled={Boolean(loadingAttemptId)}
                onChange={(e) => {
                  const chosen = e.target.value;
                  if (!chosen) {
                    handleStartRetry();
                  } else {
                    setSearchParams({ attempt: chosen }, { replace: true });
                    void loadAttemptById(quiz.id, chosen);
                  }
                }}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="">New attempt (in progress)</option>
                {attempts.map((a, index) => (
                  <option key={a.id} value={a.id}>
                    Attempt #{attempts.length - index} — {a.score}% ({new Date(a.submittedAt).toLocaleString()})
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      </section>

      {submitError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-xs text-red-700 dark:text-red-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{submitError}</span>
        </div>
      ) : null}

      {/* Review Mode OR Taking Mode */}
      {activeAttempt ? (
        <div className="space-y-6">
          <Card className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <CardTitle>Attempt Results</CardTitle>
              <CardDescription>
                Submitted {new Date(activeAttempt.submittedAt).toLocaleString()}
              </CardDescription>
              {attemptCounts ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="font-mono tabular-nums">{attemptCounts.correct}</span> correct
                  </span>
                  {attemptCounts.partial > 0 ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
                      <MinusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="font-mono tabular-nums">{attemptCounts.partial}</span> partial credit
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-300">
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="font-mono tabular-nums">{attemptCounts.incorrect}</span> incorrect
                  </span>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-5 py-3 text-center">
                <div className="font-mono text-2xl font-bold tabular-nums text-[var(--accent-primary)]">
                  {activeAttempt.score}%
                </div>
                <div className="mt-0.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {activeAttempt.earnedPoints} / {activeAttempt.maxPoints} pts
                </div>
              </div>

              <Button variant="primary" onClick={handleStartRetry}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Retry quiz</span>
              </Button>
            </div>
          </Card>

          <div className="space-y-4">
            {activeAttempt.payload.results.map((result, idx) => renderGradeCard(result, idx))}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Question Navigator & Live Progress */}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                Progress:{' '}
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {answeredCount} / {quiz.questions.length}
                </span>{' '}
                answered
              </span>

              <Button
                variant="primary"
                size="sm"
                loading={submitting}
                onClick={handleRequestSubmit}
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Submit quiz</span>
              </Button>
            </div>

            <div className="flex flex-wrap gap-1.5" role="navigation" aria-label="Question navigator">
              {quiz.questions.map((q, idx) => {
                const answered = isQuestionAnswered(q, drafts[q.id]);
                const isCurrent = layoutMode === 'single' && idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    aria-label={`Question ${idx + 1} (${answered ? 'answered' : 'unanswered'})`}
                    onClick={() => {
                      if (layoutMode === 'single') {
                        setCurrentIndex(idx);
                      } else {
                        document
                          .getElementById(`quiz-question-${idx}`)
                          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }
                    }}
                    className={`h-8 min-w-8 rounded-md border px-2 font-mono text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                      isCurrent
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                        : answered
                          ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] text-[var(--accent-soft-text)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </Card>

          {layoutMode === 'single' && singleQuestion ? (
            <div className="space-y-4">
              {renderQuestionCard(singleQuestion, currentIndex)}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <Button
                  variant="secondary"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Previous</span>
                </Button>

                <div className="flex items-center gap-2.5">
                  {currentIndex < quiz.questions.length - 1 ? (
                    <Button
                      variant="primary"
                      onClick={() =>
                        setCurrentIndex((i) => Math.min(quiz.questions.length - 1, i + 1))
                      }
                    >
                      <span>Next</span>
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      loading={submitting}
                      onClick={handleRequestSubmit}
                    >
                      <Send className="h-4 w-4" aria-hidden="true" />
                      <span>Submit quiz</span>
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {quiz.questions.map((q, idx) => (
                <div key={q.id} id={`quiz-question-${idx}`}>
                  {renderQuestionCard(q, idx)}
                </div>
              ))}

              <div className="flex justify-end pt-2">
                <Button
                  variant="primary"
                  size="lg"
                  loading={submitting}
                  onClick={handleRequestSubmit}
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  <span>Submit quiz for grading</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Unanswered Confirmation Dialog */}
      <Dialog
        open={unansweredConfirmOpen}
        onClose={() => {
          if (!submitting) setUnansweredConfirmOpen(false);
        }}
        title="Submit with unanswered questions?"
        description="You can return to fill in the remaining items or submit now for grading."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            You still have{' '}
            <span className="font-mono font-semibold tabular-nums">{unansweredCount}</span>{' '}
            unanswered question{unansweredCount === 1 ? '' : 's'}. Unanswered questions will be
            marked incorrect.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={submitting}
              onClick={() => setUnansweredConfirmOpen(false)}
            >
              Keep answering
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              onClick={() => void submitQuizAnswers()}
            >
              Submit anyway
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
