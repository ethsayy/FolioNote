import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  adminBootstrapSchema,
  adminLoginSchema,
  adminResetLimitsSchema,
  adminRotatePasswordSchema,
  type AdminUserLimitSummary,
} from '../../shared/schemas';
import {
  getAdminSetupStatus,
  issueAdminSession,
  verifyAdminPassword,
} from '../auth/adminAuth';
import { hashPassword } from '../auth/crypto';
import { resetAllRateLimitsForUser, SlidingWindowRateLimiter } from '../auth/rateLimit';
import type { NotesRepository } from '../db/notesRepo';
import type { QuizzesRepository } from '../db/quizzesRepo';
import type { AuthRepository } from '../db/types';
import type { ServerConfig } from '../env';
import {
  ADMIN_SESSION_COOKIE_NAME,
  clearAdminSessionCookie,
  createRequireAdmin,
  parseCookies,
  resolveAdminSession,
} from '../middleware/auth';
import { hashSessionToken } from '../auth/crypto';

function getClientIpKey(req: Request, suffix: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip =
    (typeof rawForwarded === 'string' ? rawForwarded.split(',')[0].trim() : '') ||
    req.ip ||
    'unknown';
  return `${ip}:${suffix}`;
}

export function createAdminRouter(
  repo: AuthRepository,
  notesRepo: NotesRepository,
  quizzesRepo: QuizzesRepository,
  config: ServerConfig
): Router {
  const router = Router();
  const requireAdmin = createRequireAdmin(repo, config);
  const adminLoginLimiter = new SlidingWindowRateLimiter(12, 15 * 60 * 1000);
  const adminBootstrapLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);

  async function buildUserSummary(user: {
    id: string;
    username: string;
    deletionStatus: 'active' | 'pending_deletion';
    createdAt: string;
  }): Promise<AdminUserLimitSummary> {
    const [noteQuota, totalActiveNoteUsage, quizQuota, totalActiveQuizUsage] =
      await Promise.all([
        notesRepo.getQuotaStatus(user.id, config.dailyNoteQuota),
        notesRepo.getTotalActiveNoteUsageCount(user.id),
        quizzesRepo.getQuizQuotaStatus(user.id, config.dailyQuizQuota),
        quizzesRepo.getTotalActiveQuizUsageCount(user.id),
      ]);

    return {
      id: user.id,
      username: user.username,
      deletionStatus: user.deletionStatus,
      createdAt: user.createdAt,
      noteQuota,
      totalActiveNoteUsage,
      quizQuota,
      totalActiveQuizUsage,
    };
  }

  router.get('/admin/session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const [session, setupStatus] = await Promise.all([
        resolveAdminSession(req, repo, config),
        getAdminSetupStatus(repo, config),
      ]);

      if (!session) {
        const cookies = parseCookies(req.headers.cookie);
        if (cookies[ADMIN_SESSION_COOKIE_NAME]) {
          clearAdminSessionCookie(res, req, config.appUrl);
        }
      }

      res.json({
        authenticated: Boolean(session),
        admin: session ? { username: session.username } : null,
        needsSetup: setupStatus.needsSetup,
        envPasswordConfigured: setupStatus.envPasswordConfigured,
        adminUsername: config.adminUsername,
        quotas: {
          dailyNoteQuota: config.dailyNoteQuota,
          dailyQuizQuota: config.dailyQuizQuota,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/bootstrap', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = adminBootstrapLimiter.check(getClientIpKey(req, 'admin-bootstrap'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many setup attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const setupStatus = await getAdminSetupStatus(repo, config);
      if (!setupStatus.needsSetup) {
        res.status(409).json({
          error: 'The admin account already has a password configured. Sign in instead.',
        });
        return;
      }

      const parsed = adminBootstrapSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid admin password.',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      const claimed = await repo.bootstrapAdminCredential({
        username: config.adminUsername,
        passwordHash,
      });

      if (!claimed) {
        res.status(409).json({
          error: 'The admin account has already been initialized. Sign in instead.',
        });
        return;
      }

      await issueAdminSession(req, res, repo, config);
      res.status(201).json({
        initialized: true,
        admin: { username: config.adminUsername },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = adminLoginLimiter.check(getClientIpKey(req, 'admin-login'));
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json({
          error: `Too many admin sign-in attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        });
        return;
      }

      const parsed = adminLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const { username, password } = parsed.data;
      const verified = await verifyAdminPassword(config, repo, username, password);
      if (verified.needsSetup) {
        res.status(409).json({
          error: 'Admin password has not been set yet. Initialize the admin account first.',
          needsSetup: true,
        });
        return;
      }

      if (!verified.valid) {
        res.status(401).json({ error: 'Invalid admin credentials.' });
        return;
      }

      await issueAdminSession(req, res, repo, config);
      res.json({
        authenticated: true,
        admin: { username: config.adminUsername },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/logout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const rawToken = cookies[ADMIN_SESSION_COOKIE_NAME];
      if (rawToken && !rawToken.startsWith('stateless.')) {
        await repo.revokeAdminSessionByTokenHash(hashSessionToken(rawToken));
      }
      clearAdminSessionCookie(res, req, config.appUrl);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/admin/rotate-password',
    requireAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (config.adminPassword) {
          res.status(409).json({
            error:
              'Admin password is currently managed by the ADMIN_PASSWORD environment variable. Update it in Secrets or unset it to manage via database.',
          });
          return;
        }

        const parsed = adminRotatePasswordSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid password update details.',
            fieldErrors: parsed.error.flatten().fieldErrors,
          });
          return;
        }

        const check = await verifyAdminPassword(
          config,
          repo,
          config.adminUsername,
          parsed.data.currentPassword
        );
        if (!check.valid) {
          res.status(401).json({ error: 'Current admin password is incorrect.' });
          return;
        }

        const nextHash = await hashPassword(parsed.data.newPassword);
        await repo.updateAdminPasswordHash({
          username: config.adminUsername,
          passwordHash: nextHash,
        });
        await repo.revokeAllAdminSessions(config.adminUsername);
        await issueAdminSession(req, res, repo, config);

        res.json({
          rotated: true,
          admin: { username: config.adminUsername },
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get('/admin/users', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const users = await repo.listUsersForAdmin(search);
      const summaries = await Promise.all(users.map((user) => buildUserSummary(user)));
      res.json({ users: summaries });
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/admin/users/:username/limits',
    requireAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const username = String(req.params.username ?? '')
          .trim()
          .toLowerCase();
        if (!username) {
          res.status(400).json({ error: 'Username is required.' });
          return;
        }

        const user = await repo.findUserByUsername(username);
        if (!user) {
          res.status(404).json({ error: `User "${username}" was not found.` });
          return;
        }

        const summary = await buildUserSummary({
          id: user.id,
          username: user.username,
          deletionStatus: user.deletionStatus,
          createdAt: user.createdAt,
        });
        res.json({ user: summary });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/admin/limits/reset',
    requireAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = adminResetLimitsSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid limit reset request.',
          });
          return;
        }

        const { username, target } = parsed.data;
        const user = await repo.findUserByUsername(username);
        if (!user) {
          res.status(404).json({ error: `User "${username}" was not found.` });
          return;
        }

        let releasedNoteCount = 0;
        let releasedQuizCount = 0;
        let clearedRateLimitBuckets = 0;

        if (target === 'notes' || target === 'all') {
          const resNotes = await notesRepo.resetUserNoteLimits(user.id);
          releasedNoteCount = resNotes.releasedCount;
        }

        if (target === 'quizzes' || target === 'all') {
          const resQuizzes = await quizzesRepo.resetUserQuizLimits(user.id);
          releasedQuizCount = resQuizzes.releasedCount;
        }

        if (target === 'rate_limits' || target === 'all') {
          clearedRateLimitBuckets = resetAllRateLimitsForUser(user.id);
        }

        const summary = await buildUserSummary({
          id: user.id,
          username: user.username,
          deletionStatus: user.deletionStatus,
          createdAt: user.createdAt,
        });

        res.json({
          reset: true,
          target,
          username: user.username,
          releasedNoteCount,
          releasedQuizCount,
          clearedRateLimitBuckets,
          user: summary,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
