import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  AccountCleanupIncompleteError,
  executeAccountDeletion,
} from '../auth/accountDeletion';
import {
  generateRecoveryKey,
  generateSessionToken,
  hashPassword,
  hashRecoveryKey,
  hashSessionToken,
  simulatePasswordVerify,
  verifyPassword,
  verifyRecoveryKey,
} from '../auth/crypto';
import { issueAdminSession, verifyAdminPassword } from '../auth/adminAuth';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import {
  getNotesRepository,
  getQuizzesRepository,
  getSchoolRepository,
  getWorkspaceRepository,
} from '../db';
import type { NotesRepository } from '../db/notesRepo';
import type { QuizzesRepository } from '../db/quizzesRepo';
import type { SchoolRepository } from '../db/schoolRepo';
import { ConflictError, type AuthRepository } from '../db/types';
import type { WorkspaceRepository } from '../db/workspaceRepo';
import type { ServerConfig } from '../env';
import {
  clearSessionCookie,
  createRequireAuth,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../middleware/auth';
import {
  deleteAccountSchema,
  loginSchema,
  recoverPasswordSchema,
  registerSchema,
  rotateRecoveryKeySchema,
  updateThemeSchema,
} from '../../shared/schemas';

function getClientKey(req: Request, suffix: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip =
    (typeof rawForwarded === 'string' ? rawForwarded.split(',')[0].trim() : '') ||
    req.ip ||
    'unknown';
  return `${ip}:${suffix}`;
}

export interface AuthRouterDeps {
  workspaceRepo?: WorkspaceRepository;
  notesRepo?: NotesRepository;
  quizzesRepo?: QuizzesRepository;
  schoolRepo?: SchoolRepository;
  deletionMaxAttempts?: number;
  deletionRetryDelayMs?: number;
}

export function createAuthRouter(
  repo: AuthRepository,
  config: ServerConfig,
  deps: AuthRouterDeps = {}
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(repo, config.appUrl);

  const registerLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
  const loginLimiter = new SlidingWindowRateLimiter(15, 15 * 60 * 1000);
  const recoverLimiter = new SlidingWindowRateLimiter(8, 15 * 60 * 1000);
  const rotateLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(5, 15 * 60 * 1000));
  const deleteLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(5, 15 * 60 * 1000));

  const sessionExpiryIso = () =>
    new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();

  router.post('/auth/register', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = registerLimiter.check(getClientKey(req, 'register'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many registration attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid registration details.',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { username, password, theme } = parsed.data;
      if (username === config.adminUsername) {
        res.status(409).json({
          error: 'Could not complete registration with that username. Please choose a different username.',
        });
        return;
      }

      const passwordHash = await hashPassword(password);
      const recoveryKey = generateRecoveryKey();
      const recoveryKeyHash = await hashRecoveryKey(recoveryKey);

      const { user, profile } = await repo.createUserWithProfile({
        username,
        passwordHash,
        recoveryKeyHash,
        theme,
      });

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = sessionExpiryIso();
      await repo.createSession({ userId: user.id, tokenHash, expiresAt });

      setSessionCookie(res, req, rawToken, expiresAt, config.appUrl);
      res.status(201).json({
        user,
        profile,
        recoveryKey,
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        res.status(409).json({
          error: 'Could not complete registration with that username. Please choose a different username.',
        });
        return;
      }
      next(error);
    }
  });

  router.post('/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = loginLimiter.check(getClientKey(req, 'login'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many sign-in attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const { username, password } = parsed.data;
      if (username === config.adminUsername) {
        const verified = await verifyAdminPassword(config, repo, username, password);
        if (verified.needsSetup) {
          res.status(409).json({
            error: 'Admin password is not configured yet. Open /admin to initialize it first.',
            needsSetup: true,
          });
          return;
        }
        if (!verified.valid) {
          res.status(401).json({ error: 'Invalid username or password.' });
          return;
        }
        await issueAdminSession(req, res, repo, config);
        res.json({
          isAdmin: true,
          admin: { username: config.adminUsername },
        });
        return;
      }

      const user = await repo.findUserByUsername(username);
      if (!user || user.deletionStatus !== 'active') {
        await simulatePasswordVerify(password);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const profile = (await repo.getProfile(user.id)) ?? {
        userId: user.id,
        theme: 'light' as const,
        updatedAt: user.createdAt,
      };

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = sessionExpiryIso();
      await repo.createSession({ userId: user.id, tokenHash, expiresAt });

      setSessionCookie(res, req, rawToken, expiresAt, config.appUrl);
      res.json({
        user: {
          id: user.id,
          username: user.username,
          createdAt: user.createdAt,
        },
        profile,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/logout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (rawToken) {
        await repo.revokeSessionByTokenHash(hashSessionToken(rawToken));
      }
      clearSessionCookie(res, req, config.appUrl);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/auth/session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (!rawToken) {
        res.json({ authenticated: false, user: null, profile: null });
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const found = await repo.findActiveSessionWithUser(tokenHash);
      if (!found) {
        clearSessionCookie(res, req, config.appUrl);
        res.json({ authenticated: false, user: null, profile: null });
        return;
      }

      void repo.touchSession(found.session.id).catch(() => {});
      res.json({
        authenticated: true,
        user: found.user,
        profile: found.profile,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({
      user: req.auth!.user,
      profile: req.auth!.profile,
    });
  });

  router.post('/auth/recover', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = recoverLimiter.check(getClientKey(req, 'recover'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many recovery attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = recoverPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid recovery details.',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { username, recoveryKey, newPassword } = parsed.data;
      const user = await repo.findUserByUsername(username);
      if (!user || user.deletionStatus !== 'active') {
        await simulatePasswordVerify(recoveryKey);
        res.status(401).json({ error: 'Invalid username or recovery key.' });
        return;
      }

      const keyValid = await verifyRecoveryKey(recoveryKey, user.recoveryKeyHash);
      if (!keyValid) {
        res.status(401).json({ error: 'Invalid username or recovery key.' });
        return;
      }

      const nextPasswordHash = await hashPassword(newPassword);
      const nextRecoveryKey = generateRecoveryKey();
      const nextRecoveryKeyHash = await hashRecoveryKey(nextRecoveryKey);

      await repo.updatePasswordAndRecoveryKey({
        userId: user.id,
        passwordHash: nextPasswordHash,
        recoveryKeyHash: nextRecoveryKeyHash,
      });

      // Revoke every existing session on credential reset
      await repo.revokeAllUserSessions(user.id);
      clearSessionCookie(res, req, config.appUrl);

      res.json({
        recovered: true,
        newRecoveryKey: nextRecoveryKey,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/auth/rotate-recovery-key',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rate = rotateLimiter.check(getClientKey(req, `rotate-key:${userId}`));
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many recovery key requests. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        const parsed = rotateRecoveryKeySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Current password is required.',
          });
          return;
        }

        const user = await repo.findUserById(userId);
        if (!user || user.deletionStatus !== 'active') {
          clearSessionCookie(res, req, config.appUrl);
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const valid = await verifyPassword(parsed.data.password, user.passwordHash);
        if (!valid) {
          res.status(401).json({ error: 'Current password is incorrect.' });
          return;
        }

        const newRecoveryKey = generateRecoveryKey();
        const recoveryKeyHash = await hashRecoveryKey(newRecoveryKey);
        await repo.updateRecoveryKeyHash({ userId: user.id, recoveryKeyHash });

        res.json({
          rotated: true,
          newRecoveryKey,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/auth/delete-account',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rate = deleteLimiter.check(getClientKey(req, `delete-account:${userId}`));
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many account deletion attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        const parsed = deleteAccountSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error:
              parsed.error.issues[0]?.message ??
              'Invalid account deletion confirmation details.',
            fieldErrors: parsed.error.flatten().fieldErrors,
          });
          return;
        }

        const user = await repo.findUserById(userId);
        if (!user || user.deletionStatus !== 'active') {
          clearSessionCookie(res, req, config.appUrl);
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        if (parsed.data.usernameConfirmation !== user.username) {
          res.status(400).json({
            error: 'Typed username does not match your account username.',
          });
          return;
        }

        const valid = await verifyPassword(parsed.data.password, user.passwordHash);
        if (!valid) {
          res.status(401).json({ error: 'Current password is incorrect.' });
          return;
        }

        const workspaceRepo = deps.workspaceRepo ?? getWorkspaceRepository();
        const notesRepo = deps.notesRepo ?? getNotesRepository();
        const quizzesRepo = deps.quizzesRepo ?? getQuizzesRepository();
        const schoolRepo = deps.schoolRepo ?? getSchoolRepository();

        try {
          await executeAccountDeletion({
            userId: user.id,
            authRepo: repo,
            workspaceRepo,
            notesRepo,
            quizzesRepo,
            schoolRepo,
            maxAttempts: deps.deletionMaxAttempts,
            retryDelayMs: deps.deletionRetryDelayMs,
          });
        } catch (err) {
          if (err instanceof AccountCleanupIncompleteError) {
            clearSessionCookie(res, req, config.appUrl);
            res.status(503).json({
              error: err.message,
              sessionsRevoked: true,
              cleanupIncomplete: true,
            });
            return;
          }
          throw err;
        }

        clearSessionCookie(res, req, config.appUrl);
        res.json({ deleted: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.patch('/profile/theme', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateThemeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid theme selection.' });
        return;
      }

      const profile = await repo.updateTheme(req.auth!.user.id, parsed.data.theme);
      res.json({ profile });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
