import type {
  LmsSyncRunRecord,
  PublicLmsConnection,
  ResourceSyncOutcome,
  SchoolRepository,
  StoredLmsConnectionWithSecret,
  SyncResourceResults,
} from '../db/schoolRepo.ts';
import type { LmsConnectionCredentials, LmsProvider } from './contracts/LmsProvider.ts';
import { LmsProviderError } from './contracts/LmsProvider.ts';
import type {
  LmsAnnouncement,
  LmsAnnouncement as CanonicalAnnouncement,
  LmsModule,
  LmsPage,
  LmsSyllabus,
} from './contracts/canonicalModels.ts';
import {
  type EncryptionKeyInput,
  TokenEncryptionError,
  decryptSecret,
  redactSensitiveText,
} from './security/tokenEncryption.ts';

export class SyncAlreadyRunningError extends Error {
  readonly statusCode = 409;

  constructor(message = 'A Canvas refresh is already running for this connection.') {
    super(message);
    this.name = 'SyncAlreadyRunningError';
  }
}

export type SchoolSyncScope = 'full' | 'core';

export interface SchoolSyncResult {
  connection: PublicLmsConnection;
  syncRun: LmsSyncRunRecord;
  coalesced: boolean;
  failureError?: {
    kind: string;
    statusCode: number;
    retryAfterSeconds: number | null;
    message: string;
  };
}

const STALE_RUNNING_SYNC_MS = 45_000;
const COURSE_SYNC_CONCURRENCY = 3;
const ANNOUNCEMENT_UPSERT_CONCURRENCY = 4;
const DEFAULT_SYNC_BUDGET_MS = 45_000;

const inFlightSyncs = new Map<string, Promise<SchoolSyncResult>>();

function toPublicConnection(stored: StoredLmsConnectionWithSecret): PublicLmsConnection {
  return {
    id: stored.id,
    userId: stored.userId,
    provider: stored.provider,
    institutionOrigin: stored.institutionOrigin,
    credentialMode: stored.credentialMode,
    connectionStatus: stored.connectionStatus,
    canvasUserDisplayName: stored.canvasUserDisplayName,
    aiEstimatesEnabled: stored.aiEstimatesEnabled,
    aiDisclosureAcknowledgedAt: stored.aiDisclosureAcknowledgedAt,
    lastSyncStartedAt: stored.lastSyncStartedAt,
    lastSyncCompletedAt: stored.lastSyncCompletedAt,
    lastSyncStatus: stored.lastSyncStatus,
    lastSyncErrorCode: stored.lastSyncErrorCode,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

function classifyProviderFailure(
  err: unknown,
  secretsToRedact: ReadonlyArray<string>
): {
  outcomeStatus: ResourceSyncOutcome['status'];
  kind: string;
  httpStatus: number;
  retryAfterSeconds: number | null;
  safeMessage: string;
} {
  if (err instanceof LmsProviderError) {
    if (err.kind === 'unauthorized') {
      return {
        outcomeStatus: 'failed',
        kind: 'unauthorized',
        httpStatus: 401,
        retryAfterSeconds: null,
        safeMessage: 'Canvas rejected the stored credential. Please reconnect your account.',
      };
    }
    if (err.kind === 'forbidden') {
      return {
        outcomeStatus: 'permission_denied',
        kind: 'forbidden',
        httpStatus: 403,
        retryAfterSeconds: null,
        safeMessage: 'Canvas denied permission to view this resource.',
      };
    }
    if (err.kind === 'not_found') {
      return {
        outcomeStatus: 'unavailable',
        kind: 'not_found',
        httpStatus: 404,
        retryAfterSeconds: null,
        safeMessage: 'Resource is unavailable or hidden in Canvas.',
      };
    }
    if (err.kind === 'rate_limited') {
      return {
        outcomeStatus: 'failed',
        kind: 'rate_limited',
        httpStatus: 429,
        retryAfterSeconds: err.retryAfterSeconds,
        safeMessage: 'Canvas rate limit reached. Wait briefly and retry refresh.',
      };
    }
    if (err.kind === 'ssrf_blocked') {
      return {
        outcomeStatus: 'failed',
        kind: 'ssrf_blocked',
        httpStatus: 400,
        retryAfterSeconds: null,
        safeMessage: 'Canvas host or response URL failed security validation.',
      };
    }
    if (err.kind === 'timeout') {
      return {
        outcomeStatus: 'failed',
        kind: 'timeout',
        httpStatus: 504,
        retryAfterSeconds: null,
        safeMessage: 'Canvas took too long to respond. Try refreshing again in a moment.',
      };
    }
    return {
      outcomeStatus: 'failed',
      kind: err.kind,
      httpStatus: 502,
      retryAfterSeconds: null,
      safeMessage: redactSensitiveText(err.message, secretsToRedact),
    };
  }

  return {
    outcomeStatus: 'failed',
    kind: 'sync_error',
    httpStatus: 502,
    retryAfterSeconds: null,
    safeMessage: 'Unable to retrieve this Canvas resource right now.',
  };
}

function mergeOutcome(
  current: ResourceSyncOutcome | undefined,
  next: ResourceSyncOutcome
): ResourceSyncOutcome {
  if (!current) return next;
  const totalCount = current.count + next.count;
  if (current.status === next.status) {
    return {
      status: current.status,
      count: totalCount,
      message: current.message ?? next.message,
    };
  }
  if (current.status === 'succeeded' || next.status === 'succeeded') {
    return {
      status: 'partial',
      count: totalCount,
      message: next.message ?? current.message,
    };
  }
  return {
    status: next.status === 'failed' ? 'failed' : current.status,
    count: totalCount,
    message: current.message ?? next.message,
  };
}

async function runWithConcurrency<T>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (index < items.length) {
        const currentIndex = index;
        index += 1;
        await worker(items[currentIndex]);
      }
    })
  );
}

