import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  gradeQuizAttempt,
  normalizeQuizText,
  sanitizeQuizForTaking,
} from '../../shared/quizScoring';
import type {
  NoteRecord,
  QuizQuestion,
  QuizRecord,
  StudyNote,
  TiptapDoc,
} from '../../shared/schemas';
import { createApp } from '../app';
import { GeminiUpstreamError } from '../ai/geminiClient';
import {
  buildQuizSourcePayload,
  normalizeAndValidateQuizQuestions,
  splitQuizBatchCounts,
} from '../ai/quizGenerator';
import { SlidingWindowRateLimiter } from '../auth/rateLimit';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevQuizzesRepository } from '../db/quizzesRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig } from '../env';

const NOTE_A_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_B_ID = '22222222-2222-4222-8222-222222222222';

function makeDoc(text: string): TiptapDoc {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

function makeFakeStudyNote(title: string): StudyNote {
  return {
    version: 1,
    title,
    subject: 'Biology',
    sections: [
      {
        heading: 'Core Concepts',
        level: 1,
        blocks: [{ type: 'paragraph', text: `${title} study summary.` }],
        sourceRefs: [{ fileName: 'slides.pptx', slide: 1 }],
      },
    ],
    summary: `${title} summary`,
    reviewPoints: ['Review key terms'],
  };
}

const SAMPLE_QUESTIONS: QuizQuestion[] = [
  {
    id: 'q_1',
    type: 'multiple_choice',
    prompt: 'Where does glycolysis occur inside a eukaryotic cell?',
    options: ['Cytosol', 'Mitochondrial matrix', 'Nucleus', 'Golgi apparatus'],
    correctOptionIndex: 0,
    explanation: 'Glycolysis breaks down glucose into pyruvate in the cytosol.',
    sourceNoteId: NOTE_A_ID,
    sourceNoteTitle: 'Cellular Respiration',
  },
  {
    id: 'q_2',
    type: 'fill_in_blank',
    prompt: 'In oxidative phosphorylation, _____ serves as the final electron acceptor.',
    acceptedAnswers: ['Oxygen', 'O2'],
    explanation: 'Oxygen accepts electrons at the end of the electron transport chain.',
    sourceNoteId: NOTE_A_ID,
    sourceNoteTitle: 'Cellular Respiration',
  },
  {
    id: 'q_3',
    type: 'identification',
    prompt: 'Enzyme complex that synthesizes ATP using the proton gradient across the inner membrane.',
    acceptedAnswers: ['ATP synthase'],
    explanation: 'ATP synthase converts proton-motive force into chemical energy (ATP).',
    sourceNoteId: NOTE_A_ID,
    sourceNoteTitle: 'Cellular Respiration',
  },
  {
    id: 'q_4',
    type: 'enumeration',
    prompt: 'List the 4 main stages of aerobic cellular respiration.',
    expectedItems: [
      'Glycolysis',
      'Pyruvate oxidation',
      'Citric acid cycle',
      'Oxidative phosphorylation',
    ],
    partialCreditRule: '1/4 point per matching stage in any order.',
    orderMatters: false,
    explanation: 'Aerobic respiration proceeds across these four stages.',
    sourceNoteId: NOTE_A_ID,
    sourceNoteTitle: 'Cellular Respiration',
  },
  {
    id: 'q_5',
    type: 'enumeration',
    prompt: 'List the first 3 stages of mitosis in strict chronological order.',
    expectedItems: ['Prophase', 'Metaphase', 'Anaphase'],
    partialCreditRule: '1/3 point per stage in the exact chronological position.',
    orderMatters: true,
    explanation: 'Mitosis progresses sequentially from Prophase to Metaphase to Anaphase.',
    sourceNoteId: NOTE_B_ID,
    sourceNoteTitle: 'Cell Division',
  },
];

test('normalizeQuizText normalizes case, accents, smart quotes, punctuation, and whitespace', () => {
  assert.equal(normalizeQuizText('  “ATP   Synthase!” '), 'atp synthase');
  assert.equal(normalizeQuizText('Café—naïve.'), 'cafe—naive');
  assert.equal(normalizeQuizText(''), '');
});

test('sanitizeQuizForTaking removes answer keys and explanations before client delivery', () => {
  const fullQuiz: QuizRecord = {
    id: '33333333-3333-4333-8333-333333333333',
    userId: 'user-1',
    title: 'Sample Bio Quiz',
    questionCount: SAMPLE_QUESTIONS.length,
    questionTypes: ['multiple_choice', 'fill_in_blank', 'identification', 'enumeration'],
    questions: SAMPLE_QUESTIONS,
    sourceNoteIds: [NOTE_A_ID, NOTE_B_ID],
    sourceNoteTitles: ['Cellular Respiration', 'Cell Division'],
    createdAt: new Date().toISOString(),
  };

  const sanitized = sanitizeQuizForTaking(fullQuiz);
  const serialized = JSON.stringify(sanitized);
  assert.doesNotMatch(serialized, /correctOptionIndex/);
  assert.doesNotMatch(serialized, /acceptedAnswers/);
  assert.doesNotMatch(serialized, /expectedItems/);
  assert.doesNotMatch(serialized, /explanation/);

  assert.equal(sanitized.questions[0].options?.length, 4);
  assert.equal(sanitized.questions[3].expectedItemCount, 4);
  assert.equal(sanitized.questions[3].partialCreditRule, '1/4 point per matching stage in any order.');
  assert.equal(sanitized.questions[4].orderMatters, true);
});

test('gradeQuizAttempt scores all 4 question types with deduplicated partial credit', () => {
  const { scorePercent, payload } = gradeQuizAttempt(SAMPLE_QUESTIONS, [
    { questionId: 'q_1', selectedOptionIndex: 0 }, // 1 pt
    { questionId: 'q_2', textAnswer: '  oxygen. ' }, // 1 pt
    { questionId: 'q_3', textAnswer: 'atp   synthase' }, // 1 pt
    {
      questionId: 'q_4',
      // 2 unique correct (Glycolysis, Citric acid cycle) + 1 duplicate Glycolysis => 2/4 = 0.5 pt
      itemAnswers: ['Citric acid cycle', 'Glycolysis', 'Glycolysis', 'Fermentation'],
    },
    {
      questionId: 'q_5',
      // orderMatters: true -> index 0 matches Prophase, index 1 & 2 swapped -> 1/3 = 0.33 pt
      itemAnswers: ['Prophase', 'Anaphase', 'Metaphase'],
    },
  ]);

  assert.equal(payload.maxPoints, 5);
  assert.equal(payload.results[0].status, 'correct');
  assert.equal(payload.results[1].status, 'correct');
  assert.equal(payload.results[2].status, 'correct');
  assert.equal(payload.results[3].status, 'partial');
  assert.equal(payload.results[3].pointsEarned, 0.5);
  assert.deepEqual(payload.results[3].matchedItems, [true, false, true, false]);
  assert.equal(payload.results[4].status, 'partial');
  assert.equal(payload.results[4].pointsEarned, 0.33);
  assert.deepEqual(payload.results[4].matchedItems, [true, false, false]);

  // 1 + 1 + 1 + 0.5 + 0.33 = 3.83 / 5 = 76.6%
  assert.equal(payload.earnedPoints, 3.83);
  assert.equal(scorePercent, 76.6);
});

test('buildQuizSourcePayload enforces MAX_QUIZ_SOURCE_CHARS and rejects empty notes', () => {
  const baseNote: NoteRecord = {
    id: NOTE_A_ID,
    userId: 'u1',
    groupId: null,
    groupName: null,
    title: 'Empty Note',
    subject: null,
    editorJson: makeDoc('   '),
    studyNoteJson: makeFakeStudyNote('Empty Note'),
    sourceRefs: [],
    formattingProfileId: 'default-study-notes',
    formattingProfileName: 'Standard',
    translatedToEnglish: false,
    revision: 1,
    docxStoragePath: null,
    docxExportStatus: 'pending',
    docxExportError: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  assert.throws(() => buildQuizSourcePayload([baseNote]), /enough readable text/i);

  const oversizedNote: NoteRecord = {
    ...baseNote,
    title: 'Oversized Note',
    editorJson: makeDoc('A'.repeat(120_005)),
  };
  assert.throws(() => buildQuizSourcePayload([oversizedNote]), /exceeding the/i);
});

test('normalizeAndValidateQuizQuestions validates types, counts, options, and multi-note attribution', () => {
  const singleNoteSource = [{ id: NOTE_A_ID, title: 'Cellular Respiration', text: 'ATP details' }];

  const valid = normalizeAndValidateQuizQuestions(
    {
      questions: [
        {
          type: 'multiple_choice',
          prompt: 'Which molecule stores immediate cellular energy?',
          options: ['ATP', 'Glucose', 'Water', 'Nitrogen'],
          correctOptionIndex: 0,
          explanation: 'ATP is the primary energy currency.',
        },
        {
          type: 'fill_in_blank',
          prompt: 'Glycolysis breaks down glucose into pyruvate.',
          acceptedAnswers: ['pyruvate'],
          explanation: 'Pyruvate is the end product of glycolysis.',
        },
      ],
    },
    {
      expectedCount: 2,
      allowedTypes: ['multiple_choice', 'fill_in_blank'],
      notes: singleNoteSource,
    }
  );

  assert.equal(valid.length, 2);
  assert.equal(valid[0].sourceNoteId, NOTE_A_ID);
  assert.match(valid[1].prompt, /_____/);

  assert.throws(
    () =>
      normalizeAndValidateQuizQuestions(
        {
          questions: [
            {
              type: 'identification',
              prompt: 'Name the organelle.',
              acceptedAnswers: ['Mitochondria'],
              sourceNoteId: NOTE_A_ID,
              explanation: 'Mitochondria produce ATP.',
            },
          ],
        },
        {
          expectedCount: 1,
          allowedTypes: ['multiple_choice'],
          notes: singleNoteSource,
        }
      ),
    /disallowed type/i
  );

  assert.throws(
    () =>
      normalizeAndValidateQuizQuestions(
        {
          questions: [
            {
              type: 'identification',
              prompt: 'Name the organelle.',
              acceptedAnswers: ['Mitochondria'],
              sourceNoteId: '99999999-9999-4999-8999-999999999999',
              explanation: 'Mitochondria produce ATP.',
            },
          ],
        },
        {
          expectedCount: 1,
          allowedTypes: ['identification'],
          notes: [
            ...singleNoteSource,
            { id: NOTE_B_ID, title: 'Cell Division', text: 'Mitosis phases' },
          ],
        }
      ),
    /missing a valid sourceNoteId/i
  );
});

async function createIsolatedServer(options?: {
  dailyQuizQuota?: number;
  dailyNoteQuota?: number;
  rateLimiter?: SlidingWindowRateLimiter;
  generateQuiz?: (input: {
    notes: Array<{ id: string; title: string; text: string }>;
    questionCount: number;
    questionTypes: Array<'multiple_choice' | 'fill_in_blank' | 'enumeration' | 'identification'>;
  }) => Promise<QuizQuestion[]>;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-quizzes-test-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const quizzesRepo = new LocalDevQuizzesRepository(path.join(tmpDir, 'quizzes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
    DAILY_NOTE_QUOTA: String(options?.dailyNoteQuota ?? 6),
    DAILY_QUIZ_QUOTA: String(options?.dailyQuizQuota ?? 20),
    GEMINI_API_KEY: 'test-key-not-used-directly',
  });

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    quizzesRepo,
    quizzesDeps: {
      generateQuiz: options?.generateQuiz,
      rateLimiter: options?.rateLimiter,
    },
    config,
  });

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    notesRepo,
    quizzesRepo,
    async cleanup() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(baseUrl: string, username: string): Promise<{ userId: string; cookie: string }> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:3000',
      'X-Requested-With': 'FolioNote',
    },
    body: JSON.stringify({
      username,
      password: 'StrongPassword123!',
      confirmPassword: 'StrongPassword123!',
    }),
  });
  assert.equal(res.status, 201);
  const data = (await res.json()) as { user: { id: string } };
  const rawCookie = res.headers.get('set-cookie');
  assert.ok(rawCookie);
  return { userId: data.user.id, cookie: rawCookie.split(';')[0] };
}

