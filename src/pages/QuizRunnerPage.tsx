import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  List,
  MinusCircle,
  RotateCcw,
  Send,
  Sparkles,
  SquareStack,
  Trophy,
  XCircle,
  Zap,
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
import { LiquidProgressBar } from '../components/LiquidProgressBar';
import { QuizAudioControls } from '../components/QuizAudioControls';
import { Button } from '../components/ui/Button';
import { Card, CardDescription, CardTitle } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { CardSkeleton } from '../components/ui/Skeleton';
import { QuizAudioEngine } from '../utils/quizAudio';
import {
  computeQuizMomentum,
  computeQuizProgress,
  computeQuizScoreTier,
  formatQuizTimer,
  isQuizQuestionAnswered,
  mapQuizKeyShortcut,
  type QuizDraftAnswerState,
} from '../utils/quizGame';

interface QuizDetailResponse {
  quiz: QuizTakingRecord;
  attempts: QuizAttemptSummary[];
}

type ViewLayoutMode = 'single' | 'list';

function getTypeLabel(type: QuizQuestionType): string {
  return QUIZ_QUESTION_TYPES.find((item) => item.id === type)?.label ?? type;
}

function buildEmptyDrafts(
  questions: QuizQuestionForTaking[]
): Record<string, QuizDraftAnswerState> {
  const map: Record<string, QuizDraftAnswerState> = {};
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

function readStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage access errors
  }
  return fallback;
}

