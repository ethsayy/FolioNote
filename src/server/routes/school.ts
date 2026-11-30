import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  canvasManualConnectSchema,
  disconnectSchoolSchema,
  linkCourseNoteGroupSchema,
  requestAssignmentEstimateSchema,
  schoolAiPreferencesSchema,
  studentEstimateOverrideSchema,
  triggerSchoolSyncSchema,
  type SchoolConnectionCapabilities,
} from '../../shared/schemas';
import {
  filterAndSortSchoolAssignments,
  selectHomeIncompleteAssignments,
  selectUpcomingCourseAssignments,
} from '../../shared/schoolFormatters';
import {
  estimateAssignmentWithGemini,
  type EstimateAssignmentFn,
} from '../ai/assignmentEstimator';
import { GeminiConfigurationError, GeminiUpstreamError } from '../ai/geminiClient';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import { getNotesRepository } from '../db';
import type { NotesRepository } from '../db/notesRepo';
import {
  SchoolNotFoundError,
  type PublicLmsConnection,
  type SchoolRepository,
} from '../db/schoolRepo';
import type { AuthRepository } from '../db/types';
import type { ServerConfig } from '../env';
import type { LmsProvider } from '../lms/contracts/LmsProvider';
import { LmsProviderError } from '../lms/contracts/LmsProvider';
import { CanvasProvider } from '../lms/providers/canvas/CanvasProvider';
import type { FetchLike, SleepFn } from '../lms/providers/canvas/canvasHttpClient';
import {
  CanvasUrlValidationError,
  type DnsLookupFn,
  validateCanvasBaseUrl,
} from '../lms/security/canvasUrlValidator';
import {
  TokenEncryptionError,
  decryptSecret,
  encryptSecret,
  isEncryptionKeyConfigured,
  parseEncryptionKey,
} from '../lms/security/tokenEncryption';
import { SyncAlreadyRunningError, syncSchoolConnection } from '../lms/syncService';
import { createRequireAuth } from '../middleware/auth';

const connectRateLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(10, 15 * 60_000));
const syncRateLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(10, 5 * 60_000));
const disconnectRateLimiter = registerUserRateLimiter(
  new SlidingWindowRateLimiter(10, 15 * 60_000)
);
const aiEstimateRateLimiter = registerUserRateLimiter(
  new SlidingWindowRateLimiter(20, 15 * 60_000)
);

export interface SchoolRouterDeps {
  provider?: LmsProvider;
  dnsLookup?: DnsLookupFn;
  fetchFn?: FetchLike;
  sleepFn?: SleepFn;
  notesRepo?: NotesRepository;
  estimateAssignmentFn?: EstimateAssignmentFn;
}

function getClientKey(req: Request, suffix: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip =
    (typeof rawForwarded === 'string' ? rawForwarded.split(',')[0].trim() : '') ||
    req.ip ||
    'unknown';
  return `${ip}:${suffix}`;
}