test('Quizzes API lifecycle: single-note + multi-note generation, answer sanitization, grading, retry, quota, idempotency, and isolation', async () => {
  let generatorCalls = 0;
  const env = await createIsolatedServer({
    dailyQuizQuota: 3,
    dailyNoteQuota: 2,
    generateQuiz: async ({ notes, questionCount, questionTypes }) => {
      generatorCalls += 1;
      const result: QuizQuestion[] = [];
      for (let i = 0; i < questionCount; i += 1) {
        const note = notes[i % notes.length];
        const qType = questionTypes[i % questionTypes.length];
        if (qType === 'multiple_choice') {
          result.push({
            id: `q_${i + 1}`,
            type: 'multiple_choice',
            prompt: `MC Question ${i + 1} from ${note.title}`,
            options: ['Correct Option', 'Distractor A', 'Distractor B', 'Distractor C'],
            correctOptionIndex: 0,
            explanation: `Grounded in ${note.title}.`,
            sourceNoteId: note.id,
            sourceNoteTitle: note.title,
          });
        } else if (qType === 'fill_in_blank') {
          result.push({
            id: `q_${i + 1}`,
            type: 'fill_in_blank',
            prompt: `Question ${i + 1}: The key process in ${note.title} is _____.`,
            acceptedAnswers: ['Photosynthesis', 'Calvin cycle'],
            explanation: `Stated in ${note.title}.`,
            sourceNoteId: note.id,
            sourceNoteTitle: note.title,
          });
        } else if (qType === 'enumeration') {
          result.push({
            id: `q_${i + 1}`,
            type: 'enumeration',
            prompt: `List 2 outputs from ${note.title}.`,
            expectedItems: ['Glucose', 'Oxygen'],
            partialCreditRule: '1/2 point per item in any order.',
            orderMatters: false,
            explanation: `Listed in ${note.title}.`,
            sourceNoteId: note.id,
            sourceNoteTitle: note.title,
          });
        } else {
          result.push({
            id: `q_${i + 1}`,
            type: 'identification',
            prompt: `Identify the pigment discussed in ${note.title}.`,
            acceptedAnswers: ['Chlorophyll'],
            explanation: `Discussed in ${note.title}.`,
            sourceNoteId: note.id,
            sourceNoteTitle: note.title,
          });
        }
      }
      return result;
    },
  });

  try {
    const userA = await registerUser(env.baseUrl, 'quiz_student_a');
    const userB = await registerUser(env.baseUrl, 'quiz_student_b');

    const noteA1 = await env.notesRepo.createNote({
      userId: userA.userId,
      groupId: null,
      title: 'Light Reactions',
      subject: 'Biology',
      editorJson: makeDoc('Chlorophyll absorbs photons to drive ATP and NADPH production.'),
      studyNoteJson: makeFakeStudyNote('Light Reactions'),
      sourceRefs: [{ fileName: 'bio.pptx', slide: 2 }],
      formattingProfileId: 'default-study-notes',
      formattingProfileName: 'Standard Study Notes',
      translatedToEnglish: false,
    });

    const noteA2 = await env.notesRepo.createNote({
      userId: userA.userId,
      groupId: null,
      title: 'Calvin Cycle',
      subject: 'Biology',
      editorJson: makeDoc('Carbon fixation fixes CO2 into glucose using RuBisCO.'),
      studyNoteJson: makeFakeStudyNote('Calvin Cycle'),
      sourceRefs: [{ fileName: 'bio.pptx', slide: 5 }],
      formattingProfileId: 'default-study-notes',
      formattingProfileName: 'Standard Study Notes',
      translatedToEnglish: false,
    });

    const headersA = {
      'Content-Type': 'application/json',
      Cookie: userA.cookie,
      Origin: 'http://127.0.0.1:3000',
      'X-Requested-With': 'FolioNote',
    };
    const headersB = {
      'Content-Type': 'application/json',
      Cookie: userB.cookie,
      Origin: 'http://127.0.0.1:3000',
      'X-Requested-With': 'FolioNote',
    };

    // 1. Single-note quiz generation
    const gen1Res = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        noteIds: [noteA1.id],
        questionCount: 5,
        questionTypes: ['multiple_choice', 'identification'],
        idempotencyKey: 'quiz_idem_key_0001',
      }),
    });
    assert.equal(gen1Res.status, 201);
    const gen1Data = (await gen1Res.json()) as {
      quiz: { id: string; title: string; questions: Array<Record<string, unknown>> };
      quota: { usedToday: number; dailyLimit: number; remaining: number };
      replayed: boolean;
    };
    assert.equal(gen1Data.replayed, false);
    assert.equal(gen1Data.quiz.questions.length, 5);
    assert.equal(gen1Data.quota.usedToday, 1);
    assert.equal(gen1Data.quota.dailyLimit, 3);
    assert.equal(gen1Data.quota.remaining, 2);
    assert.equal(gen1Data.quiz.questions[0].correctOptionIndex, undefined);
    assert.equal(gen1Data.quiz.questions[1].acceptedAnswers, undefined);

    // 2. Idempotent replay does NOT double-consume quota or re-call generator
    const replayRes = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        noteIds: [noteA1.id],
        questionCount: 5,
        questionTypes: ['multiple_choice', 'identification'],
        idempotencyKey: 'quiz_idem_key_0001',
      }),
    });
    assert.equal(replayRes.status, 200);
    const replayData = (await replayRes.json()) as { quiz: { id: string }; replayed: boolean; quota: { usedToday: number } };
    assert.equal(replayData.replayed, true);
    assert.equal(replayData.quiz.id, gen1Data.quiz.id);
    assert.equal(replayData.quota.usedToday, 1);
    assert.equal(generatorCalls, 1);

    // 3. Multi-note combined quiz generation preserves per-question attribution
    const gen2Res = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        title: 'Photosynthesis Combined Review',
        noteIds: [noteA1.id, noteA2.id],
        questionCount: 6,
        questionTypes: ['multiple_choice', 'fill_in_blank', 'enumeration', 'identification'],
        idempotencyKey: 'quiz_idem_key_0002',
      }),
    });
    assert.equal(gen2Res.status, 201);
    const gen2Data = (await gen2Res.json()) as {
      quiz: {
        id: string;
        sourceNoteIds: string[];
        questions: Array<{ id: string; type: string; sourceNoteId: string; sourceNoteTitle: string }>;
      };
      quota: { usedToday: number };
    };
    assert.equal(gen2Data.quota.usedToday, 2);
    assert.deepEqual(gen2Data.quiz.sourceNoteIds, [noteA1.id, noteA2.id]);
    assert.ok(gen2Data.quiz.questions.some((q) => q.sourceNoteId === noteA1.id && q.sourceNoteTitle === 'Light Reactions'));
    assert.ok(gen2Data.quiz.questions.some((q) => q.sourceNoteId === noteA2.id && q.sourceNoteTitle === 'Calvin Cycle'));

    // 4. Submit attempt on combined quiz and verify grading + persistence + retry
    const attemptSubmissions = gen2Data.quiz.questions.map((q) => {
      if (q.type === 'multiple_choice') return { questionId: q.id, selectedOptionIndex: 0 };
      if (q.type === 'fill_in_blank') return { questionId: q.id, textAnswer: 'photosynthesis' };
      if (q.type === 'enumeration') return { questionId: q.id, itemAnswers: ['Glucose', 'Wrong'] }; // 0.5
      return { questionId: q.id, textAnswer: 'chlorophyll' };
    });

    const attemptRes = await fetch(`${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}/attempts`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ answers: attemptSubmissions }),
    });
    assert.equal(attemptRes.status, 201);
    const attemptData = (await attemptRes.json()) as {
      attempt: { id: string; score: number; earnedPoints: number; maxPoints: number; payload: { results: Array<{ status: string }> } };
    };
    assert.equal(attemptData.attempt.maxPoints, 6);
    assert.equal(attemptData.attempt.earnedPoints, 5.5);
    assert.equal(attemptData.attempt.score, 91.67);
    assert.ok(attemptData.attempt.payload.results.some((r) => r.status === 'partial'));

    // Fetch saved attempt directly & retry a 100% attempt
    const getAttemptRes = await fetch(
      `${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}/attempts/${attemptData.attempt.id}`,
      { headers: { Cookie: userA.cookie } }
    );
    assert.equal(getAttemptRes.status, 200);

    const retrySubmissions = gen2Data.quiz.questions.map((q) => {
      if (q.type === 'multiple_choice') return { questionId: q.id, selectedOptionIndex: 0 };
      if (q.type === 'fill_in_blank') return { questionId: q.id, textAnswer: 'Calvin cycle' };
      if (q.type === 'enumeration') return { questionId: q.id, itemAnswers: ['Oxygen', 'Glucose'] };
      return { questionId: q.id, textAnswer: 'Chlorophyll' };
    });
    const retryRes = await fetch(`${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}/attempts`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ answers: retrySubmissions }),
    });
    assert.equal(retryRes.status, 201);
    const retryData = (await retryRes.json()) as { attempt: { score: number } };
    assert.equal(retryData.attempt.score, 100);

    // Filter quiz list by noteId
    const listFilteredRes = await fetch(
      `${env.baseUrl}/api/quizzes?noteId=${encodeURIComponent(noteA2.id)}`,
      { headers: { Cookie: userA.cookie } }
    );
    assert.equal(listFilteredRes.status, 200);
    const listFilteredData = (await listFilteredRes.json()) as {
      quizzes: Array<{ id: string; attemptCount: number; bestScore: number; latestScore: number }>;
    };
    assert.equal(listFilteredData.quizzes.length, 1);
    assert.equal(listFilteredData.quizzes[0].id, gen2Data.quiz.id);
    assert.equal(listFilteredData.quizzes[0].attemptCount, 2);
    assert.equal(listFilteredData.quizzes[0].bestScore, 100);
    assert.equal(listFilteredData.quizzes[0].latestScore, 100);

    // 5. Two-user isolation checks
    const bGenerateUsingA = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({
        noteIds: [noteA1.id],
        questionCount: 5,
        questionTypes: ['multiple_choice'],
        idempotencyKey: 'user_b_steal_attempt_1',
      }),
    });
    assert.equal(bGenerateUsingA.status, 404);

    const bGetQuizA = await fetch(`${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}`, {
      headers: { Cookie: userB.cookie },
    });
    assert.equal(bGetQuizA.status, 404);

    const bPostAttemptA = await fetch(`${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}/attempts`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({ answers: [{ questionId: 'q_1', selectedOptionIndex: 0 }] }),
    });
    assert.equal(bPostAttemptA.status, 404);

    const bGetAttemptA = await fetch(
      `${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}/attempts/${attemptData.attempt.id}`,
      { headers: { Cookie: userB.cookie } }
    );
    assert.equal(bGetAttemptA.status, 404);

    const bDeleteQuizA = await fetch(`${env.baseUrl}/api/quizzes/${gen2Data.quiz.id}`, {
      method: 'DELETE',
      headers: headersB,
    });
    assert.equal(bDeleteQuizA.status, 404);

    // 6. Independent quiz quota exhaustion does NOT consume daily note quota
    const gen3Res = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        noteIds: [noteA2.id],
        questionCount: 5,
        questionTypes: ['multiple_choice'],
        idempotencyKey: 'quiz_idem_key_0003',
      }),
    });
    assert.equal(gen3Res.status, 201);

    const gen4ExhaustedRes = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        noteIds: [noteA2.id],
        questionCount: 5,
        questionTypes: ['multiple_choice'],
        idempotencyKey: 'quiz_idem_key_0004',
      }),
    });
    assert.equal(gen4ExhaustedRes.status, 429);

    const dashboardRes = await fetch(`${env.baseUrl}/api/dashboard`, {
      headers: { Cookie: userA.cookie },
    });
    assert.equal(dashboardRes.status, 200);
    const dashboardData = (await dashboardRes.json()) as {
      quota: { usedToday: number; dailyLimit: number; remaining: number };
    };
    assert.equal(dashboardData.quota.usedToday, 0);
    assert.equal(dashboardData.quota.dailyLimit, 2);
    assert.equal(dashboardData.quota.remaining, 2);

    // 7. Delete quiz removes quiz and attempts cleanly
    const delRes = await fetch(`${env.baseUrl}/api/quizzes/${gen1Data.quiz.id}`, {
      method: 'DELETE',
      headers: headersA,
    });
    assert.equal(delRes.status, 200);
    const afterDelGet = await fetch(`${env.baseUrl}/api/quizzes/${gen1Data.quiz.id}`, {
      headers: { Cookie: userA.cookie },
    });
    assert.equal(afterDelGet.status, 404);
  } finally {
    await env.cleanup();
  }
});

