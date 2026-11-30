import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuizQuestionForTaking } from '../shared/schemas';
import {
  computeQuizMomentum,
  computeQuizProgress,
  computeQuizScoreTier,
  formatQuizTimer,
  isQuizQuestionAnswered,
  mapQuizKeyShortcut,
  type QuizDraftAnswerState,
} from './quizGame';

const SAMPLE_TAKING_QUESTIONS: QuizQuestionForTaking[] = [
  {
    id: 'q_1',
    type: 'multiple_choice',
    prompt: 'Q1?',
    sourceNoteId: '11111111-1111-4111-8111-111111111111',
    sourceNoteTitle: 'Bio',
    options: ['A', 'B', 'C', 'D'],
  },
  {
    id: 'q_2',
    type: 'identification',
    prompt: 'Q2?',
    sourceNoteId: '11111111-1111-4111-8111-111111111111',
    sourceNoteTitle: 'Bio',
  },
  {
    id: 'q_3',
    type: 'enumeration',
    prompt: 'Q3?',
    sourceNoteId: '11111111-1111-4111-8111-111111111111',
    sourceNoteTitle: 'Bio',
    expectedItemCount: 3,
    orderMatters: false,
  },
  {
    id: 'q_4',
    type: 'fill_in_blank',
    prompt: 'Q4 _____?',
    sourceNoteId: '11111111-1111-4111-8111-111111111111',
    sourceNoteTitle: 'Bio',
  },
];

test('isQuizQuestionAnswered detects answered state across all question types', () => {
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[0], {
      selectedOptionIndex: null,
      textAnswer: '',
      itemAnswers: [],
    }),
    false
  );
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[0], {
      selectedOptionIndex: 2,
      textAnswer: '',
      itemAnswers: [],
    }),
    true
  );
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[1], {
      selectedOptionIndex: null,
      textAnswer: '   ',
      itemAnswers: [],
    }),
    false
  );
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[1], {
      selectedOptionIndex: null,
      textAnswer: 'ATP',
      itemAnswers: [],
    }),
    true
  );
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[2], {
      selectedOptionIndex: null,
      textAnswer: '',
      itemAnswers: ['', '  '],
    }),
    false
  );
  assert.equal(
    isQuizQuestionAnswered(SAMPLE_TAKING_QUESTIONS[2], {
      selectedOptionIndex: null,
      textAnswer: '',
      itemAnswers: ['', 'Glucose'],
    }),
    true
  );
});

test('computeQuizProgress calculates counts and percentage accurately', () => {
  const drafts: Record<string, QuizDraftAnswerState> = {
    q_1: { selectedOptionIndex: 1, textAnswer: '', itemAnswers: [] },
    q_2: { selectedOptionIndex: null, textAnswer: 'Mitochondria', itemAnswers: [] },
    q_3: { selectedOptionIndex: null, textAnswer: '', itemAnswers: ['', '', ''] },
    q_4: { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] },
  };

  const progress = computeQuizProgress(SAMPLE_TAKING_QUESTIONS, drafts);
  assert.deepEqual(progress, {
    answeredCount: 2,
    totalCount: 4,
    remainingCount: 2,
    percent: 50,
  });

  assert.deepEqual(computeQuizProgress([], {}), {
    answeredCount: 0,
    totalCount: 0,
    remainingCount: 0,
    percent: 0,
  });
});

test('computeQuizMomentum computes active streak, maxStreak, and XP bonus', () => {
  const drafts: Record<string, QuizDraftAnswerState> = {
    q_1: { selectedOptionIndex: 0, textAnswer: '', itemAnswers: [] },
    q_2: { selectedOptionIndex: null, textAnswer: 'ATP', itemAnswers: [] },
    q_3: { selectedOptionIndex: null, textAnswer: '', itemAnswers: ['One', 'Two', ''] },
    q_4: { selectedOptionIndex: null, textAnswer: '', itemAnswers: [] },
  };

  // Standing on q_4 (unanswered), looks back at q_3..q_1 -> 3-streak!
  const m = computeQuizMomentum(SAMPLE_TAKING_QUESTIONS, drafts, 3);
  assert.equal(m.streak, 3);
  assert.equal(m.maxStreak, 3);
  assert.equal(m.xpEarned, 3 * 25 + 15);
  assert.equal(m.momentumLabel, 'Combo active');

  assert.deepEqual(computeQuizMomentum([], {}, 0), {
    streak: 0,
    maxStreak: 0,
    xpEarned: 0,
    momentumLabel: 'Warming up',
  });
});

test('computeQuizScoreTier assigns appropriate rank tiers', () => {
  assert.equal(computeQuizScoreTier(100).rank, 'S');
  assert.equal(computeQuizScoreTier(88).rank, 'A');
  assert.equal(computeQuizScoreTier(75).rank, 'B');
  assert.equal(computeQuizScoreTier(55).rank, 'C');
  assert.equal(computeQuizScoreTier(30).rank, 'D');
});

test('formatQuizTimer formats MM:SS cleanly', () => {
  assert.equal(formatQuizTimer(0), '00:00');
  assert.equal(formatQuizTimer(65), '01:05');
  assert.equal(formatQuizTimer(609), '10:09');
});

test('mapQuizKeyShortcut maps option keys, arrows, and mute while ignoring focused inputs', () => {
  assert.deepEqual(
    mapQuizKeyShortcut({
      key: 'b',
      isInputFocused: false,
      hasModifier: false,
      currentQuestionType: 'multiple_choice',
      optionCount: 4,
      layoutMode: 'single',
    }),
    { type: 'select_option', optionIndex: 1 }
  );

  assert.deepEqual(
    mapQuizKeyShortcut({
      key: '4',
      isInputFocused: false,
      hasModifier: false,
      currentQuestionType: 'multiple_choice',
      optionCount: 4,
      layoutMode: 'single',
    }),
    { type: 'select_option', optionIndex: 3 }
  );

  assert.equal(
    mapQuizKeyShortcut({
      key: 'a',
      isInputFocused: true,
      hasModifier: false,
      currentQuestionType: 'multiple_choice',
      optionCount: 4,
      layoutMode: 'single',
    }),
    null
  );

  assert.deepEqual(
    mapQuizKeyShortcut({
      key: 'm',
      isInputFocused: false,
      hasModifier: false,
      currentQuestionType: 'identification',
      optionCount: 0,
      layoutMode: 'list',
    }),
    { type: 'toggle_mute' }
  );
});