function sanitizePublicConnection(
  conn: PublicLmsConnection | null
): PublicLmsConnection | null {
  if (!conn) return null;
  return {
    id: conn.id,
    userId: conn.userId,
    provider: conn.provider,
    institutionOrigin: conn.institutionOrigin,
    credentialMode: conn.credentialMode,
    connectionStatus: conn.connectionStatus,
    canvasUserDisplayName: conn.canvasUserDisplayName,
    aiEstimatesEnabled: conn.aiEstimatesEnabled,
    aiDisclosureAcknowledgedAt: conn.aiDisclosureAcknowledgedAt,
    lastSyncStartedAt: conn.lastSyncStartedAt,
    lastSyncCompletedAt: conn.lastSyncCompletedAt,
    lastSyncStatus: conn.lastSyncStatus,
    lastSyncErrorCode: conn.lastSyncErrorCode,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}

function buildCapabilities(config: ServerConfig): SchoolConnectionCapabilities {
  return {
    manualTokenEnabled: config.canvasManualTokenEnabled,
    encryptionConfigured: isEncryptionKeyConfigured(config.canvasTokenEncryptionKey),
    oauthConfigured: config.canvasOauthConfigured,
    allowedHosts: config.canvasAllowedHosts,
  };
}

export function createSchoolRouter(
  authRepo: AuthRepository,
  schoolRepo: SchoolRepository,
  config: ServerConfig,
  deps: SchoolRouterDeps = {}
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authRepo, config.appUrl);

  const provider: LmsProvider =
    deps.provider ??
    new CanvasProvider({
      allowedHosts: config.canvasAllowedHosts,
      dnsLookup: deps.dnsLookup,
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
    });
  const resolveNotesRepo = (): NotesRepository => deps.notesRepo ?? getNotesRepository();
  const runAssignmentEstimate: EstimateAssignmentFn =
    deps.estimateAssignmentFn ?? estimateAssignmentWithGemini;

  router.get(
    '/school/connection',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rawConnection = await schoolRepo.getConnectionForUser(userId, 'canvas');
        const connection = sanitizePublicConnection(rawConnection);
        const latestSyncRun = connection
          ? await schoolRepo.getLatestSyncRunForUser(userId, connection.id)
          : null;

        res.json({
          connection,
          latestSyncRun,
          capabilities: buildCapabilities(config),
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/school/canvas/connect',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!config.canvasManualTokenEnabled) {
          res.status(403).json({
            error:
              'Manual Canvas token connection is disabled on this server. Production Canvas integration requires institution-approved OAuth.',
            code: 'manual_token_disabled',
          });
          return;
        }

        const userId = req.auth!.user.id;
        const rate = connectRateLimiter.check(getClientKey(req, `school-connect:${userId}`));
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many Canvas connection attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        const parsed = canvasManualConnectSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid Canvas connection details.',
            fieldErrors: parsed.error.flatten().fieldErrors,
          });
          return;
        }

        try {
          parseEncryptionKey(config.canvasTokenEncryptionKey);
        } catch (err) {
          if (err instanceof TokenEncryptionError) {
            res.status(503).json({
              error: 'Canvas credential encryption is not configured on this server.',
            });
            return;
          }
          throw err;
        }

        let institutionOrigin: string;
        try {
          const validatedOrigin = await validateCanvasBaseUrl(parsed.data.institutionUrl, {
            allowedHosts: config.canvasAllowedHosts,
            resolveDns: deps.dnsLookup,
          });
          institutionOrigin = validatedOrigin.institutionOrigin;
        } catch (err) {
          if (err instanceof CanvasUrlValidationError) {
            res.status(400).json({
              error: err.message,
              code: err.code,
            });
            return;
          }
          throw err;
        }

        const rawToken = parsed.data.accessToken;
        let checkResult;
        try {
          checkResult = await provider.verifyConnection({
            connectionId: 'pending-verification',
            institutionOrigin,
            accessToken: rawToken,
          });
        } catch (err) {
          if (err instanceof LmsProviderError) {
            if (err.kind === 'unauthorized') {
              res.status(401).json({
                error:
                  'Canvas rejected those credentials. Verify your personal access token and try again.',
              });
              return;
            }
            if (err.kind === 'forbidden') {
              res.status(403).json({
                error: 'Canvas denied account access for this token.',
              });
              return;
            }
            if (err.kind === 'rate_limited') {
              if (err.retryAfterSeconds !== null) {
                res.setHeader('Retry-After', String(err.retryAfterSeconds));
              }
              res.status(429).json({
                error: err.message,
              });
              return;
            }
            if (err.kind === 'ssrf_blocked') {
              res.status(400).json({ error: err.message });
              return;
            }
            if (err.kind === 'timeout') {
              res.status(504).json({
                error:
                  'Your Canvas server took too long to verify your token. Confirm your school Canvas URL is reachable and try again.',
              });
              return;
            }
            res.status(502).json({ error: err.message });
            return;
          }
          throw err;
        }

        const encrypted = encryptSecret(rawToken, config.canvasTokenEncryptionKey, 'v1');
        const savedConnection = await schoolRepo.upsertConnection({
          userId,
          provider: 'canvas',
          institutionOrigin: checkResult.institutionOrigin,
          credentialMode: 'manual_dev',
          tokenCiphertext: encrypted.ciphertext,
          tokenIv: encrypted.iv,
          tokenAuthTag: encrypted.authTag,
          encryptionKeyVersion: encrypted.keyVersion,
          connectionStatus: 'connected',
          canvasUserDisplayName: checkResult.displayName,
        });

        let syncRun = null;
        let finalConnection = sanitizePublicConnection(savedConnection);

        if (parsed.data.runInitialSync) {
          const withSecret = await schoolRepo.getConnectionWithSecretForUser(userId, 'canvas');
          if (withSecret) {
            const syncResult = await syncSchoolConnection({
              schoolRepo,
              provider,
              connection: withSecret,
              encryptionKey: config.canvasTokenEncryptionKey,
            });
            finalConnection = sanitizePublicConnection(syncResult.connection);
            syncRun = syncResult.syncRun;
          }
        }

        res.status(201).json({
          connected: true,
          connection: finalConnection,
          syncRun,
          capabilities: buildCapabilities(config),
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/school/sync',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rate = syncRateLimiter.check(getClientKey(req, `school-sync:${userId}`));
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many Canvas refresh requests. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        try {
          parseEncryptionKey(config.canvasTokenEncryptionKey);
        } catch (err) {
          if (err instanceof TokenEncryptionError) {
            res.status(503).json({
              error: 'Canvas credential encryption is not configured on this server.',
            });
            return;
          }
          throw err;
        }

        const parsedSyncBody = triggerSchoolSyncSchema.safeParse(req.body ?? {});
        if (!parsedSyncBody.success) {
          res.status(400).json({
            error: parsedSyncBody.error.issues[0]?.message ?? 'Invalid sync options.',
          });
          return;
        }

        const connection = await schoolRepo.getConnectionWithSecretForUser(userId, 'canvas');
        if (!connection || connection.connectionStatus === 'disconnected') {
          res.status(404).json({
            error: 'No active Canvas connection found. Connect your Canvas account first.',
          });
          return;
        }

        let result;
        try {
          result = await syncSchoolConnection({
            schoolRepo,
            provider,
            connection,
            encryptionKey: config.canvasTokenEncryptionKey,
            scope: parsedSyncBody.data.scope,
          });
        } catch (err) {
          if (err instanceof SyncAlreadyRunningError) {
            res.status(409).json({ error: err.message });
            return;
          }
          if (err instanceof LmsProviderError && err.kind === 'unauthorized') {
            res.status(401).json({ error: err.message });
            return;
          }
          throw err;
        }

        const safeConnection = sanitizePublicConnection(result.connection);
        if (result.failureError) {
          if (result.failureError.retryAfterSeconds !== null) {
            res.setHeader('Retry-After', String(result.failureError.retryAfterSeconds));
          }
          res.status(result.failureError.statusCode).json({
            error: result.failureError.message,
            connection: safeConnection,
            syncRun: result.syncRun,
          });
          return;
        }

        res.json({
          connection: safeConnection,
          syncRun: result.syncRun,
          coalesced: result.coalesced,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    '/school/connection',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rate = disconnectRateLimiter.check(
          getClientKey(req, `school-disconnect:${userId}`)
        );
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many disconnect requests. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        const rawBody =
          req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0
            ? req.body
            : {
                purgeCache:
                  req.query.purgeCache === 'false' ? false : true,
              };

        const parsed = disconnectSchoolSchema.safeParse(rawBody);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid disconnect request.',
          });
          return;
        }

        const outcome = await schoolRepo.disconnectConnection({
          userId,
          provider: 'canvas',
          purgeCache: parsed.data.purgeCache,
        });

        res.json(outcome);
      } catch (error) {
        next(error);
      }
    }
  );

  const uuidParamSchema = z.string().uuid();

  function sanitizeAttachmentFilename(rawName: string): string {
    const cleaned = rawName
      .replace(/[\u0000-\u001f\u007f"\\/\r\n]+/g, '_')
      .trim();
    return cleaned.slice(0, 180) || 'canvas-file';
  }

  router.get(
    '/school/dashboard',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rawConnection = await schoolRepo.getConnectionForUser(userId, 'canvas');
        const connection = sanitizePublicConnection(rawConnection);
        const latestSyncRun = connection
          ? await schoolRepo.getLatestSyncRunForUser(userId, connection.id)
          : null;

        const [courses, assignments, recentCourses] = await Promise.all([
          schoolRepo.listCoursesForUser(userId),
          schoolRepo.listAssignmentsForUser(userId, { includeRemoved: false }),
          schoolRepo.listRecentlyVisitedCourses(userId, 3),
        ]);

        const accessibleCourseIds = new Set(courses.map((c) => c.id));
        const accessibleAssignments = assignments.filter((a) =>
          accessibleCourseIds.has(a.courseId)
        );
        const homeAssignments = selectHomeIncompleteAssignments(accessibleAssignments);

        res.json({
          connection,
          latestSyncRun,
          capabilities: buildCapabilities(config),
          totalCourses: courses.length,
          homeAssignments,
          recentCourses,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/school/courses',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rawConnection = await schoolRepo.getConnectionForUser(userId, 'canvas');
        const connection = sanitizePublicConnection(rawConnection);
        const latestSyncRun = connection
          ? await schoolRepo.getLatestSyncRunForUser(userId, connection.id)
          : null;

        const [courses, assignments, groupLinks] = await Promise.all([
          schoolRepo.listCoursesForUser(userId),
          schoolRepo.listAssignmentsForUser(userId, { includeRemoved: false }),
          schoolRepo.listAllCourseGroupLinksForUser(userId),
        ]);

        const assignmentsByCourse = new Map<string, typeof assignments>();
        for (const item of assignments) {
          const list = assignmentsByCourse.get(item.courseId) ?? [];
          list.push(item);
          assignmentsByCourse.set(item.courseId, list);
        }

        const linkedGroupsCountByCourse = new Map<string, number>();
        for (const link of groupLinks) {
          linkedGroupsCountByCourse.set(
            link.courseId,
            (linkedGroupsCountByCourse.get(link.courseId) ?? 0) + 1
          );
        }

        const nowMs = Date.now();
        const items = courses.map((course) => {
          const courseAssignments = assignmentsByCourse.get(course.id) ?? [];
          const upcomingAssignments = selectUpcomingCourseAssignments(
            courseAssignments,
            nowMs,
            2
          );
          const incompleteCount = courseAssignments.filter((a) => !a.isCompleted).length;
          return {
            course,
            upcomingAssignments,
            totalAssignmentsCount: courseAssignments.length,
            incompleteAssignmentsCount: incompleteCount,
            linkedGroupsCount: linkedGroupsCountByCourse.get(course.id) ?? 0,
          };
        });

        res.json({
          connection,
          latestSyncRun,
          capabilities: buildCapabilities(config),
          courses: items,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/school/courses/:courseId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.courseId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid course identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const course = await schoolRepo.getCourseByIdForUser(parsedId.data, userId);
        if (!course) {
          res.status(404).json({ error: 'Course not found.' });
          return;
        }

        res.json({ course });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/school/courses/:courseId/materials',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.courseId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid course identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const [bundle, rawConnection] = await Promise.all([
          schoolRepo.getCourseMaterialsForUser(parsedId.data, userId),
          schoolRepo.getConnectionForUser(userId, 'canvas'),
        ]);

        if (!bundle) {
          res.status(404).json({ error: 'Course not found.' });
          return;
        }

        const connection = sanitizePublicConnection(rawConnection);
        const latestSyncRun = connection
          ? await schoolRepo.getLatestSyncRunForUser(userId, connection.id)
          : null;

        res.json({
          ...bundle,
          connection,
          latestSyncRun,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/school/courses/:courseId/visit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.courseId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid course identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const course = await schoolRepo.getCourseByIdForUser(parsedId.data, userId);
        if (!course) {
          res.status(404).json({ error: 'Course not found.' });
          return;
        }

        await schoolRepo.recordCourseVisit({ userId, courseId: course.id });
        res.json({ recorded: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/school/courses/:courseId/files/:fileId/download',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedCourseId = uuidParamSchema.safeParse(req.params.courseId);
        const parsedFileId = uuidParamSchema.safeParse(req.params.fileId);
        if (!parsedCourseId.success || !parsedFileId.success) {
          res.status(400).json({ error: 'Invalid course or file identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const [course, file, connection] = await Promise.all([
          schoolRepo.getCourseByIdForUser(parsedCourseId.data, userId),
          schoolRepo.getFileByIdForUser(parsedFileId.data, userId),
          schoolRepo.getConnectionWithSecretForUser(userId, 'canvas'),
        ]);

        if (!course || !file || file.courseId !== course.id || file.isRemovedUpstream) {
          res.status(404).json({ error: 'File not found.' });
          return;
        }

        if (file.accessState !== 'available') {
          res.status(403).json({
            error: 'This file is locked or hidden by your Canvas course settings.',
          });
          return;
        }

        if (!connection || connection.connectionStatus === 'disconnected') {
          res.status(409).json({
            error: 'Connect your Canvas account before downloading course files.',
          });
          return;
        }

        try {
          parseEncryptionKey(config.canvasTokenEncryptionKey);
        } catch (err) {
          if (err instanceof TokenEncryptionError) {
            res.status(503).json({
              error: 'Canvas credential encryption is not configured on this server.',
            });
            return;
          }
          throw err;
        }

        let accessToken: string;
        try {
          accessToken = decryptSecret(
            {
              ciphertext: connection.tokenCiphertext,
              iv: connection.tokenIv,
              authTag: connection.tokenAuthTag,
              keyVersion: connection.encryptionKeyVersion,
            },
            config.canvasTokenEncryptionKey
          );
        } catch {
          res.status(401).json({
            error: 'Stored Canvas credential could not be verified. Reconnect your account.',
          });
          return;
        }

        let downloaded;
        try {
          downloaded = await provider.fetchFileBytes(
            {
              connectionId: connection.id,
              institutionOrigin: connection.institutionOrigin,
              accessToken,
            },
            course.canvasId,
            file.canvasId
          );
        } catch (err) {
          if (err instanceof LmsProviderError) {
            const status =
              err.kind === 'unauthorized'
                ? 401
                : err.kind === 'forbidden' || err.kind === 'file_unavailable'
                  ? 403
                  : err.kind === 'not_found'
                    ? 404
                    : err.kind === 'file_too_large'
                      ? 413
                      : err.kind === 'rate_limited'
                        ? 429
                        : 502;
            res.status(status).json({ error: err.message });
            return;
          }
          throw err;
        }

        const safeName = sanitizeAttachmentFilename(downloaded.filename || file.displayName);
        res.setHeader('Content-Type', downloaded.contentType || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('Content-Security-Policy', 'sandbox');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(downloaded.data);
      } catch (error) {
        next(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // Phase 6: Assignments & Hybrid AI Workload Estimates
  // -------------------------------------------------------------------------

  router.get(
    '/school/assignments',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const rawConnection = await schoolRepo.getConnectionForUser(userId, 'canvas');
        const connection = sanitizePublicConnection(rawConnection);
        const latestSyncRun = connection
          ? await schoolRepo.getLatestSyncRunForUser(userId, connection.id)
          : null;

        const [courses, assignments] = await Promise.all([
          schoolRepo.listCoursesForUser(userId),
          schoolRepo.listAssignmentsForUser(userId, { includeRemoved: false }),
        ]);

        const accessibleCourseIds = new Set(courses.map((c) => c.id));
        const accessibleAssignments = filterAndSortSchoolAssignments(
          assignments.filter((a) => accessibleCourseIds.has(a.courseId)),
          { sortBy: 'due_date', sortDir: 'asc' }
        );

        res.json({
          connection,
          latestSyncRun,
          capabilities: buildCapabilities(config),
          courses,
          assignments: accessibleAssignments,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.patch(
    '/school/ai-preferences',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = schoolAiPreferencesSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid AI preferences payload.',
          });
          return;
        }

        const userId = req.auth!.user.id;
        const existing = await schoolRepo.getConnectionForUser(userId, 'canvas');
        if (!existing) {
          res.status(404).json({
            error: 'Connect your Canvas account before updating School AI preferences.',
          });
          return;
        }

        if (parsed.data.aiEstimatesEnabled && !parsed.data.acknowledgeDisclosure && !existing.aiDisclosureAcknowledgedAt) {
          res.status(400).json({
            error: 'Acknowledge the AI privacy disclosure before enabling AI assignment estimates.',
            code: 'ai_disclosure_required',
          });
          return;
        }

        const updated = await schoolRepo.updateAiPreferences({
          userId,
          provider: 'canvas',
          aiEstimatesEnabled: parsed.data.aiEstimatesEnabled,
          ...(parsed.data.acknowledgeDisclosure
            ? {
                aiDisclosureAcknowledgedAt:
                  existing.aiDisclosureAcknowledgedAt ?? new Date().toISOString(),
              }
            : {}),
        });

        res.json({
          connection: sanitizePublicConnection(updated),
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/school/assignments/:assignmentId/estimate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.assignmentId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid assignment identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const rate = aiEstimateRateLimiter.check(
          getClientKey(req, `school-ai-estimate:${userId}`)
        );
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSeconds));
          res.status(429).json({
            error: `Too many AI estimate requests. Try again in ${rate.retryAfterSeconds} seconds.`,
          });
          return;
        }

        const parsedBody = requestAssignmentEstimateSchema.safeParse(req.body ?? {});
        if (!parsedBody.success) {
          res.status(400).json({
            error: parsedBody.error.issues[0]?.message ?? 'Invalid estimate request.',
          });
          return;
        }

        const [assignment, initialConnection] = await Promise.all([
          schoolRepo.getAssignmentByIdForUser(parsedId.data, userId),
          schoolRepo.getConnectionForUser(userId, 'canvas'),
        ]);

        if (!assignment) {
          res.status(404).json({ error: 'Assignment not found.' });
          return;
        }

        if (!initialConnection || initialConnection.connectionStatus === 'disconnected') {
          res.status(409).json({
            error: 'Connect your Canvas account before generating AI assignment estimates.',
          });
          return;
        }

        let activeConnection = initialConnection;
        if (parsedBody.data.acknowledgeDisclosure === true && !activeConnection.aiDisclosureAcknowledgedAt) {
          const updatedConn = await schoolRepo.updateAiPreferences({
            userId,
            provider: 'canvas',
            aiEstimatesEnabled: true,
            aiDisclosureAcknowledgedAt: new Date().toISOString(),
          });
          if (updatedConn) {
            activeConnection = updatedConn;
          }
        }

        if (!activeConnection.aiDisclosureAcknowledgedAt) {
          res.status(403).json({
            error: 'Review and accept the AI privacy notice before generating assignment estimates.',
            code: 'ai_disclosure_required',
          });
          return;
        }

        if (!activeConnection.aiEstimatesEnabled) {
          res.status(403).json({
            error: 'AI assignment estimates are turned off in your School settings.',
            code: 'ai_estimates_disabled',
          });
          return;
        }

        let estimated;
        try {
          estimated = await runAssignmentEstimate({ assignment });
        } catch (err) {
          if (err instanceof GeminiConfigurationError) {
            res.status(503).json({ error: err.message });
            return;
          }
          if (err instanceof GeminiUpstreamError) {
            res.status(err.statusCode).json({ error: err.message });
            return;
          }
          throw err;
        }

        const savedEstimate = await schoolRepo.upsertAiAssignmentEstimate({
          assignmentId: assignment.id,
          userId,
          difficulty: estimated.difficulty,
          minMinutes: estimated.minMinutes,
          maxMinutes: estimated.maxMinutes,
          assignmentType: estimated.assignmentType,
          confidence: estimated.confidence,
          reason: estimated.reason,
          model: estimated.model,
          estimationVersion: estimated.estimationVersion,
        });

        const updatedAssignment = await schoolRepo.getAssignmentByIdForUser(assignment.id, userId);

        res.json({
          assignment: updatedAssignment,
          estimate: savedEstimate,
          connection: sanitizePublicConnection(activeConnection),
        });
      } catch (error) {
        if (error instanceof SchoolNotFoundError) {
          res.status(404).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  router.patch(
    '/school/assignments/:assignmentId/estimate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.assignmentId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid assignment identifier.' });
          return;
        }

        const parsedBody = studentEstimateOverrideSchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({
            error: parsedBody.error.issues[0]?.message ?? 'Invalid workload estimate values.',
          });
          return;
        }

        const userId = req.auth!.user.id;
        const assignment = await schoolRepo.getAssignmentByIdForUser(parsedId.data, userId);
        if (!assignment) {
          res.status(404).json({ error: 'Assignment not found.' });
          return;
        }

        let savedEstimate;
        if ('clearOverride' in parsedBody.data && parsedBody.data.clearOverride === true) {
          savedEstimate = await schoolRepo.clearStudentEstimateOverride({
            assignmentId: assignment.id,
            userId,
          });
        } else if ('difficulty' in parsedBody.data) {
          savedEstimate = await schoolRepo.upsertStudentEstimateOverride({
            assignmentId: assignment.id,
            userId,
            difficulty: parsedBody.data.difficulty,
            minMinutes: parsedBody.data.minMinutes,
            maxMinutes: parsedBody.data.maxMinutes,
          });
        }

        const updatedAssignment = await schoolRepo.getAssignmentByIdForUser(assignment.id, userId);
        res.json({
          assignment: updatedAssignment,
          estimate: savedEstimate ?? null,
        });
      } catch (error) {
        if (error instanceof SchoolNotFoundError) {
          res.status(404).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // Phase 7: Many-to-Many Notes Group <-> Canvas Course Linking
  // -------------------------------------------------------------------------

  router.get(
    '/school/note-groups',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.user.id;
        const notesRepo = resolveNotesRepo();
        const [links, groups] = await Promise.all([
          schoolRepo.listAllCourseGroupLinksForUser(userId),
          notesRepo.listGroups(userId),
        ]);
        res.json({ links, groups });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/school/courses/:courseId/note-groups',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.courseId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid course identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const course = await schoolRepo.getCourseByIdForUser(parsedId.data, userId);
        if (!course) {
          res.status(404).json({ error: 'Course not found.' });
          return;
        }

        const notesRepo = resolveNotesRepo();
        const [linkedGroups, allGroups] = await Promise.all([
          schoolRepo.listLinkedGroupsForCourse(course.id, userId),
          notesRepo.listGroups(userId),
        ]);

        res.json({
          courseId: course.id,
          linkedGroups,
          allGroups,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/school/courses/:courseId/note-groups',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedId = uuidParamSchema.safeParse(req.params.courseId);
        if (!parsedId.success) {
          res.status(400).json({ error: 'Invalid course identifier.' });
          return;
        }

        const parsedBody = linkCourseNoteGroupSchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({
            error: parsedBody.error.issues[0]?.message ?? 'Invalid Notes group identifier.',
          });
          return;
        }

        const userId = req.auth!.user.id;
        const link = await schoolRepo.linkCourseToGroup({
          userId,
          courseId: parsedId.data,
          groupId: parsedBody.data.groupId,
        });
        const linkedGroups = await schoolRepo.listLinkedGroupsForCourse(parsedId.data, userId);

        res.status(201).json({
          link,
          linkedGroups,
        });
      } catch (error) {
        if (error instanceof SchoolNotFoundError) {
          res.status(404).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  router.delete(
    '/school/courses/:courseId/note-groups/:groupId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsedCourseId = uuidParamSchema.safeParse(req.params.courseId);
        const parsedGroupId = uuidParamSchema.safeParse(req.params.groupId);
        if (!parsedCourseId.success || !parsedGroupId.success) {
          res.status(400).json({ error: 'Invalid course or study group identifier.' });
          return;
        }

        const userId = req.auth!.user.id;
        const course = await schoolRepo.getCourseByIdForUser(parsedCourseId.data, userId);
        if (!course) {
          res.status(404).json({ error: 'Course not found.' });
          return;
        }

        const unlinked = await schoolRepo.unlinkCourseFromGroup({
          userId,
          courseId: course.id,
          groupId: parsedGroupId.data,
        });
        const linkedGroups = await schoolRepo.listLinkedGroupsForCourse(course.id, userId);

        res.json({
          unlinked,
          linkedGroups,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