test('Quizzes API releases quiz quota on Gemini failure and enforces sliding-window rate limit', async () => {
  let shouldFail = true;
  const env = await createIsolatedServer({
    dailyQuizQuota: 1,
    rateLimiter: new SlidingWindowRateLimiter(2, 60_000),
    generateQuiz: async ({ notes }) => {
      if (shouldFail) {
        throw new GeminiUpstreamError('Temporary upstream outage', 502);
      }
      return [
        {
          id: 'q_1',
          type: 'identification',
          prompt: 'Term 1',
          acceptedAnswers: ['Alpha'],
          explanation: 'From note.',
          sourceNoteId: notes[0].id,
          sourceNoteTitle: notes[0].title,
        },
        {
          id: 'q_2',
          type: 'identification',
          prompt: 'Term 2',
          acceptedAnswers: ['Beta'],
          explanation: 'From note.',
          sourceNoteId: notes[0].id,
          sourceNoteTitle: notes[0].title,
        },
        {
          id: 'q_3',
          type: 'identification',
          prompt: 'Term 3',
          acceptedAnswers: ['Gamma'],
          explanation: 'From note.',
          sourceNoteId: notes[0].id,
          sourceNoteTitle: notes[0].title,
        },
        {
          id: 'q_4',
          type: 'identification',
          prompt: 'Term 4',
          acceptedAnswers: ['Delta'],
          explanation: 'From note.',
          sourceNoteId: notes[0].id,
          sourceNoteTitle: notes[0].title,
        },
        {
          id: 'q_5',
          type: 'identification',
          prompt: 'Term 5',
          acceptedAnswers: ['Epsilon'],
          explanation: 'From note.',
          sourceNoteId: notes[0].id,
          sourceNoteTitle: notes[0].title,
        },
      ];
    },
  });

  try {
    const user = await registerUser(env.baseUrl, 'quiz_retry_user');
    const note = await env.notesRepo.createNote({
      userId: user.userId,
      groupId: null,
      title: 'Greek Terms',
      subject: null,
      editorJson: makeDoc('Alpha Beta Gamma Delta Epsilon'),
      studyNoteJson: makeFakeStudyNote('Greek Terms'),
      sourceRefs: [],
      formattingProfileId: 'default-study-notes',
      formattingProfileName: 'Standard',
      translatedToEnglish: false,
    });

    const headers = {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      Origin: 'http://127.0.0.1:3000',
      'X-Requested-With': 'FolioNote',
    };

    // First attempt fails -> 502, quota should remain unused (0/1)
    const failRes = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        noteIds: [note.id],
        questionCount: 5,
        questionTypes: ['identification'],
        idempotencyKey: 'fail_then_recover_1',
      }),
    });
    assert.equal(failRes.status, 502);

    // Retry succeeds because quota reservation was released on error
    shouldFail = false;
    const okRes = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        noteIds: [note.id],
        questionCount: 5,
        questionTypes: ['identification'],
        idempotencyKey: 'fail_then_recover_1',
      }),
    });
    assert.equal(okRes.status, 201);

    // 3rd generation call within window hits sliding-window rate limit (maxAttempts = 2)
    const rateLimitedRes = await fetch(`${env.baseUrl}/api/quizzes/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        noteIds: [note.id],
        questionCount: 5,
        questionTypes: ['identification'],
        idempotencyKey: 'third_call_rate_limited',
      }),
    });
    assert.equal(rateLimitedRes.status, 429);
    const rateJson = (await rateLimitedRes.json()) as { error: string };
    assert.match(rateJson.error, /Too many quiz generation attempts/i);
  } finally {
    await env.cleanup();
  }
});

test('splitQuizBatchCounts keeps <=12 questions in one batch and balances larger quizzes across parallel batches', () => {
  assert.deepEqual(splitQuizBatchCounts(5), [5]);
  assert.deepEqual(splitQuizBatchCounts(10), [10]);
  assert.deepEqual(splitQuizBatchCounts(12), [12]);
  assert.deepEqual(splitQuizBatchCounts(20), [10, 10]);
  assert.deepEqual(splitQuizBatchCounts(50), [13, 13, 12, 12]);
  const sum = splitQuizBatchCounts(37).reduce((a, b) => a + b, 0);
  assert.equal(sum, 37);
});

test('LocalDevQuizzesRepository auto-expires stale (>90s) reserved quota slots in getQuizQuotaStatus and reserveQuizQuota', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-stale-quota-test-'));
  try {
    const repo = new LocalDevQuizzesRepository(path.join(tmpDir, 'quizzes'));
    const userId = '11111111-1111-4111-8111-111111111111';
    const t0 = new Date('2026-11-30T10:00:00.000Z');

    const first = await repo.reserveQuizQuota({
      userId,
      dailyLimit: 1,
      idempotencyKey: 'orphaned_timeout_key',
      now: t0,
    });
    assert.equal(first.kind, 'reserved');

    // Within 90s: counts toward quota and blocks duplicate key as in_progress
    const t30s = new Date(t0.getTime() + 30_000);
    const statusAt30s = await repo.getQuizQuotaStatus(userId, 1, t30s);
    assert.equal(statusAt30s.usedToday, 1);
    assert.equal(statusAt30s.remaining, 0);

    const dupAt30s = await repo.reserveQuizQuota({
      userId,
      dailyLimit: 1,
      idempotencyKey: 'orphaned_timeout_key',
      now: t30s,
    });
    assert.equal(dupAt30s.kind, 'in_progress');

    // After >90s: stale reservation is excluded from active quota and cleanly recycled
    const t100s = new Date(t0.getTime() + 100_000);
    const statusAt100s = await repo.getQuizQuotaStatus(userId, 1, t100s);
    assert.equal(statusAt100s.usedToday, 0);
    assert.equal(statusAt100s.remaining, 1);

    const retryNewKey = await repo.reserveQuizQuota({
      userId,
      dailyLimit: 1,
      idempotencyKey: 'fresh_retry_key',
      now: t100s,
    });
    assert.equal(retryNewKey.kind, 'reserved');
    assert.equal(retryNewKey.quota.usedToday, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
