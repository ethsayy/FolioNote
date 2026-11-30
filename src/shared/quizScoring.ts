import type {
  QuizAnswerSubmission,
  QuizAttemptPayload,
  QuizQuestion,
  QuizQuestionForTaking,
  QuizQuestionGrade,
  QuizRecord,
  QuizTakingRecord,
} from './schemas';

export function normalizeQuizText(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/^[\s"'`.,;:!?()[\]{}]+|[\s"'`.,;:!?()[\]{}]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeQuizForTaking(quiz: QuizRecord): QuizTakingRecord {
  const questions: QuizQuestionForTaking[] = quiz.questions.map((q) => {
    const base: QuizQuestionForTaking = {
      id: q.id,
      type: q.type,
      prompt: q.prompt,
      sourceNoteId: q.sourceNoteId,
      sourceNoteTitle: q.sourceNoteTitle,
    };

    if (q.type === 'multiple_choice') {
      base.options = [...q.options];
    } else if (q.type === 'enumeration') {
      base.expectedItemCount = q.expectedItems.length;
      base.partialCreditRule = q.partialCreditRule;
      base.orderMatters = q.orderMatters;
    }

    return base;
  });

  return {
    id: quiz.id,
    userId: quiz.userId,
    title: quiz.title,
    questionCount: quiz.questionCount,
    questionTypes: quiz.questionTypes,
    questions,
    sourceNoteIds: quiz.sourceNoteIds,
    sourceNoteTitles: quiz.sourceNoteTitles,
    createdAt: quiz.createdAt,
  };
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

export function gradeQuizAttempt(
  questions: readonly QuizQuestion[],
  submissions: readonly QuizAnswerSubmission[]
): {
  scorePercent: number;
  payload: QuizAttemptPayload;
} {
  const submissionByQuestion = new Map<string, QuizAnswerSubmission>();
  for (const sub of submissions) {
    submissionByQuestion.set(sub.questionId, sub);
  }

  const results: QuizQuestionGrade[] = [];
  let earnedPoints = 0;
  const maxPoints = questions.length;

  for (const q of questions) {
    const sub = submissionByQuestion.get(q.id);

    if (q.type === 'multiple_choice') {
      const selectedOptionIndex =
        typeof sub?.selectedOptionIndex === 'number' ? sub.selectedOptionIndex : null;
      const isCorrect =
        selectedOptionIndex !== null && selectedOptionIndex === q.correctOptionIndex;
      const pointsEarned = isCorrect ? 1 : 0;
      earnedPoints += pointsEarned;

      results.push({
        questionId: q.id,
        type: q.type,
        prompt: q.prompt,
        sourceNoteId: q.sourceNoteId,
        sourceNoteTitle: q.sourceNoteTitle,
        status: isCorrect ? 'correct' : 'incorrect',
        pointsEarned,
        pointsPossible: 1,
        explanation: q.explanation,
        options: [...q.options],
        selectedOptionIndex,
        correctOptionIndex: q.correctOptionIndex,
      });
      continue;
    }

    if (q.type === 'fill_in_blank' || q.type === 'identification') {
      const userTextAnswer = (sub?.textAnswer ?? '').trim();
      const normalizedUser = normalizeQuizText(userTextAnswer);
      const isCorrect =
        normalizedUser.length > 0 &&
        q.acceptedAnswers.some((accepted) => normalizeQuizText(accepted) === normalizedUser);
      const pointsEarned = isCorrect ? 1 : 0;
      earnedPoints += pointsEarned;

      results.push({
        questionId: q.id,
        type: q.type,
        prompt: q.prompt,
        sourceNoteId: q.sourceNoteId,
        sourceNoteTitle: q.sourceNoteTitle,
        status: isCorrect ? 'correct' : 'incorrect',
        pointsEarned,
        pointsPossible: 1,
        explanation: q.explanation,
        userTextAnswer,
        acceptedAnswers: [...q.acceptedAnswers],
      });
      continue;
    }

    // Enumeration with partial credit
    const rawItems =
      Array.isArray(sub?.itemAnswers) && sub.itemAnswers.length > 0
        ? sub.itemAnswers
        : sub?.textAnswer
          ? sub.textAnswer.split(/\r?\n|;|,/)
          : [];
    const cleanedUserItems = rawItems.map((entry) => entry.trim());
    const normalizedExpected = q.expectedItems.map((item) => normalizeQuizText(item));
    const matchedItems = new Array<boolean>(q.expectedItems.length).fill(false);

    if (q.orderMatters) {
      for (let i = 0; i < normalizedExpected.length; i += 1) {
        const userNorm = normalizeQuizText(cleanedUserItems[i]);
        if (userNorm && userNorm === normalizedExpected[i]) {
          matchedItems[i] = true;
        }
      }
    } else {
      const seenUserNorms = new Set<string>();
      for (const rawEntry of cleanedUserItems) {
        const userNorm = normalizeQuizText(rawEntry);
        if (!userNorm || seenUserNorms.has(userNorm)) continue;
        seenUserNorms.add(userNorm);

        const matchIndex = normalizedExpected.findIndex(
          (expNorm, idx) => !matchedItems[idx] && expNorm === userNorm
        );
        if (matchIndex !== -1) {
          matchedItems[matchIndex] = true;
        }
      }
    }

    const matchedCount = matchedItems.filter(Boolean).length;
    const pointsEarned = roundTwo(matchedCount / q.expectedItems.length);
    earnedPoints += pointsEarned;

    const status: QuizQuestionGrade['status'] =
      matchedCount === q.expectedItems.length
        ? 'correct'
        : matchedCount > 0
          ? 'partial'
          : 'incorrect';

    results.push({
      questionId: q.id,
      type: q.type,
      prompt: q.prompt,
      sourceNoteId: q.sourceNoteId,
      sourceNoteTitle: q.sourceNoteTitle,
      status,
      pointsEarned,
      pointsPossible: 1,
      explanation: q.explanation,
      userItemAnswers: cleanedUserItems,
      expectedItems: [...q.expectedItems],
      matchedItems,
      partialCreditRule: q.partialCreditRule,
      orderMatters: q.orderMatters,
    });
  }

  const roundedEarned = roundTwo(earnedPoints);
  const scorePercent =
    maxPoints > 0 ? roundTwo((roundedEarned / maxPoints) * 100) : 0;

  return {
    scorePercent,
    payload: {
      answers: [...submissions],
      earnedPoints: roundedEarned,
      maxPoints,
      results,
    },
  };
}
