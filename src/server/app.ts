import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  getAuthRepository,
  getNotesRepository,
  getQuizzesRepository,
  getWorkspaceRepository,
} from './db';
import type { NotesRepository } from './db/notesRepo';
import type { QuizzesRepository } from './db/quizzesRepo';
import { DatabaseConfigurationError } from './db/supabaseError';
import type { AuthRepository } from './db/types';
import type { WorkspaceRepository } from './db/workspaceRepo';
import { getServerConfig, type ServerConfig } from './env';
import { verifyCsrfOrigin } from './middleware/auth';
import { createAuthRouter } from './routes/auth';
import { createFormattingRouter } from './routes/formatting';
import { createNotesRouter, type NotesRouterDeps } from './routes/notes';
import { createQuizzesRouter, type QuizzesRouterDeps } from './routes/quizzes';
import { createUploadsRouter } from './routes/uploads';

export interface CreateAppOptions {
  repo?: AuthRepository;
  workspaceRepo?: WorkspaceRepository;
  notesRepo?: NotesRepository;
  notesDeps?: NotesRouterDeps;
  quizzesRepo?: QuizzesRepository;
  quizzesDeps?: QuizzesRouterDeps;
  config?: ServerConfig;
}

export function createApp(options: CreateAppOptions = {}) {
  const config = options.config ?? getServerConfig();
  const repo = options.repo ?? getAuthRepository();
  const workspaceRepo = options.workspaceRepo ?? getWorkspaceRepository();
  const notesRepo = options.notesRepo ?? getNotesRepository();
  const quizzesRepo = options.quizzesRepo ?? getQuizzesRepository();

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

  app.get('/api/exports/:fileName', (req: Request, res: Response) => {
    const allowed = ['FolioNote_Phases4_to_6.zip', 'folionote_phases4_to_6.bundle', 'folionote_phases4_to_6.patch'];
    const fileName = req.params.fileName;
    if (!allowed.includes(fileName)) {
      res.status(404).json({ error: 'Export package not found.' });
      return;
    }
    const filePath = path.resolve(process.cwd(), 'public/exports', fileName);
    res.download(filePath, fileName);
  });

  app.use('/api', createAuthRouter(repo, config));
  app.use('/api', createUploadsRouter(repo, workspaceRepo));
  app.use('/api', createFormattingRouter(repo, workspaceRepo));
  app.use('/api', createNotesRouter(repo, workspaceRepo, notesRepo, config, options.notesDeps));
  app.use(
    '/api',
    createQuizzesRouter(repo, notesRepo, quizzesRepo, config, options.quizzesDeps)
  );

  // Explicit 404 for unknown API paths so SPA fallback never masks API errors
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseConfigurationError) {
      if (config.nodeEnv !== 'test') {
        console.error('[supabase config error]', err.message);
      }
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (config.nodeEnv !== 'test') {
      console.error('[server error]', message);
    }
    res.status(500).json({ error: 'An internal server error occurred. Please try again.' });
  });

  return app;
}