function readStoredVolume(): number {
  try {
    const raw = localStorage.getItem('folionote_quiz_audio_volume');
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return 55;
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
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuizDraftAnswerState>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [unansweredConfirmOpen, setUnansweredConfirmOpen] = useState(false);
  const [loadingAttemptId, setLoadingAttemptId] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastCompletedSeconds, setLastCompletedSeconds] = useState<number | null>(null);

  // Audio controls state (music + SFX + volume)
  const [musicEnabled, setMusicEnabled] = useState<boolean>(() =>
    readStoredBoolean('folionote_quiz_music_enabled', true)
  );
  const [sfxEnabled, setSfxEnabled] = useState<boolean>(() =>
    readStoredBoolean('folionote_quiz_sfx_enabled', true)
  );
  const [audioVolume, setAudioVolume] = useState<number>(() => readStoredVolume());
  const lastNonZeroVolumeRef = useRef<number>(55);
  const audioEngineRef = useRef<QuizAudioEngine | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);

  const getAudioEngine = useCallback((): QuizAudioEngine => {
    if (!audioEngineRef.current) {
      audioEngineRef.current = new QuizAudioEngine();
    }
    return audioEngineRef.current;
  }, []);

  // Sync audio preferences & clean up engine on unmount
  useEffect(() => {
    const engine = getAudioEngine();
    engine.setVolume(audioVolume);
    engine.setMusicEnabled(musicEnabled);
    engine.setSfxEnabled(sfxEnabled);
    if (audioVolume > 0) {
      lastNonZeroVolumeRef.current = audioVolume;
    }
  }, [audioVolume, musicEnabled, sfxEnabled, getAudioEngine]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
        autoAdvanceTimerRef.current = null;
      }
      if (audioEngineRef.current) {
        audioEngineRef.current.dispose();
        audioEngineRef.current = null;
      }
    };
  }, []);

  // Active quiz run timer (pauses while viewing results or loading)
  useEffect(() => {
    if (loading || !quiz || activeAttempt) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loading, quiz, activeAttempt]);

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
    setElapsedSeconds(0);
    setLastCompletedSeconds(null);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quizId, loadAttemptById]);

  // All derived values computed unconditionally BEFORE any early returns (Rules of Hooks!)
  const questions = quiz?.questions ?? [];

  const progress = useMemo(
    () => computeQuizProgress(questions, drafts),
    [questions, drafts]
  );

  const momentum = useMemo(
    () => computeQuizMomentum(questions, drafts, currentIndex),
    [questions, drafts, currentIndex]
  );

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

  const scoreTier = useMemo(
    () => (activeAttempt ? computeQuizScoreTier(activeAttempt.score) : null),
    [activeAttempt]
  );

  const unlockQuizAudio = useCallback(() => {
    const engine = getAudioEngine();
    engine.unlockAndMaybeStartMusic();
  }, [getAudioEngine]);

  const handleToggleMusic = useCallback(() => {
    setMusicEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('folionote_quiz_music_enabled', String(next));
      } catch {
        // Ignore storage errors
      }
      const engine = getAudioEngine();
      engine.setMusicEnabled(next);
      if (next && audioVolume === 0) {
        const restored = lastNonZeroVolumeRef.current || 55;
        setAudioVolume(restored);
        engine.setVolume(restored);
        try {
          localStorage.setItem('folionote_quiz_audio_volume', String(restored));
        } catch {
          // Ignore storage errors
        }
      }
      if (next) {
        engine.unlockAndMaybeStartMusic();
      }
      return next;
    });
  }, [audioVolume, getAudioEngine]);

  const handleToggleSfx = useCallback(() => {
    setSfxEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('folionote_quiz_sfx_enabled', String(next));
      } catch {
        // Ignore storage errors
      }
      const engine = getAudioEngine();
      engine.setSfxEnabled(next);
      if (next) {
        engine.unlockAndMaybeStartMusic();
        engine.playSelect(0);
      }
      return next;
    });
  }, [getAudioEngine]);

  const handleVolumeChange = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
      setAudioVolume(clamped);
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
      }
      try {
        localStorage.setItem('folionote_quiz_audio_volume', String(clamped));
      } catch {
        // Ignore storage errors
      }
      const engine = getAudioEngine();
      engine.setVolume(clamped);
      if (clamped > 0) {
        engine.unlockAndMaybeStartMusic();
      }
    },
    [getAudioEngine]
  );

  const handleToggleMute = useCallback(() => {
    if (audioVolume > 0) {
      lastNonZeroVolumeRef.current = audioVolume;
      handleVolumeChange(0);
    } else {
      handleVolumeChange(lastNonZeroVolumeRef.current || 55);
    }
  }, [audioVolume, handleVolumeChange]);

  const updateMultipleChoice = useCallback(
    (questionId: string, optionIndex: number) => {
      setSubmitError(null);
      unlockQuizAudio();
      const engine = getAudioEngine();
      engine.playSelect(momentum.streak);

      setDrafts((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] }),
          selectedOptionIndex: optionIndex,
        },
      }));

      if (autoAdvance && layoutMode === 'single' && quiz && currentIndex < quiz.questions.length - 1) {
        if (autoAdvanceTimerRef.current !== null) {
          window.clearTimeout(autoAdvanceTimerRef.current);
        }
        autoAdvanceTimerRef.current = window.setTimeout(() => {
          setCurrentIndex((i) => Math.min((quiz?.questions.length ?? 1) - 1, i + 1));
          autoAdvanceTimerRef.current = null;
        }, 280);
      }
    },
    [unlockQuizAudio, getAudioEngine, momentum.streak, autoAdvance, layoutMode, quiz, currentIndex]
  );

  const updateTextAnswer = useCallback(
    (questionId: string, value: string) => {
      setSubmitError(null);
      unlockQuizAudio();
      setDrafts((prev) => ({
        ...prev,
        [questionId]: {
          ...(prev[questionId] ?? { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] }),
          textAnswer: value,
        },
      }));
    },
    [unlockQuizAudio]
  );

  const updateEnumerationItem = useCallback(
    (questionId: string, itemIdx: number, value: string) => {
      setSubmitError(null);
      unlockQuizAudio();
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
    },
    [unlockQuizAudio]
  );

  const goToStage = useCallback(
    (nextIndex: number) => {
      if (!quiz) return;
      const clamped = Math.max(0, Math.min(quiz.questions.length - 1, nextIndex));
      if (clamped === currentIndex) return;
      unlockQuizAudio();
      getAudioEngine().playStep(clamped > currentIndex ? 'next' : 'prev');
      setCurrentIndex(clamped);
    },
    [quiz, currentIndex, unlockQuizAudio, getAudioEngine]
  );

  // Keyboard shortcuts during active play
  useEffect(() => {
    if (loading || !quiz || activeAttempt || unansweredConfirmOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const isInputFocused =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);

      const currentQ = quiz.questions[currentIndex] ?? null;
      const action = mapQuizKeyShortcut({
        key: e.key,
        isInputFocused,
        hasModifier: e.metaKey || e.ctrlKey || e.altKey,
        currentQuestionType: currentQ?.type ?? null,
        optionCount: currentQ?.options?.length ?? 0,
        layoutMode,
      });

      if (!action) return;
      e.preventDefault();

      if (action.type === 'toggle_mute') {
        handleToggleMute();
      } else if (action.type === 'prev_question') {
        goToStage(currentIndex - 1);
      } else if (action.type === 'next_question') {
        goToStage(currentIndex + 1);
      } else if (action.type === 'select_option' && currentQ) {
        updateMultipleChoice(currentQ.id, action.optionIndex);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    loading,
    quiz,
    activeAttempt,
    unansweredConfirmOpen,
    currentIndex,
    layoutMode,
    handleToggleMute,
    goToStage,
    updateMultipleChoice,
  ]);

  const submitQuizAnswers = async () => {
    if (!quiz) return;
    setUnansweredConfirmOpen(false);
    setSubmitting(true);
    setSubmitError(null);
    unlockQuizAudio();
    const engine = getAudioEngine();
    engine.playSubmitLaunch();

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

      setLastCompletedSeconds(elapsedSeconds);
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
      engine.playResultFanfare(res.attempt.score);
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
    if (progress.remainingCount > 0) {
      setUnansweredConfirmOpen(true);
      return;
    }
    void submitQuizAnswers();
  };

  const handleStartRetry = () => {
    if (!quiz) return;
    unlockQuizAudio();
    getAudioEngine().playStep('next');
    setDrafts(buildEmptyDrafts(quiz.questions));
    setActiveAttempt(null);
    setCurrentIndex(0);
    setElapsedSeconds(0);
    setLastCompletedSeconds(null);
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
    const answered = isQuizQuestionAnswered(q, draft);
    const letterCodes = ['A', 'B', 'C', 'D', 'E'];

    return (
      <Card
        key={q.id}
        className="relative overflow-hidden border-[var(--border-hairline)] p-5 shadow-sm sm:p-6"
      >
        <div className="space-y-5">
          {/* Stage metadata row (zero pills — clean typographic hierarchy) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-bold uppercase tracking-wider tabular-nums text-[var(--accent-primary)]">
                Stage {String(idx + 1).padStart(2, '0')} / {String(quiz.questions.length).padStart(2, '0')}
              </span>
              <span aria-hidden="true" className="text-[var(--text-secondary)]">
                ·
              </span>
              <span className="font-medium text-[var(--text-secondary)]">
                {getTypeLabel(q.type)}
              </span>
              {answered ? (
                <>
                  <span aria-hidden="true" className="text-[var(--text-secondary)]">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Locked in</span>
                  </span>
                </>
              ) : null}
            </div>

            <Link
              to={`/notes/${q.sourceNoteId}`}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>From: {q.sourceNoteTitle}</span>
            </Link>
          </div>

          <h2 className="text-lg font-semibold leading-relaxed tracking-tight text-[var(--text-primary)] sm:text-xl">
            {q.prompt}
          </h2>

          {q.type === 'multiple_choice' && q.options ? (
            <div
              role="radiogroup"
              aria-label={`Options for question ${idx + 1}`}
              className="grid grid-cols-1 gap-3"
            >
              {q.options.map((optionText, optIdx) => {
                const isSelected = draft.selectedOptionIndex === optIdx;
                const keyLabel = letterCodes[optIdx] ?? String(optIdx + 1);
                return (
                  <button
                    key={optIdx}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => updateMultipleChoice(q.id, optIdx)}
                    className={`group flex min-h-[3.25rem] w-full items-center gap-3.5 rounded-xl border px-4 py-3 text-left text-sm transition-all duration-150 ease-out cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] active:scale-[0.99] ${
                      isSelected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:-translate-y-0.5 hover:border-[var(--accent-primary)]/55 hover:bg-[var(--bg-subtle)]/70'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold transition-colors ${
                        isSelected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] group-hover:border-[var(--accent-primary)]/50 group-hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {keyLabel}
                    </span>

                    <span className="flex-1 leading-relaxed">{optionText}</span>

                    {isSelected ? (
                      <span
                        aria-hidden="true"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-primary)] text-white"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {q.type === 'fill_in_blank' || q.type === 'identification' ? (
            <div className="space-y-2">
              <label
                htmlFor={`answer-input-${q.id}`}
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                {q.type === 'fill_in_blank'
                  ? 'Type the missing term or short phrase'
                  : 'Identify the matching concept, term, or name'}
              </label>
              <input
                id={`answer-input-${q.id}`}
                type="text"
                maxLength={400}
                value={draft.textAnswer}
                onChange={(e) => updateTextAnswer(q.id, e.target.value)}
                placeholder="Type your answer to lock it in…"
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3 text-base font-medium text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/55 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              />
            </div>
          ) : null}

          {q.type === 'enumeration' ? (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                <span>
                  <span className="font-semibold text-[var(--text-primary)]">
                    {q.orderMatters ? 'Exact order required' : 'Any order accepted'}
                  </span>
                  {q.partialCreditRule ? ` · ${q.partialCreditRule}` : ''}
                </span>
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {draft.itemAnswers.filter((x) => x.trim().length > 0).length}/
                  {q.expectedItemCount ?? 3} filled
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {Array.from({ length: q.expectedItemCount ?? 3 }).map((_, itemIdx) => (
                  <div key={itemIdx}>
                    <label
                      htmlFor={`enum-${q.id}-${itemIdx}`}
                      className="block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Slot {itemIdx + 1}
                    </label>
                    <input
                      id={`enum-${q.id}-${itemIdx}`}
                      type="text"
                      maxLength={300}
                      value={draft.itemAnswers[itemIdx] ?? ''}
                      onChange={(e) => updateEnumerationItem(q.id, itemIdx, e.target.value)}
                      placeholder={`Enter item ${itemIdx + 1}…`}
                      className="mt-1 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/55 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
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
            <span className="font-mono font-bold tabular-nums text-[var(--text-primary)]">
              Stage {String(idx + 1).padStart(2, '0')}
            </span>
            <span aria-hidden="true" className="text-[var(--text-secondary)]">
              ·
            </span>
            <span className="font-medium text-[var(--text-secondary)]">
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
              <p className="text-[var(--text-secondary)]">Rule: {r.partialCreditRule}</p>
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

  return (
    <div className="space-y-6">
      {/* Top Arena Controls */}
      <section className="space-y-4 border-b border-[var(--border-hairline)] pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/quizzes"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)] whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Quizzes</span>
          </Link>

          <div className="flex flex-wrap items-center gap-2.5">
            <QuizAudioControls
              musicEnabled={musicEnabled}
              sfxEnabled={sfxEnabled}
              volume={audioVolume}
              onToggleMusic={handleToggleMusic}
              onToggleSfx={handleToggleSfx}
              onVolumeChange={handleVolumeChange}
              onToggleMute={handleToggleMute}
            />

            {!activeAttempt ? (
              <div
                role="group"
                aria-label="Quiz view mode"
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1 text-xs"
              >
                <button
                  type="button"
                  aria-pressed={layoutMode === 'single'}
                  onClick={() => setLayoutMode('single')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                    layoutMode === 'single'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SquareStack className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Arcade focus</span>
                </button>
                <button
                  type="button"
                  aria-pressed={layoutMode === 'list'}
                  onClick={() => setLayoutMode('list')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium cursor-pointer whitespace-nowrap shrink-0 ${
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
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-primary)] sm:text-3xl">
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
              <span>{quiz.questionTypes.map((t) => getTypeLabel(t)).join(', ')}</span>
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
              <label
                htmlFor="past-attempts-select"
                className="text-xs font-medium text-[var(--text-secondary)]"
              >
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
                    Attempt #{attempts.length - index} — {a.score}% (
                    {new Date(a.submittedAt).toLocaleString()})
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
      {activeAttempt && scoreTier ? (
        <div className="space-y-6">
          <Card className="space-y-5 p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-4">
                <div
                  aria-label={`Rank ${scoreTier.rank}`}
                  className={`flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-xl border-2 font-mono ${
                    scoreTier.tone === 'emerald'
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : scoreTier.tone === 'accent'
                        ? 'border-[var(--accent-primary)]/60 bg-[var(--accent-soft)] text-[var(--accent-soft-text)]'
                        : scoreTier.tone === 'amber'
                          ? 'border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  }`}
                >
                  <span className="text-[10px] font-semibold uppercase tracking-widest opacity-80">
                    Rank
                  </span>
                  <span className="text-2xl font-extrabold leading-none">{scoreTier.rank}</span>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Trophy
                      className="h-4 w-4 text-[var(--accent-primary)]"
                      aria-hidden="true"
                    />
                    <CardTitle>{scoreTier.title}</CardTitle>
                  </div>
                  <CardDescription>{scoreTier.subtitle}</CardDescription>
                  {attemptCounts ? (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="font-mono tabular-nums">{attemptCounts.correct}</span>{' '}
                        correct
                      </span>
                      {attemptCounts.partial > 0 ? (
                        <span className="inline-flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
                          <MinusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span className="font-mono tabular-nums">{attemptCounts.partial}</span>{' '}
                          partial credit
                        </span>
                      ) : null}
                      <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-300">
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="font-mono tabular-nums">{attemptCounts.incorrect}</span>{' '}
                        incorrect
                      </span>
                      {lastCompletedSeconds !== null ? (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--text-secondary)]">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{formatQuizTimer(lastCompletedSeconds)}</span>
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 shrink-0">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-5 py-3 text-center">
                  <div className="font-mono text-3xl font-extrabold tabular-nums text-[var(--accent-primary)]">
                    {activeAttempt.score}%
                  </div>
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {activeAttempt.earnedPoints} / {activeAttempt.maxPoints} pts
                  </div>
                </div>

                <Button variant="primary" onClick={handleStartRetry}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Play again</span>
                </Button>
              </div>
            </div>

            <LiquidProgressBar
              answeredCount={activeAttempt.earnedPoints}
              totalCount={activeAttempt.maxPoints}
              percent={Math.round(activeAttempt.score)}
              headerTitle="Score Accuracy"
              countSuffix="pts"
              statusText={`Final accuracy: ${activeAttempt.score}% (${activeAttempt.earnedPoints} / ${activeAttempt.maxPoints} pts)`}
              label="Final quiz score meter"
            />
          </Card>

          <div className="space-y-4">
            {activeAttempt.payload.results.map((result, idx) => renderGradeCard(result, idx))}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Game HUD + Liquid Water Progress Bar */}
          <Card className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Live Game Telemetry Readout (no static pills — structured HUD blocks) */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <Flame
                    className={`h-4 w-4 ${
                      momentum.streak >= 2
                        ? 'text-[var(--accent-primary)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="font-mono font-bold tabular-nums text-[var(--text-primary)]">
                    {momentum.streak}×
                  </span>
                  <span className="text-[var(--text-secondary)]">{momentum.momentumLabel}</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Zap className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                  <span className="font-mono font-bold tabular-nums text-[var(--text-primary)]">
                    +{momentum.xpEarned} XP
                  </span>
                </div>

                <div className="flex items-center gap-1.5 font-mono tabular-nums text-[var(--text-secondary)]">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{formatQuizTimer(elapsedSeconds)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {layoutMode === 'single' ? (
                  <button
                    type="button"
                    aria-pressed={autoAdvance}
                    onClick={() => setAutoAdvance((v) => !v)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      autoAdvance
                        ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Auto-next {autoAdvance ? 'On' : 'Off'}</span>
                  </button>
                ) : null}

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
            </div>

            {/* Flowing Liquid Water Progress Bar */}
            <LiquidProgressBar
              answeredCount={progress.answeredCount}
              totalCount={progress.totalCount}
              percent={progress.percent}
              streak={momentum.streak}
            />

            {/* Stage Map Navigator */}
            <div
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
              role="navigation"
              aria-label="Question navigator"
            >
              {quiz.questions.map((q, idx) => {
                const answered = isQuizQuestionAnswered(q, drafts[q.id]);
                const isCurrent = layoutMode === 'single' && idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    aria-label={`Stage ${idx + 1} (${answered ? 'answered' : 'unanswered'})`}
                    onClick={() => {
                      if (layoutMode === 'single') {
                        goToStage(idx);
                      } else {
                        document
                          .getElementById(`quiz-question-${idx}`)
                          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }
                    }}
                    className={`h-9 min-w-9 rounded-lg border px-2 font-mono text-xs font-bold tabular-nums cursor-pointer transition-all duration-150 ${
                      isCurrent
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white shadow-xs scale-105'
                        : answered
                          ? 'border-sky-500/45 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/40 hover:text-[var(--text-primary)]'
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
                  onClick={() => goToStage(currentIndex - 1)}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Previous</span>
                </Button>

                <p className="hidden md:block text-xs text-[var(--text-secondary)]">
                  Keys: 1–4 or A–D answer · ←/→ switch stage · M mute
                </p>

                <div className="flex items-center gap-2.5 shrink-0">
                  {currentIndex < quiz.questions.length - 1 ? (
                    <Button variant="primary" onClick={() => goToStage(currentIndex + 1)}>
                      <span>Next stage</span>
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
        title="Submit with unanswered stages?"
        description="You can return to fill in the remaining items or submit now for grading."
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-primary)]">
            You still have{' '}
            <span className="font-mono font-semibold tabular-nums">{progress.remainingCount}</span>{' '}
            unanswered question{progress.remainingCount === 1 ? '' : 's'}. Unanswered questions will
            be marked incorrect.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="ghost"
              disabled={submitting}
              onClick={() => setUnansweredConfirmOpen(false)}
            >
              Keep playing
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
