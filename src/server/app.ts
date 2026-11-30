import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  getAuthRepository,
  getNotesRepository,
  getQuizzesRepository,
  getSchoolRepository,
  getWorkspaceRepository,
} from './db';
import type { NotesRepository } from './db/notesRepo';
import type { QuizzesRepository } from './db/quizzesRepo';
import type { SchoolRepository } from './db/schoolRepo';
import { DatabaseConfigurationError } from './db/supabaseError';
import type { AuthRepository } from './db/types';
import type { WorkspaceRepository } from './db/workspaceRepo';
import { getServerConfig, type ServerConfig } from './env';
import { verifyCsrfOrigin } from './middleware/auth';
import { redactSensitiveText } from './lms/security/tokenEncryption';
import { createAdminRouter } from './routes/admin';
import { createAuthRouter, type AuthRouterDeps } from './routes/auth';
import { createFormattingRouter } from './routes/formatting';
import { createNotesRouter, type NotesRouterDeps } from './routes/notes';
import { createQuizzesRouter, type QuizzesRouterDeps } from './routes/quizzes';
import { createSchoolRouter, type SchoolRouterDeps } from './routes/school';
import { createUploadsRouter } from './routes/uploads';

export interface CreateAppOptions {
  repo?: AuthRepository;
  authDeps?: AuthRouterDeps;
  workspaceRepo?: WorkspaceRepository;
  notesRepo?: NotesRepository;
  notesDeps?: NotesRouterDeps;
  quizzesRepo?: QuizzesRepository;
  quizzesDeps?: QuizzesRouterDeps;
  schoolRepo?: SchoolRepository;
  schoolDeps?: SchoolRouterDeps;
  config?: ServerConfig;
}

export function createApp(options: CreateAppOptions = {}) {
  const config = options.config ?? getServerConfig();
  const repo = options.repo ?? getAuthRepository();
  const workspaceRepo = options.workspaceRepo ?? getWorkspaceRepository();
  const notesRepo = options.notesRepo ?? getNotesRepository();
  const quizzesRepo = options.quizzesRepo ?? getQuizzesRepository();
  const schoolRepo = options.schoolRepo ?? getSchoolRepository();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const jsonParser = express.json({ limit: '2mb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/uploads/local/')) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });

  // CSRF / Origin protection for all state-changing API routes
  app.use('/api', verifyCsrfOrigin(config.appUrl));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      backendMode: config.backendMode,
      supabaseConfigured: config.backendMode === 'supabase',
      geminiConfigured: Boolean(config.geminiApiKey && config.geminiApiKey !== 'MY_GEMINI_API_KEY'),
      dailyNoteQuota: config.dailyNoteQuota,
      dailyQuizQuota: config.dailyQuizQuota,
    });
  });

  app.use(
    '/api',
    createAuthRouter(repo, config, {
      workspaceRepo,
      notesRepo,
      quizzesRepo,
      schoolRepo,
      ...options.authDeps,
    })
  );
  app.use('/api', createUploadsRouter(repo, workspaceRepo));
  app.use('/api', createFormattingRouter(repo, workspaceRepo));
  app.use('/api', createNotesRouter(repo, workspaceRepo, notesRepo, config, options.notesDeps));
  app.use(
    '/api',
    createQuizzesRouter(repo, notesRepo, quizzesRepo, config, options.quizzesDeps)
  );
  app.use(
    '/api',
    createSchoolRouter(repo, schoolRepo, config, {
      ...options.schoolDeps,
      notesRepo: options.schoolDeps?.notesRepo ?? notesRepo,
    })
  );
  app.use('/api', createAdminRouter(repo, notesRepo, quizzesRepo, config));

  // Explicit 404 for unknown API paths so SPA fallback never masks API errors
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof DatabaseConfigurationError) {
      if (config.nodeEnv !== 'test') {
        console.error('[supabase config error]', err.message);
      }
      res.status(err.statusCode).json({ error: err.message });
      return;
    }

    const errObj = err as { status?: number; statusCode?: number; type?: string } | null;
    if (errObj?.type === 'entity.parse.failed' || errObj?.status === 400 || errObj?.statusCode === 400) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413 || errObj?.statusCode === 413) {
      res.status(413).json({ error: 'Request payload is too large.' });
      return;
    }

    const rawMessage = err instanceof Error ? err.message : 'Unexpected server error';
    if (config.nodeEnv !== 'test') {
      const safeLogMessage = redactSensitiveText(rawMessage, [
        config.canvasTokenEncryptionKey,
        config.geminiApiKey,
        config.supabaseServiceRoleKey,
        config.canvasOauthClientSecret,
      ]);
      console.error('[server error]', safeLogMessage);
    }
    res.status(500).json({ error: 'An internal server error occurred. Please try again.' });
  });

  return app;
}
