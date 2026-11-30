import { Router } from 'express';
import { sanitizeQuizForTaking, gradeQuizAttempt } from '../../shared/quizScoring';
import {
  generateQuizRequestSchema,
  submitQuizAttemptSchema,
  type NoteRecord,
} from '../../shared/schemas';
import { GeminiConfigurationError, GeminiUpstreamError } from '../ai/geminiClient';
import {
  buildQuizSourcePayload,
  generateQuizWithGemini,
  QuizInputError,
  type GenerateQuizFn,
} from '../ai/quizGenerator';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import type { NotesRepository } from '../db/notesRepo';
import type { QuizzesRepository } from '../db/quizzesRepo';
import type { AuthRepository } from '../db/types';
import type { ServerConfig } from '../env';
import { createRequireAuth } from '../middleware/auth';

const generateQuizRateLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(12, 60_000));

export interface QuizzesRouterDeps {
  generateQuiz?: GenerateQuizFn;
  rateLimiter?: SlidingWindowRateLimiter;
}

export function createQuizzesRouter(
  authRepo: AuthRepository,
  notesRepo: NotesRepository,
  quizzesRepo: QuizzesRepository,
  config: ServerConfig,
  deps: QuizzesRouterDeps = {}
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authRepo);
  const generateQuiz = deps.generateQuiz ?? generateQuizWithGemini;
  const rateLimiter = registerUserRateLimiter(deps.rateLimiter ?? generateQuizRateLimiter);

  router.get('/quizzes', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const noteId =
        typeof req.query.noteId === 'string' && req.query.noteId.trim()
          ? req.query.noteId.trim()
          : undefined;

      const [quizzes, quota] = await Promise.all([
        quizzesRepo.listQuizzesForUser(userId, noteId ? { noteId } : {}),
        quizzesRepo.getQuizQuotaStatus(userId, config.dailyQuizQuota),
      ]);

      res.json({ quizzes, quota });
    } catch (error) {
      next(error);
    }
  });

  router.post('/quizzes/generate', requireAuth, async (req, res, next) => {
    const userId = req.auth!.user.id;
    let reservationId: string | null = null;

    try {
      const rateCheck = rateLimiter.check(`generate-quiz:${userId}`);
      if (!rateCheck.allowed) {
        res.status(429).json({
          error: `Too many quiz generation attempts. Wait ${rateCheck.retryAfterSeconds}s and try again.`,
        });
        return;
      }

      const parsed = generateQuizRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid quiz generation request.',
        });
        return;
      }

      const data = parsed.data;
      const uniqueNoteIds = Array.from(new Set(data.noteIds));

      // Verify ownership of every selected note before touching quota or Gemini
      const loadedNotes: NoteRecord[] = [];
      for (const id of uniqueNoteIds) {
        const note = await notesRepo.getNoteByIdForUser(id, userId);
        if (!note) {
          res.status(404).json({
            error: 'One or more selected notes were not found or belong to another account.',
          });
          return;
        }
        loadedNotes.push(note);
      }

      // Extract & bound source note text before consuming daily quiz quota
      const sourcePayload = buildQuizSourcePayload(loadedNotes);

      const reservation = await quizzesRepo.reserveQuizQuota({
        userId,
        dailyLimit: config.dailyQuizQuota,
        idempotencyKey: data.idempotencyKey,
      });

      if (reservation.kind === 'replay') {
        const existingQuiz = await quizzesRepo.getQuizByIdForUser(reservation.quizId, userId);
        if (existingQuiz) {
          res.status(200).json({
            quiz: sanitizeQuizForTaking(existingQuiz),
            quota: reservation.quota,
            replayed: true,
          });
          return;
        }
        res.status(409).json({
          error:
            'Previous quiz from this request is no longer available. Start a new generation request.',
        });
        return;
      }

      if (reservation.kind === 'in_progress') {
        res.status(409).json({
          error: 'This quiz generation request is already in progress. Please wait.',
          quota: reservation.quota,
        });
        return;
      }

      if (reservation.kind === 'exhausted') {
        res.status(429).json({
          error: `Daily limit of ${reservation.quota.dailyLimit} quiz generations reached (${reservation.quota.usedToday}/${reservation.quota.dailyLimit} used). Resets at 00:00 UTC.`,
          quota: reservation.quota,
        });
        return;
      }

      reservationId = reservation.reservationId;

      const generatedQuestions = await generateQuiz({
        notes: sourcePayload,
        questionCount: data.questionCount,
        questionTypes: data.questionTypes,
      });

      const resolvedTitle =
        data.title && data.title.trim()
          ? data.title.trim()
          : sourcePayload.length === 1
            ? `${sourcePayload[0].title} — Quiz`
            : `Combined Quiz (${sourcePayload.length} notes)`;

      const savedQuiz = await quizzesRepo.createQuiz({
        userId,
        title: resolvedTitle.slice(0, 160),
        questionCount: generatedQuestions.length,
        questionTypes: data.questionTypes,
        questions: generatedQuestions,
        sourceNoteIds: sourcePayload.map((n) => n.id),
        sourceNoteTitles: sourcePayload.map((n) => n.title),
      });

      await quizzesRepo.markQuizQuotaSucceeded({
        reservationId,
        userId,
        quizId: savedQuiz.id,
      });
      reservationId = null;

      const quota = await quizzesRepo.getQuizQuotaStatus(userId, config.dailyQuizQuota);
      res.status(201).json({
        quiz: sanitizeQuizForTaking(savedQuiz),
        quota,
        replayed: false,
      });
    } catch (error) {
      if (reservationId) {
        await quizzesRepo
          .releaseQuizQuotaReservation({ reservationId, userId })
          .catch(() => {});
      }

      if (error instanceof QuizInputError) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (error instanceof GeminiConfigurationError) {
        res.status(503).json({ error: error.message });
        return;
      }
      if (error instanceof GeminiUpstreamError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.get('/quizzes/:quizId', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const quiz = await quizzesRepo.getQuizByIdForUser(req.params.quizId, userId);
      if (!quiz) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }

      const attempts = await quizzesRepo.listQuizAttemptsForUser(quiz.id, userId);
      res.json({
        quiz: sanitizeQuizForTaking(quiz),
        attempts,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/quizzes/:quizId/attempts', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const quiz = await quizzesRepo.getQuizByIdForUser(req.params.quizId, userId);
      if (!quiz) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }

      const parsed = submitQuizAttemptSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid quiz submission payload.',
        });
        return;
      }

      const { scorePercent, payload } = gradeQuizAttempt(
        quiz.questions,
        parsed.data.answers
      );

      const attempt = await quizzesRepo.createQuizAttempt({
        quizId: quiz.id,
        userId,
        score: scorePercent,
        payload,
      });

      res.status(201).json({ attempt });
    } catch (error) {
      next(error);
    }
  });

  router.get('/quizzes/:quizId/attempts/:attemptId', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const attempt = await quizzesRepo.getQuizAttemptByIdForUser(
        req.params.quizId,
        req.params.attemptId,
        userId
      );
      if (!attempt) {
        res.status(404).json({ error: 'Quiz attempt not found.' });
        return;
      }
      res.json({ attempt });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/quizzes/:quizId', requireAuth, async (req, res, next) => {
    try {
      const deleted = await quizzesRepo.deleteQuizForUser(
        req.params.quizId,
        req.auth!.user.id
      );
      if (!deleted) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
