import type { QuizQuestionForTaking } from '../shared/schemas';

export interface QuizDraftAnswerState {
  selectedOptionIndex: number | null;
  textAnswer: string;
  itemAnswers: string[];
}

export interface QuizProgressStats {
  answeredCount: number;
  totalCount: number;
  remainingCount: number;
  percent: number;
}

export interface QuizMomentumStats {
  streak: number;
  maxStreak: number;
  xpEarned: number;
  momentumLabel: string;
}

export interface QuizScoreTier {
  rank: 'S' | 'A' | 'B' | 'C' | 'D';
  title: string;
  subtitle: string;
  tone: 'emerald' | 'accent' | 'amber' | 'neutral';
}

export function isQuizQuestionAnswered(
  question: QuizQuestionForTaking,
  draft: QuizDraftAnswerState | undefined
): boolean {
  if (!draft) return false;
  if (question.type === 'multiple_choice') {
    return draft.selectedOptionIndex !== null;
  }
  if (question.type === 'enumeration') {
    return draft.itemAnswers.some((item) => item.trim().length > 0);
  }
  return draft.textAnswer.trim().length > 0;
}

export function computeQuizProgress(
  questions: readonly QuizQuestionForTaking[],
  drafts: Readonly<Record<string, QuizDraftAnswerState>>
): QuizProgressStats {
  const totalCount = questions.length;
  if (totalCount === 0) {
    return { answeredCount: 0, totalCount: 0, remainingCount: 0, percent: 0 };
  }

  let answeredCount = 0;
  for (const q of questions) {
    if (isQuizQuestionAnswered(q, drafts[q.id])) {
      answeredCount += 1;
    }
  }

  const remainingCount = Math.max(0, totalCount - answeredCount);
  const percent = Math.round((answeredCount / totalCount) * 100);

  return {
    answeredCount,
    totalCount,
    remainingCount,
    percent,
  };
}

export function computeQuizMomentum(
  questions: readonly QuizQuestionForTaking[],
  drafts: Readonly<Record<string, QuizDraftAnswerState>>,
  currentIndex: number
): QuizMomentumStats {
  if (questions.length === 0) {
    return {
      streak: 0,
      maxStreak: 0,
      xpEarned: 0,
      momentumLabel: 'Warming up',
    };
  }

  let maxStreak = 0;
  let running = 0;
  let answeredTotal = 0;

  for (const q of questions) {
    if (isQuizQuestionAnswered(q, drafts[q.id])) {
      answeredTotal += 1;
      running += 1;
      if (running > maxStreak) maxStreak = running;
    } else {
      running = 0;
    }
  }

  // Current unbroken streak counting backward from currentIndex (or latest answered if on next unanswered)
  let streak = 0;
  const clampedIdx = Math.max(0, Math.min(questions.length - 1, currentIndex));
  let startIdx = clampedIdx;
  if (
    questions.length > 0 &&
    !isQuizQuestionAnswered(questions[clampedIdx], drafts[questions[clampedIdx].id]) &&
    clampedIdx > 0
  ) {
    startIdx = clampedIdx - 1;
  }
  for (let i = startIdx; i >= 0; i -= 1) {
    if (isQuizQuestionAnswered(questions[i], drafts[questions[i].id])) {
      streak += 1;
    } else {
      break;
    }
  }

  const xpEarned = answeredTotal * 25 + (maxStreak >= 3 ? (maxStreak - 2) * 15 : 0);

  let momentumLabel = 'Warming up';
  if (answeredTotal === questions.length && questions.length > 0) {
    momentumLabel = 'Full surge — ready to submit';
  } else if (streak >= 5) {
    momentumLabel = 'Unstoppable flow';
  } else if (streak >= 3) {
    momentumLabel = 'Combo active';
  } else if (answeredTotal > 0) {
    momentumLabel = 'In the zone';
  }

  return {
    streak,
    maxStreak,
    xpEarned,
    momentumLabel,
  };
}

export function computeQuizScoreTier(scorePercent: number): QuizScoreTier {
  if (scorePercent >= 95) {
    return {
      rank: 'S',
      title: 'Grandmaster Recall',
      subtitle: 'Near-perfect command of your study material.',
      tone: 'emerald',
    };
  }
  if (scorePercent >= 85) {
    return {
      rank: 'A',
      title: 'Sharp Mastery',
      subtitle: 'Strong accuracy across the key concepts.',
      tone: 'emerald',
    };
  }
  if (scorePercent >= 70) {
    return {
      rank: 'B',
      title: 'Solid Run',
      subtitle: 'Good grasp — review missed explanations to lock it in.',
      tone: 'accent',
    };
  }
  if (scorePercent >= 50) {
    return {
      rank: 'C',
      title: 'Building Momentum',
      subtitle: 'Halfway there — check the notes and go for a higher combo.',
      tone: 'amber',
    };
  }
  return {
    rank: 'D',
    title: 'Practice Round',
    subtitle: 'Use the grounded explanations below to level up for the rematch.',
    tone: 'neutral',
  };
}

export function formatQuizTimer(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export type QuizKeyboardAction =
  | { type: 'select_option'; optionIndex: number }
  | { type: 'prev_question' }
  | { type: 'next_question' }
  | { type: 'toggle_mute' };

export function mapQuizKeyShortcut(input: {
  key: string;
  isInputFocused: boolean;
  hasModifier: boolean;
  currentQuestionType: QuizQuestionForTaking['type'] | null;
  optionCount: number;
  layoutMode: 'single' | 'list';
}): QuizKeyboardAction | null {
  if (input.isInputFocused || input.hasModifier) {
    return null;
  }

  const lower = input.key.toLowerCase();
  if (lower === 'm') {
    return { type: 'toggle_mute' };
  }

  if (input.layoutMode === 'single') {
    if (input.key === 'ArrowLeft') {
      return { type: 'prev_question' };
    }
    if (input.key === 'ArrowRight') {
      return { type: 'next_question' };
    }

    if (input.currentQuestionType === 'multiple_choice' && input.optionCount > 0) {
      const digitMap: Record<string, number> = { '1': 0, '2': 1, '3': 2, '4': 3, '5': 4 };
      const letterMap: Record<string, number> = { a: 0, b: 1, c: 2, d: 3, e: 4 };
      const mapped = digitMap[lower] ?? letterMap[lower];
      if (mapped !== undefined && mapped < input.optionCount) {
        return { type: 'select_option', optionIndex: mapped };
      }
    }
  }

  return null;
}