export async function syncSchoolConnection(params: {
  schoolRepo: SchoolRepository;
  provider: LmsProvider;
  connection: StoredLmsConnectionWithSecret;
  encryptionKey: EncryptionKeyInput;
  scope?: SchoolSyncScope;
  budgetMs?: number;
}): Promise<SchoolSyncResult> {
  const {
    schoolRepo,
    provider,
    connection,
    encryptionKey,
    scope = 'full',
    budgetMs = DEFAULT_SYNC_BUDGET_MS,
  } = params;
  const lockKey = `${connection.userId}:${connection.id}`;

  const existingPromise = inFlightSyncs.get(lockKey);
  if (existingPromise) {
    const shared = await existingPromise;
    return {
      ...shared,
      coalesced: true,
    };
  }

  const latestRun = await schoolRepo.getLatestSyncRunForUser(connection.userId, connection.id);
  if (latestRun && latestRun.status === 'running') {
    const startedMs = Date.parse(latestRun.startedAt);
    const isFresh = !Number.isNaN(startedMs) && Date.now() - startedMs < STALE_RUNNING_SYNC_MS;
    if (isFresh && scope !== 'core') {
      throw new SyncAlreadyRunningError();
    }
    // Recover cleanly if a previous serverless invocation was terminated prematurely (e.g., 504)
    await schoolRepo.completeSyncRun({
      runId: latestRun.id,
      userId: connection.userId,
      status: 'failed',
      resourceResults: latestRun.resourceResults,
      safeErrorSummary: 'Previous sync did not finish before starting a new sync.',
    });
  }

  const execute = async (): Promise<SchoolSyncResult> => {
    const startedAt = new Date().toISOString();
    let accessToken: string;

    try {
      accessToken = decryptSecret(
        {
          ciphertext: connection.tokenCiphertext,
          iv: connection.tokenIv,
          authTag: connection.tokenAuthTag,
          keyVersion: connection.encryptionKeyVersion,
        },
        encryptionKey
      );
    } catch (err) {
      const msg =
        err instanceof TokenEncryptionError && err.code === 'missing_key'
          ? 'Canvas credential encryption key is not configured.'
          : 'Stored Canvas credential could not be decrypted. Reconnect your account.';
      throw new LmsProviderError('unauthorized', msg);
    }

    const credentials: LmsConnectionCredentials = {
      connectionId: connection.id,
      institutionOrigin: connection.institutionOrigin,
      accessToken,
    };

    const syncRun = await schoolRepo.createSyncRun({
      connectionId: connection.id,
      userId: connection.userId,
    });

    await schoolRepo.updateConnectionSyncState({
      connectionId: connection.id,
      userId: connection.userId,
      lastSyncStartedAt: startedAt,
      lastSyncStatus: 'running',
      lastSyncErrorCode: null,
    });

    const resourceResults: SyncResourceResults = {};
    let authRevoked = false;
    let firstFatalFailure: SchoolSyncResult['failureError'] | undefined;

    try {
      // 1. Courses (+ inline syllabus bodies)
      let rawCourses;
      try {
        rawCourses = await provider.listCourses(credentials);
      } catch (err) {
        const failure = classifyProviderFailure(err, [accessToken]);
        resourceResults.courses = {
          status: failure.outcomeStatus,
          count: 0,
          message: failure.safeMessage,
        };
        if (failure.kind === 'unauthorized') {
          authRevoked = true;
        }
        firstFatalFailure = {
          kind: failure.kind,
          statusCode: failure.httpStatus,
          retryAfterSeconds: failure.retryAfterSeconds,
          message: failure.safeMessage,
        };
        throw err;
      }

      const syncedAt = new Date().toISOString();
      const syncedCourses = await schoolRepo.upsertCourses({
        connectionId: connection.id,
        userId: connection.userId,
        courses: rawCourses,
        markMissingRemoved: true,
        syncedAt,
      });

      resourceResults.courses = {
        status: 'succeeded',
        count: syncedCourses.length,
      };

      const syllabusPresentCount = rawCourses.filter((c) => Boolean(c.syllabusHtmlSanitized)).length;
      resourceResults.syllabus = {
        status: 'succeeded',
        count: syllabusPresentCount,
      };

      const courseIdByCanvasId = new Map<string, string>();
      const rawCourseByCanvasId = new Map<string, (typeof rawCourses)[number]>();
      for (const course of syncedCourses) {
        courseIdByCanvasId.set(course.canvasId, course.id);
      }
      for (const rawCourse of rawCourses) {
        rawCourseByCanvasId.set(rawCourse.canvasId, rawCourse);
      }

      const modulesByCourseCanvasId = new Map<string, LmsModule[]>();
      const pagesByCourseCanvasId = new Map<string, LmsPage[]>();
      const announcementsByCourseCanvasId = new Map<string, LmsAnnouncement[]>();

      const syncDeadlineMs = Date.now() + Math.max(1_000, budgetMs);

      // 2. Announcements across all synced courses
      if (syncedCourses.length > 0) {
        try {
          const allAnnouncements = await provider.listAnnouncements(
            credentials,
            syncedCourses.map((c) => c.canvasId)
          );
          for (const item of allAnnouncements) {
            const list = announcementsByCourseCanvasId.get(item.courseCanvasId) ?? [];
            list.push(item);
            announcementsByCourseCanvasId.set(item.courseCanvasId, list);
          }
          await runWithConcurrency(syncedCourses, ANNOUNCEMENT_UPSERT_CONCURRENCY, async (course) => {
            const courseAnnouncements = announcementsByCourseCanvasId.get(course.canvasId) ?? [];
            await schoolRepo.upsertAnnouncements({
              connectionId: connection.id,
              userId: connection.userId,
              courseId: course.id,
              announcements: courseAnnouncements,
              markMissingRemoved: true,
              syncedAt,
            });
          });
          resourceResults.announcements = {
            status: 'succeeded',
            count: allAnnouncements.length,
          };
        } catch (err) {
          const failure = classifyProviderFailure(err, [accessToken]);
          if (failure.kind === 'unauthorized') {
            authRevoked = true;
            firstFatalFailure = {
              kind: failure.kind,
              statusCode: failure.httpStatus,
              retryAfterSeconds: failure.retryAfterSeconds,
              message: failure.safeMessage,
            };
          }
          resourceResults.announcements = {
            status: failure.outcomeStatus,
            count: 0,
            message: failure.safeMessage,
          };
        }
      } else {
        resourceResults.announcements = { status: 'succeeded', count: 0 };
      }

      // Prioritize active/available courses so critical classes always sync first
      const coursesToSync = [...syncedCourses].sort((a, b) => {
        const score = (c: (typeof syncedCourses)[number]) => {
          const restricted = Boolean(c.providerData?.accessRestrictedByDate);
          if (restricted) return 2;
          if (c.workflowState === 'available') return 0;
          return 1;
        };
        return score(a) - score(b);
      });

      // 3. Per-course resources with bounded concurrency
      await runWithConcurrency(coursesToSync, COURSE_SYNC_CONCURRENCY, async (course) => {
        if (authRevoked) return;

        if (Date.now() > syncDeadlineMs) {
          const budgetMsg =
            'Sync time limit reached; click Refresh Canvas data to finish loading remaining courses.';
          resourceResults.assignments = mergeOutcome(resourceResults.assignments, {
            status: 'unavailable',
            count: 0,
            message: budgetMsg,
          });
          if (scope === 'full') {
            for (const key of ['modules', 'pages', 'files', 'externalLinks'] as const) {
              resourceResults[key] = mergeOutcome(resourceResults[key], {
                status: 'unavailable',
                count: 0,
                message: budgetMsg,
              });
            }
          }
          return;
        }

        const assignmentsTask = async () => {
          try {
            const assignments = await provider.listAssignments(credentials, course.canvasId);
            await schoolRepo.upsertAssignments({
              connectionId: connection.id,
              userId: connection.userId,
              courseId: course.id,
              assignments,
              markMissingRemoved: true,
              syncedAt,
            });
            resourceResults.assignments = mergeOutcome(resourceResults.assignments, {
              status: 'succeeded',
              count: assignments.length,
            });
          } catch (err) {
            const failure = classifyProviderFailure(err, [accessToken]);
            if (failure.kind === 'unauthorized') authRevoked = true;
            resourceResults.assignments = mergeOutcome(resourceResults.assignments, {
              status: failure.outcomeStatus,
              count: 0,
              message: failure.safeMessage,
            });
          }
        };

        if (scope === 'core') {
          await assignmentsTask();
          const coreSkippedMsg =
            'Skipped during fast sync. Click Refresh Canvas data to load full course materials.';
          for (const key of ['modules', 'pages', 'files', 'externalLinks'] as const) {
            resourceResults[key] = mergeOutcome(resourceResults[key], {
              status: 'unavailable',
              count: 0,
              message: coreSkippedMsg,
            });
          }
          return;
        }

        let courseModules: LmsModule[] = [];
        let coursePages: LmsPage[] = [];

        const modulesTask = async () => {
          try {
            courseModules = await provider.listModules(credentials, course.canvasId);
            modulesByCourseCanvasId.set(course.canvasId, courseModules);
            const flatItems = courseModules.flatMap((m) => m.items);
            await schoolRepo.upsertModulesAndItems({
              connectionId: connection.id,
              userId: connection.userId,
              courseId: course.id,
              modules: courseModules,
              items: flatItems,
              markMissingRemoved: true,
              syncedAt,
            });
            resourceResults.modules = mergeOutcome(resourceResults.modules, {
              status: 'succeeded',
              count: courseModules.length,
            });
          } catch (err) {
            const failure = classifyProviderFailure(err, [accessToken]);
            if (failure.kind === 'unauthorized') authRevoked = true;
            resourceResults.modules = mergeOutcome(resourceResults.modules, {
              status: failure.outcomeStatus,
              count: 0,
              message: failure.safeMessage,
            });
          }
        };

        const pagesTask = async () => {
          try {
            coursePages = await provider.listPages(credentials, course.canvasId);
            pagesByCourseCanvasId.set(course.canvasId, coursePages);
            await schoolRepo.upsertPages({
              connectionId: connection.id,
              userId: connection.userId,
              courseId: course.id,
              pages: coursePages,
              markMissingRemoved: true,
              syncedAt,
            });
            resourceResults.pages = mergeOutcome(resourceResults.pages, {
              status: 'succeeded',
              count: coursePages.length,
            });
          } catch (err) {
            const failure = classifyProviderFailure(err, [accessToken]);
            if (failure.kind === 'unauthorized') authRevoked = true;
            resourceResults.pages = mergeOutcome(resourceResults.pages, {
              status: failure.outcomeStatus,
              count: 0,
              message: failure.safeMessage,
            });
          }
        };

        const filesTask = async () => {
          try {
            const files = await provider.listFiles(credentials, course.canvasId);
            await schoolRepo.upsertFiles({
              connectionId: connection.id,
              userId: connection.userId,
              courseId: course.id,
              files,
              markMissingRemoved: true,
              syncedAt,
            });
            resourceResults.files = mergeOutcome(resourceResults.files, {
              status: 'succeeded',
              count: files.length,
            });
          } catch (err) {
            const failure = classifyProviderFailure(err, [accessToken]);
            if (failure.kind === 'unauthorized') authRevoked = true;
            resourceResults.files = mergeOutcome(resourceResults.files, {
              status: failure.outcomeStatus,
              count: 0,
              message: failure.safeMessage,
            });
          }
        };

        await Promise.all([assignmentsTask(), modulesTask(), pagesTask(), filesTask()]);
        if (authRevoked) return;

        // External links (derived safely from synced modules + syllabus + pages + announcements)
        try {
          const rawCourse = rawCourseByCanvasId.get(course.canvasId);
          const syllabus: LmsSyllabus | null = rawCourse?.syllabusHtmlSanitized
            ? {
                courseCanvasId: course.canvasId,
                syllabusHtmlSanitized: rawCourse.syllabusHtmlSanitized,
                sourceUrl: rawCourse.sourceUrl ?? null,
              }
            : null;
          const courseAnnouncements: CanonicalAnnouncement[] =
            announcementsByCourseCanvasId.get(course.canvasId) ?? [];

          // If modules failed above, skip calling provider.listExternalLinks standalone to avoid extra failure loops
          const externalLinks =
            courseModules.length > 0 ||
            syllabus?.syllabusHtmlSanitized ||
            coursePages.length > 0 ||
            courseAnnouncements.length > 0
              ? await provider.listExternalLinks(credentials, course.canvasId, {
                  modules: courseModules,
                  syllabus,
                  pages: coursePages,
                  announcements: courseAnnouncements,
                })
              : [];

          await schoolRepo.upsertExternalLinks({
            connectionId: connection.id,
            userId: connection.userId,
            courseId: course.id,
            links: externalLinks,
            markMissingRemoved: true,
            syncedAt,
          });

          resourceResults.externalLinks = mergeOutcome(resourceResults.externalLinks, {
            status: 'succeeded',
            count: externalLinks.length,
          });
        } catch (err) {
          const failure = classifyProviderFailure(err, [accessToken]);
          resourceResults.externalLinks = mergeOutcome(resourceResults.externalLinks, {
            status: failure.outcomeStatus,
            count: 0,
            message: failure.safeMessage,
          });
        }
      });

      const outcomes = Object.values(resourceResults).filter(Boolean) as ResourceSyncOutcome[];
      const hasAnySuccess = outcomes.some((o) => o.status === 'succeeded' || o.status === 'partial');
      const hasAnyDegraded = outcomes.some((o) => o.status !== 'succeeded');

      let finalStatus: 'succeeded' | 'partial' | 'failed';
      if (authRevoked) {
        finalStatus = 'failed';
      } else if (!hasAnyDegraded) {
        finalStatus = 'succeeded';
      } else if (hasAnySuccess) {
        finalStatus = 'partial';
      } else {
        finalStatus = 'failed';
      }

      const completedAt = new Date().toISOString();
      const safeErrorSummary =
        finalStatus === 'succeeded'
          ? null
          : authRevoked
            ? 'Canvas rejected the stored credential. Reconnect your account.'
            : finalStatus === 'partial'
              ? 'Some Canvas resources were restricted or temporarily unavailable.'
              : firstFatalFailure?.message ?? 'Canvas sync could not complete.';

      const completedRun =
        (await schoolRepo.completeSyncRun({
          runId: syncRun.id,
          userId: connection.userId,
          status: finalStatus,
          resourceResults,
          safeErrorSummary,
          completedAt,
        })) ?? {
          ...syncRun,
          status: finalStatus,
          completedAt,
          resourceResults,
          safeErrorSummary,
        };

      const updatedConn =
        (await schoolRepo.updateConnectionSyncState({
          connectionId: connection.id,
          userId: connection.userId,
          connectionStatus: authRevoked ? 'needs_attention' : 'connected',
          lastSyncCompletedAt: finalStatus === 'failed' ? connection.lastSyncCompletedAt : completedAt,
          lastSyncStatus: finalStatus,
          lastSyncErrorCode: authRevoked
            ? 'unauthorized'
            : finalStatus === 'succeeded'
              ? null
              : 'partial_or_failed',
        })) ?? toPublicConnection(connection);

      return {
        connection: updatedConn,
        syncRun: completedRun,
        coalesced: false,
        failureError: authRevoked
          ? firstFatalFailure ?? {
              kind: 'unauthorized',
              statusCode: 401,
              retryAfterSeconds: null,
              message: 'Canvas rejected the stored credential. Reconnect your account.',
            }
          : undefined,
      };
    } catch (err) {
      const completedAt = new Date().toISOString();
      const failure =
        firstFatalFailure ??
        (() => {
          const parsed = classifyProviderFailure(err, [accessToken]);
          return {
            kind: parsed.kind,
            statusCode: parsed.httpStatus,
            retryAfterSeconds: parsed.retryAfterSeconds,
            message: parsed.safeMessage,
          };
        })();

      const completedRun =
        (await schoolRepo.completeSyncRun({
          runId: syncRun.id,
          userId: connection.userId,
          status: 'failed',
          resourceResults,
          safeErrorSummary: failure.message,
          completedAt,
        })) ?? {
          ...syncRun,
          status: 'failed',
          completedAt,
          resourceResults,
          safeErrorSummary: failure.message,
        };

      // Preserve lastSyncCompletedAt on failed refresh so UI still shows last successful sync timestamp
      const updatedConn =
        (await schoolRepo.updateConnectionSyncState({
          connectionId: connection.id,
          userId: connection.userId,
          connectionStatus: authRevoked ? 'needs_attention' : connection.connectionStatus,
          lastSyncCompletedAt: connection.lastSyncCompletedAt,
          lastSyncStatus: 'failed',
          lastSyncErrorCode: failure.kind,
        })) ?? toPublicConnection(connection);

      return {
        connection: updatedConn,
        syncRun: completedRun,
        coalesced: false,
        failureError: failure,
      };
    }
  };

  const promise = execute().finally(() => {
    inFlightSyncs.delete(lockKey);
  });

  inFlightSyncs.set(lockKey, promise);
  return promise;
}
