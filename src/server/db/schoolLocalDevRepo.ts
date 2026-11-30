import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveLocalDevBaseDir } from './localDevDir';
import type { NotesRepository } from './notesRepo';
import {
  SchoolNotFoundError,
  type EstimateConfidence,
  type LmsConnectionStatus,
  type LmsCredentialMode,
  type LmsProviderId,
  type LmsSyncRunRecord,
  type LmsSyncRunStatus,
  type LmsSyncStatus,
  type PublicLmsConnection,
  type SchoolAnnouncementRecord,
  type SchoolAssignmentEstimateRecord,
  type SchoolAssignmentRecord,
  type SchoolAssignmentWithDetails,
  type SchoolCourseMaterialsBundle,
  type SchoolCourseNoteGroupLink,
  type SchoolCourseRecord,
  type SchoolExternalLinkRecord,
  type SchoolFileRecord,
  type SchoolModuleItemRecord,
  type SchoolModuleRecord,
  type SchoolPageRecord,
  type SchoolRecentlyVisitedCourse,
  type SchoolRepository,
  type StoredLmsConnectionWithSecret,
  type SyncResourceResults,
  type UpsertAnnouncementInput,
  type UpsertAssignmentInput,
  type UpsertCourseInput,
  type UpsertExternalLinkInput,
  type UpsertFileInput,
  type UpsertModuleInput,
  type UpsertModuleItemInput,
  type UpsertPageInput,
} from './schoolRepo';

interface LocalSchoolStoreData {
  connections: StoredLmsConnectionWithSecret[];
  syncRuns: LmsSyncRunRecord[];
  courses: SchoolCourseRecord[];
  assignments: SchoolAssignmentRecord[];
  modules: SchoolModuleRecord[];
  moduleItems: SchoolModuleItemRecord[];
  pages: SchoolPageRecord[];
  files: SchoolFileRecord[];
  announcements: SchoolAnnouncementRecord[];
  externalLinks: SchoolExternalLinkRecord[];
  courseVisits: Array<{
    id: string;
    userId: string;
    courseId: string;
    lastVisitedAt: string;
    createdAt: string;
    updatedAt: string;
  }>;
  courseNoteGroups: Array<{
    id: string;
    userId: string;
    courseId: string;
    groupId: string;
    createdAt: string;
  }>;
  assignmentEstimates: SchoolAssignmentEstimateRecord[];
}

function createEmptyStore(): LocalSchoolStoreData {
  return {
    connections: [],
    syncRuns: [],
    courses: [],
    assignments: [],
    modules: [],
    moduleItems: [],
    pages: [],
    files: [],
    announcements: [],
    externalLinks: [],
    courseVisits: [],
    courseNoteGroups: [],
    assignmentEstimates: [],
  };
}

function toPublicConnection(conn: StoredLmsConnectionWithSecret): PublicLmsConnection {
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

export class LocalDevSchoolRepository implements SchoolRepository {
  private readonly storeFilePath: string;
  private readonly resolveNotesRepo: () => NotesRepository;
  private data: LocalSchoolStoreData;
  private lockChain: Promise<void> = Promise.resolve();

  constructor(baseDir: string | undefined, resolveNotesRepo: () => NotesRepository) {
    const resolvedBase = resolveLocalDevBaseDir(baseDir);
    this.storeFilePath = path.resolve(resolvedBase, 'school-store.json');
    this.resolveNotesRepo = resolveNotesRepo;
    this.data = this.load();
  }

  private async runSerialized<T>(fn: () => T | Promise<T>): Promise<T> {
    const previous = this.lockChain;
    let release!: () => void;
    this.lockChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private load(): LocalSchoolStoreData {
    const empty = createEmptyStore();
    try {
      if (fs.existsSync(this.storeFilePath)) {
        const raw = fs.readFileSync(this.storeFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalSchoolStoreData>;
        return {
          connections: Array.isArray(parsed.connections) ? parsed.connections : empty.connections,
          syncRuns: Array.isArray(parsed.syncRuns) ? parsed.syncRuns : empty.syncRuns,
          courses: Array.isArray(parsed.courses) ? parsed.courses : empty.courses,
          assignments: Array.isArray(parsed.assignments) ? parsed.assignments : empty.assignments,
          modules: Array.isArray(parsed.modules) ? parsed.modules : empty.modules,
          moduleItems: Array.isArray(parsed.moduleItems) ? parsed.moduleItems : empty.moduleItems,
          pages: Array.isArray(parsed.pages) ? parsed.pages : empty.pages,
          files: Array.isArray(parsed.files) ? parsed.files : empty.files,
          announcements: Array.isArray(parsed.announcements)
            ? parsed.announcements
            : empty.announcements,
          externalLinks: Array.isArray(parsed.externalLinks)
            ? parsed.externalLinks
            : empty.externalLinks,
          courseVisits: Array.isArray(parsed.courseVisits)
            ? parsed.courseVisits
            : empty.courseVisits,
          courseNoteGroups: Array.isArray(parsed.courseNoteGroups)
            ? parsed.courseNoteGroups
            : empty.courseNoteGroups,
          assignmentEstimates: Array.isArray(parsed.assignmentEstimates)
            ? parsed.assignmentEstimates
            : empty.assignmentEstimates,
        };
      }
    } catch {
      // Recover cleanly if dev store is corrupted
    }
    return empty;
  }

  private persist(): void {
    const dir = path.dirname(this.storeFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const tmp = `${this.storeFilePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.storeFilePath);
  }

  private purgeConnectionResourcesSync(connectionId: string, userId: string): void {
    const removedCourseIds = new Set(
      this.data.courses
        .filter((c) => c.connectionId === connectionId && c.userId === userId)
        .map((c) => c.id)
    );
    const removedAssignmentIds = new Set(
      this.data.assignments
        .filter((a) => a.connectionId === connectionId && a.userId === userId)
        .map((a) => a.id)
    );

    this.data.syncRuns = this.data.syncRuns.filter(
      (r) => !(r.connectionId === connectionId && r.userId === userId)
    );
    this.data.courses = this.data.courses.filter(
      (c) => !(c.connectionId === connectionId && c.userId === userId)
    );
    this.data.assignments = this.data.assignments.filter(
      (a) => !(a.connectionId === connectionId && a.userId === userId)
    );
    this.data.modules = this.data.modules.filter(
      (m) => !(m.connectionId === connectionId && m.userId === userId)
    );
    this.data.moduleItems = this.data.moduleItems.filter(
      (mi) => !(mi.connectionId === connectionId && mi.userId === userId)
    );
    this.data.pages = this.data.pages.filter(
      (p) => !(p.connectionId === connectionId && p.userId === userId)
    );
    this.data.files = this.data.files.filter(
      (f) => !(f.connectionId === connectionId && f.userId === userId)
    );
    this.data.announcements = this.data.announcements.filter(
      (a) => !(a.connectionId === connectionId && a.userId === userId)
    );
    this.data.externalLinks = this.data.externalLinks.filter(
      (l) => !(l.connectionId === connectionId && l.userId === userId)
    );
    this.data.courseVisits = this.data.courseVisits.filter(
      (v) => !(v.userId === userId && removedCourseIds.has(v.courseId))
    );
    this.data.courseNoteGroups = this.data.courseNoteGroups.filter(
      (l) => !(l.userId === userId && removedCourseIds.has(l.courseId))
    );
    this.data.assignmentEstimates = this.data.assignmentEstimates.filter(
      (e) => !(e.userId === userId && removedAssignmentIds.has(e.assignmentId))
    );
  }

  async getConnectionForUser(
    userId: string,
    provider: LmsProviderId = 'canvas'
  ): Promise<PublicLmsConnection | null> {
    const found = this.data.connections.find(
      (c) => c.userId === userId && c.provider === provider && c.connectionStatus !== 'disconnected'
    );
    return found ? toPublicConnection(found) : null;
  }

  async getConnectionWithSecretForUser(
    userId: string,
    provider: LmsProviderId = 'canvas'
  ): Promise<StoredLmsConnectionWithSecret | null> {
    const found = this.data.connections.find(
      (c) =>
        c.userId === userId &&
        c.provider === provider &&
        c.connectionStatus !== 'disconnected' &&
        c.tokenCiphertext.length > 0
    );
    return found ? { ...found } : null;
  }

  async upsertConnection(input: {
    userId: string;
    provider?: LmsProviderId;
    institutionOrigin: string;
    credentialMode: LmsCredentialMode;
    tokenCiphertext: string;
    tokenIv: string;
    tokenAuthTag: string;
    encryptionKeyVersion: string;
    connectionStatus?: LmsConnectionStatus;
    canvasUserDisplayName?: string | null;
  }): Promise<PublicLmsConnection> {
    return this.runSerialized(() => {
      const provider: LmsProviderId = input.provider ?? 'canvas';
      const now = new Date().toISOString();
      const existing = this.data.connections.find(
        (c) => c.userId === input.userId && c.provider === provider
      );

      if (existing) {
        // If switching institution origin, clear stale LMS resources from the old institution
        if (existing.institutionOrigin !== input.institutionOrigin) {
          this.purgeConnectionResourcesSync(existing.id, input.userId);
        }
        existing.institutionOrigin = input.institutionOrigin;
        existing.credentialMode = input.credentialMode;
        existing.tokenCiphertext = input.tokenCiphertext;
        existing.tokenIv = input.tokenIv;
        existing.tokenAuthTag = input.tokenAuthTag;
        existing.encryptionKeyVersion = input.encryptionKeyVersion;
        existing.connectionStatus = input.connectionStatus ?? 'connected';
        existing.canvasUserDisplayName = input.canvasUserDisplayName ?? null;
        existing.lastSyncErrorCode = null;
        existing.updatedAt = now;
        this.persist();
        return toPublicConnection(existing);
      }

      const created: StoredLmsConnectionWithSecret = {
        id: crypto.randomUUID(),
        userId: input.userId,
        provider,
        institutionOrigin: input.institutionOrigin,
        credentialMode: input.credentialMode,
        tokenCiphertext: input.tokenCiphertext,
        tokenIv: input.tokenIv,
        tokenAuthTag: input.tokenAuthTag,
        encryptionKeyVersion: input.encryptionKeyVersion,
        connectionStatus: input.connectionStatus ?? 'connected',
        canvasUserDisplayName: input.canvasUserDisplayName ?? null,
        aiEstimatesEnabled: true,
        aiDisclosureAcknowledgedAt: null,
        lastSyncStartedAt: null,
        lastSyncCompletedAt: null,
        lastSyncStatus: 'idle',
        lastSyncErrorCode: null,
        createdAt: now,
        updatedAt: now,
      };
      this.data.connections.push(created);
      this.persist();
      return toPublicConnection(created);
    });
  }

  async updateConnectionSyncState(input: {
    connectionId: string;
    userId: string;
    connectionStatus?: LmsConnectionStatus;
    lastSyncStartedAt?: string | null;
    lastSyncCompletedAt?: string | null;
    lastSyncStatus?: LmsSyncStatus;
    lastSyncErrorCode?: string | null;
  }): Promise<PublicLmsConnection | null> {
    return this.runSerialized(() => {
      const target = this.data.connections.find(
        (c) => c.id === input.connectionId && c.userId === input.userId
      );
      if (!target) return null;

      if (input.connectionStatus !== undefined) target.connectionStatus = input.connectionStatus;
      if (input.lastSyncStartedAt !== undefined) target.lastSyncStartedAt = input.lastSyncStartedAt;
      if (input.lastSyncCompletedAt !== undefined)
        target.lastSyncCompletedAt = input.lastSyncCompletedAt;
      if (input.lastSyncStatus !== undefined) target.lastSyncStatus = input.lastSyncStatus;
      if (input.lastSyncErrorCode !== undefined) target.lastSyncErrorCode = input.lastSyncErrorCode;
      target.updatedAt = new Date().toISOString();
      this.persist();
      return toPublicConnection(target);
    });
  }

  async updateAiPreferences(input: {
    userId: string;
    provider?: LmsProviderId;
    aiEstimatesEnabled?: boolean;
    aiDisclosureAcknowledgedAt?: string | null;
  }): Promise<PublicLmsConnection | null> {
    return this.runSerialized(() => {
      const provider: LmsProviderId = input.provider ?? 'canvas';
      const target = this.data.connections.find(
        (c) => c.userId === input.userId && c.provider === provider
      );
      if (!target) return null;

      if (input.aiEstimatesEnabled !== undefined) {
        target.aiEstimatesEnabled = input.aiEstimatesEnabled;
      }
      if (input.aiDisclosureAcknowledgedAt !== undefined) {
        target.aiDisclosureAcknowledgedAt = input.aiDisclosureAcknowledgedAt;
      }
      target.updatedAt = new Date().toISOString();
      this.persist();
      return toPublicConnection(target);
    });
  }

  async disconnectConnection(input: {
    userId: string;
    provider?: LmsProviderId;
    purgeCache?: boolean;
  }): Promise<{ disconnected: boolean; purgedCache: boolean }> {
    return this.runSerialized(() => {
      const provider: LmsProviderId = input.provider ?? 'canvas';
      const purgeCache = input.purgeCache ?? true;
      const idx = this.data.connections.findIndex(
        (c) => c.userId === input.userId && c.provider === provider
      );
      if (idx === -1) {
        return { disconnected: false, purgedCache: false };
      }

      const target = this.data.connections[idx];
      if (purgeCache) {
        this.purgeConnectionResourcesSync(target.id, input.userId);
        this.data.connections.splice(idx, 1);
      } else {
        target.tokenCiphertext = '';
        target.tokenIv = '';
        target.tokenAuthTag = '';
        target.encryptionKeyVersion = 'scrubbed';
        target.connectionStatus = 'disconnected';
        target.lastSyncErrorCode = null;
        target.updatedAt = new Date().toISOString();
      }
      this.persist();
      return { disconnected: true, purgedCache: purgeCache };
    });
  }

  async createSyncRun(input: {
    connectionId: string;
    userId: string;
  }): Promise<LmsSyncRunRecord> {
    return this.runSerialized(() => {
      const ownedConn = this.data.connections.find(
        (c) => c.id === input.connectionId && c.userId === input.userId
      );
      if (!ownedConn) {
        throw new SchoolNotFoundError('LMS connection not found.');
      }

      const now = new Date().toISOString();
      const run: LmsSyncRunRecord = {
        id: crypto.randomUUID(),
        connectionId: input.connectionId,
        userId: input.userId,
        status: 'running',
        startedAt: now,
        completedAt: null,
        resourceResults: {},
        safeErrorSummary: null,
        createdAt: now,
      };
      this.data.syncRuns.push(run);
      this.persist();
      return { ...run };
    });
  }

  async completeSyncRun(input: {
    runId: string;
    userId: string;
    status: Exclude<LmsSyncRunStatus, 'running'>;
    resourceResults: SyncResourceResults;
    safeErrorSummary?: string | null;
    completedAt?: string;
  }): Promise<LmsSyncRunRecord | null> {
    return this.runSerialized(() => {
      const run = this.data.syncRuns.find(
        (r) => r.id === input.runId && r.userId === input.userId
      );
      if (!run) return null;

      run.status = input.status;
      run.resourceResults = input.resourceResults;
      run.safeErrorSummary = input.safeErrorSummary ?? null;
      run.completedAt = input.completedAt ?? new Date().toISOString();
      this.persist();
      return { ...run };
    });
  }

  async getLatestSyncRunForUser(
    userId: string,
    connectionId?: string
  ): Promise<LmsSyncRunRecord | null> {
    const matched = this.data.syncRuns
      .filter((r) => r.userId === userId && (!connectionId || r.connectionId === connectionId))
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return matched[0] ? { ...matched[0] } : null;
  }

  async upsertCourses(input: {
    connectionId: string;
    userId: string;
    courses: UpsertCourseInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolCourseRecord[]> {
    return this.runSerialized(() => {
      const ownedConn = this.data.connections.find(
        (c) => c.id === input.connectionId && c.userId === input.userId
      );
      if (!ownedConn) {
        throw new SchoolNotFoundError('LMS connection not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingIds = new Set(input.courses.map((c) => c.canvasId));
      const upserted: SchoolCourseRecord[] = [];

      for (const item of input.courses) {
        const existing = this.data.courses.find(
          (c) => c.connectionId === input.connectionId && c.canvasId === item.canvasId
        );
        if (existing) {
          existing.name = item.name;
          existing.courseCode = item.courseCode ?? null;
          existing.termName = item.termName ?? null;
          existing.sectionName = item.sectionName ?? null;
          existing.workflowState = item.workflowState ?? 'available';
          existing.timeZone = item.timeZone ?? null;
          existing.courseColor = item.courseColor ?? null;
          existing.courseImageUrl = item.courseImageUrl ?? null;
          if (item.syllabusHtmlSanitized !== undefined) {
            existing.syllabusHtmlSanitized = item.syllabusHtmlSanitized;
          }
          existing.sourceUrl = item.sourceUrl ?? null;
          existing.providerData = item.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolCourseRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            userId: input.userId,
            canvasId: item.canvasId,
            name: item.name,
            courseCode: item.courseCode ?? null,
            termName: item.termName ?? null,
            sectionName: item.sectionName ?? null,
            workflowState: item.workflowState ?? 'available',
            timeZone: item.timeZone ?? null,
            courseColor: item.courseColor ?? null,
            courseImageUrl: item.courseImageUrl ?? null,
            syllabusHtmlSanitized: item.syllabusHtmlSanitized ?? null,
            sourceUrl: item.sourceUrl ?? null,
            providerData: item.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.courses.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.courses) {
          if (
            existing.connectionId === input.connectionId &&
            existing.userId === input.userId &&
            !incomingIds.has(existing.canvasId)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async upsertAssignments(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    assignments: UpsertAssignmentInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAssignmentRecord[]> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingIds = new Set(input.assignments.map((a) => a.canvasId));
      const upserted: SchoolAssignmentRecord[] = [];

      for (const item of input.assignments) {
        const existing = this.data.assignments.find(
          (a) => a.connectionId === input.connectionId && a.canvasId === item.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.courseCanvasId = item.courseCanvasId;
          existing.title = item.title;
          existing.descriptionHtmlSanitized = item.descriptionHtmlSanitized ?? null;
          existing.descriptionExcerpt = item.descriptionExcerpt ?? null;
          existing.dueAt = item.dueAt ?? null;
          existing.dueAtRaw = item.dueAtRaw ?? null;
          existing.assignmentType = item.assignmentType ?? 'unspecified';
          existing.submissionState = item.submissionState ?? 'unsubmitted';
          existing.isCompleted = item.isCompleted ?? false;
          existing.pointsPossible = item.pointsPossible ?? null;
          existing.sourceUrl = item.sourceUrl ?? null;
          existing.providerData = item.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolAssignmentRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: item.canvasId,
            courseCanvasId: item.courseCanvasId,
            title: item.title,
            descriptionHtmlSanitized: item.descriptionHtmlSanitized ?? null,
            descriptionExcerpt: item.descriptionExcerpt ?? null,
            dueAt: item.dueAt ?? null,
            dueAtRaw: item.dueAtRaw ?? null,
            assignmentType: item.assignmentType ?? 'unspecified',
            submissionState: item.submissionState ?? 'unsubmitted',
            isCompleted: item.isCompleted ?? false,
            pointsPossible: item.pointsPossible ?? null,
            sourceUrl: item.sourceUrl ?? null,
            providerData: item.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.assignments.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.assignments) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingIds.has(existing.canvasId)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async upsertModulesAndItems(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    modules: UpsertModuleInput[];
    items: UpsertModuleItemInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<{ modules: SchoolModuleRecord[]; items: SchoolModuleItemRecord[] }> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const moduleByCanvasId = new Map<string, SchoolModuleRecord>();
      const incomingModuleIds = new Set(input.modules.map((m) => m.canvasId));
      const upsertedModules: SchoolModuleRecord[] = [];

      for (const mod of input.modules) {
        const existing = this.data.modules.find(
          (m) => m.connectionId === input.connectionId && m.canvasId === mod.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.courseCanvasId = mod.courseCanvasId;
          existing.position = mod.position;
          existing.name = mod.name;
          existing.workflowState = mod.workflowState ?? null;
          existing.itemsCount = mod.itemsCount ?? 0;
          existing.sourceUrl = mod.sourceUrl ?? null;
          existing.providerData = mod.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          moduleByCanvasId.set(existing.canvasId, existing);
          upsertedModules.push({ ...existing });
        } else {
          const created: SchoolModuleRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: mod.canvasId,
            courseCanvasId: mod.courseCanvasId,
            position: mod.position,
            name: mod.name,
            workflowState: mod.workflowState ?? null,
            itemsCount: mod.itemsCount ?? 0,
            sourceUrl: mod.sourceUrl ?? null,
            providerData: mod.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.modules.push(created);
          moduleByCanvasId.set(created.canvasId, created);
          upsertedModules.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.modules) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingModuleIds.has(existing.canvasId)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      const incomingItemKeys = new Set(
        input.items.map((it) => `${it.moduleCanvasId}::${it.canvasId}`)
      );
      const upsertedItems: SchoolModuleItemRecord[] = [];

      for (const item of input.items) {
        const parentModule =
          moduleByCanvasId.get(item.moduleCanvasId) ??
          this.data.modules.find(
            (m) =>
              m.connectionId === input.connectionId &&
              m.courseId === input.courseId &&
              m.canvasId === item.moduleCanvasId
          );
        if (!parentModule) continue;

        const existing = this.data.moduleItems.find(
          (mi) =>
            mi.connectionId === input.connectionId &&
            mi.moduleCanvasId === item.moduleCanvasId &&
            mi.canvasId === item.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.moduleId = parentModule.id;
          existing.courseCanvasId = item.courseCanvasId;
          existing.position = item.position;
          existing.title = item.title;
          existing.itemType = item.itemType;
          existing.contentCanvasId = item.contentCanvasId ?? null;
          existing.pageUrlSlug = item.pageUrlSlug ?? null;
          existing.externalUrl = item.externalUrl ?? null;
          existing.sourceUrl = item.sourceUrl ?? null;
          existing.providerData = item.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upsertedItems.push({ ...existing });
        } else {
          const created: SchoolModuleItemRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            moduleId: parentModule.id,
            userId: input.userId,
            canvasId: item.canvasId,
            courseCanvasId: item.courseCanvasId,
            moduleCanvasId: item.moduleCanvasId,
            position: item.position,
            title: item.title,
            itemType: item.itemType,
            contentCanvasId: item.contentCanvasId ?? null,
            pageUrlSlug: item.pageUrlSlug ?? null,
            externalUrl: item.externalUrl ?? null,
            sourceUrl: item.sourceUrl ?? null,
            providerData: item.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.moduleItems.push(created);
          upsertedItems.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.moduleItems) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingItemKeys.has(`${existing.moduleCanvasId}::${existing.canvasId}`)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return { modules: upsertedModules, items: upsertedItems };
    });
  }

  async upsertPages(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    pages: UpsertPageInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolPageRecord[]> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingKeys = new Set(input.pages.map((p) => `${p.courseCanvasId}::${p.canvasId}`));
      const upserted: SchoolPageRecord[] = [];

      for (const page of input.pages) {
        const existing = this.data.pages.find(
          (p) =>
            p.connectionId === input.connectionId &&
            p.courseCanvasId === page.courseCanvasId &&
            p.canvasId === page.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.urlSlug = page.urlSlug;
          existing.title = page.title;
          if (page.bodyHtmlSanitized !== undefined) {
            existing.bodyHtmlSanitized = page.bodyHtmlSanitized;
          }
          existing.updatedAtLms = page.updatedAtLms ?? null;
          existing.sourceUrl = page.sourceUrl ?? null;
          existing.providerData = page.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolPageRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: page.canvasId,
            courseCanvasId: page.courseCanvasId,
            urlSlug: page.urlSlug,
            title: page.title,
            bodyHtmlSanitized: page.bodyHtmlSanitized ?? null,
            updatedAtLms: page.updatedAtLms ?? null,
            sourceUrl: page.sourceUrl ?? null,
            providerData: page.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.pages.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.pages) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingKeys.has(`${existing.courseCanvasId}::${existing.canvasId}`)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async upsertFiles(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    files: UpsertFileInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolFileRecord[]> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingIds = new Set(input.files.map((f) => f.canvasId));
      const upserted: SchoolFileRecord[] = [];

      for (const file of input.files) {
        const existing = this.data.files.find(
          (f) => f.connectionId === input.connectionId && f.canvasId === file.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.courseCanvasId = file.courseCanvasId;
          existing.displayName = file.displayName;
          existing.contentType = file.contentType ?? null;
          existing.sizeBytes = file.sizeBytes ?? null;
          existing.folderPath = file.folderPath ?? null;
          existing.accessState = file.accessState ?? 'available';
          existing.updatedAtLms = file.updatedAtLms ?? null;
          existing.sourceUrl = file.sourceUrl ?? null;
          existing.providerData = file.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolFileRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: file.canvasId,
            courseCanvasId: file.courseCanvasId,
            displayName: file.displayName,
            contentType: file.contentType ?? null,
            sizeBytes: file.sizeBytes ?? null,
            folderPath: file.folderPath ?? null,
            accessState: file.accessState ?? 'available',
            updatedAtLms: file.updatedAtLms ?? null,
            sourceUrl: file.sourceUrl ?? null,
            providerData: file.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.files.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.files) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingIds.has(existing.canvasId)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async upsertAnnouncements(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    announcements: UpsertAnnouncementInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolAnnouncementRecord[]> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingIds = new Set(input.announcements.map((a) => a.canvasId));
      const upserted: SchoolAnnouncementRecord[] = [];

      for (const ann of input.announcements) {
        const existing = this.data.announcements.find(
          (a) => a.connectionId === input.connectionId && a.canvasId === ann.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.courseCanvasId = ann.courseCanvasId;
          existing.title = ann.title;
          existing.bodyHtmlSanitized = ann.bodyHtmlSanitized ?? null;
          existing.bodyExcerpt = ann.bodyExcerpt ?? null;
          existing.postedAt = ann.postedAt ?? null;
          existing.sourceUrl = ann.sourceUrl ?? null;
          existing.providerData = ann.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolAnnouncementRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: ann.canvasId,
            courseCanvasId: ann.courseCanvasId,
            title: ann.title,
            bodyHtmlSanitized: ann.bodyHtmlSanitized ?? null,
            bodyExcerpt: ann.bodyExcerpt ?? null,
            postedAt: ann.postedAt ?? null,
            sourceUrl: ann.sourceUrl ?? null,
            providerData: ann.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.announcements.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.announcements) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingIds.has(existing.canvasId)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async upsertExternalLinks(input: {
    connectionId: string;
    userId: string;
    courseId: string;
    links: UpsertExternalLinkInput[];
    markMissingRemoved?: boolean;
    syncedAt?: string;
  }): Promise<SchoolExternalLinkRecord[]> {
    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) =>
          c.id === input.courseId &&
          c.connectionId === input.connectionId &&
          c.userId === input.userId
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.syncedAt ?? new Date().toISOString();
      const incomingKeys = new Set(input.links.map((l) => `${l.courseCanvasId}::${l.canvasId}`));
      const upserted: SchoolExternalLinkRecord[] = [];

      for (const link of input.links) {
        const existing = this.data.externalLinks.find(
          (l) =>
            l.connectionId === input.connectionId &&
            l.courseCanvasId === link.courseCanvasId &&
            l.canvasId === link.canvasId
        );
        if (existing) {
          existing.courseId = input.courseId;
          existing.title = link.title;
          existing.destinationUrl = link.destinationUrl;
          existing.originKind = link.originKind;
          existing.sourceUrl = link.sourceUrl ?? null;
          existing.providerData = link.providerData ?? {};
          existing.isRemovedUpstream = false;
          existing.lastSyncedAt = now;
          existing.updatedAt = now;
          upserted.push({ ...existing });
        } else {
          const created: SchoolExternalLinkRecord = {
            id: crypto.randomUUID(),
            connectionId: input.connectionId,
            courseId: input.courseId,
            userId: input.userId,
            canvasId: link.canvasId,
            courseCanvasId: link.courseCanvasId,
            title: link.title,
            destinationUrl: link.destinationUrl,
            originKind: link.originKind,
            sourceUrl: link.sourceUrl ?? null,
            providerData: link.providerData ?? {},
            isRemovedUpstream: false,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
          };
          this.data.externalLinks.push(created);
          upserted.push({ ...created });
        }
      }

      if (input.markMissingRemoved) {
        for (const existing of this.data.externalLinks) {
          if (
            existing.connectionId === input.connectionId &&
            existing.courseId === input.courseId &&
            existing.userId === input.userId &&
            !incomingKeys.has(`${existing.courseCanvasId}::${existing.canvasId}`)
          ) {
            existing.isRemovedUpstream = true;
            existing.updatedAt = now;
          }
        }
      }

      this.persist();
      return upserted;
    });
  }

  async listCoursesForUser(userId: string): Promise<SchoolCourseRecord[]> {
    return this.data.courses
      .filter((c) => c.userId === userId && !c.isRemovedUpstream)
      .map((c) => ({ ...c }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getCourseByIdForUser(courseId: string, userId: string): Promise<SchoolCourseRecord | null> {
    const found = this.data.courses.find(
      (c) => c.id === courseId && c.userId === userId && !c.isRemovedUpstream
    );
    return found ? { ...found } : null;
  }

  private hydrateAssignment(
    a: SchoolAssignmentRecord,
    courseMap: Map<string, SchoolCourseRecord>,
    estimateMap: Map<string, SchoolAssignmentEstimateRecord>
  ): SchoolAssignmentWithDetails {
    const course = courseMap.get(a.courseId);
    const estimate = estimateMap.get(a.id) ?? null;
    return {
      ...a,
      courseName: course?.name ?? 'Unknown course',
      courseCode: course?.courseCode ?? null,
      courseTimeZone: course?.timeZone ?? null,
      estimate: estimate ? { ...estimate } : null,
    };
  }

  async listAssignmentsForUser(
    userId: string,
    filters: { courseId?: string; includeRemoved?: boolean } = {}
  ): Promise<SchoolAssignmentWithDetails[]> {
    const courseMap = new Map(
      this.data.courses.filter((c) => c.userId === userId).map((c) => [c.id, c])
    );
    const estimateMap = new Map(
      this.data.assignmentEstimates.filter((e) => e.userId === userId).map((e) => [e.assignmentId, e])
    );

    return this.data.assignments
      .filter((a) => {
        if (a.userId !== userId) return false;
        if (!filters.includeRemoved && a.isRemovedUpstream) return false;
        if (filters.courseId && a.courseId !== filters.courseId) return false;
        const course = courseMap.get(a.courseId);
        if (!filters.includeRemoved && course?.isRemovedUpstream) return false;
        return true;
      })
      .map((a) => this.hydrateAssignment(a, courseMap, estimateMap));
  }

  async getAssignmentByIdForUser(
    assignmentId: string,
    userId: string
  ): Promise<SchoolAssignmentWithDetails | null> {
    const found = this.data.assignments.find(
      (a) => a.id === assignmentId && a.userId === userId && !a.isRemovedUpstream
    );
    if (!found) return null;

    const course = this.data.courses.find(
      (c) => c.id === found.courseId && c.userId === userId && !c.isRemovedUpstream
    );
    if (!course) return null;

    const estimate =
      this.data.assignmentEstimates.find(
        (e) => e.assignmentId === found.id && e.userId === userId
      ) ?? null;

    return {
      ...found,
      courseName: course.name,
      courseCode: course.courseCode,
      courseTimeZone: course.timeZone,
      estimate: estimate ? { ...estimate } : null,
    };
  }

  async getCourseMaterialsForUser(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseMaterialsBundle | null> {
    const course = await this.getCourseByIdForUser(courseId, userId);
    if (!course) return null;

    const modules = this.data.modules
      .filter((m) => m.courseId === courseId && m.userId === userId && !m.isRemovedUpstream)
      .sort((a, b) => a.position - b.position)
      .map((mod) => ({
        ...mod,
        items: this.data.moduleItems
          .filter((mi) => mi.moduleId === mod.id && mi.userId === userId && !mi.isRemovedUpstream)
          .sort((a, b) => a.position - b.position)
          .map((mi) => ({ ...mi })),
      }));

    const pages = this.data.pages
      .filter((p) => p.courseId === courseId && p.userId === userId && !p.isRemovedUpstream)
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((p) => ({ ...p }));

    const files = this.data.files
      .filter((f) => f.courseId === courseId && f.userId === userId && !f.isRemovedUpstream)
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((f) => ({ ...f }));

    const announcements = this.data.announcements
      .filter((a) => a.courseId === courseId && a.userId === userId && !a.isRemovedUpstream)
      .sort((a, b) => (Date.parse(b.postedAt ?? '') || 0) - (Date.parse(a.postedAt ?? '') || 0))
      .map((a) => ({ ...a }));

    const externalLinks = this.data.externalLinks
      .filter((l) => l.courseId === courseId && l.userId === userId && !l.isRemovedUpstream)
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((l) => ({ ...l }));

    const assignments = await this.listAssignmentsForUser(userId, { courseId });
    const linkedGroups = await this.listLinkedGroupsForCourse(courseId, userId);

    return {
      course,
      modules,
      pages,
      files,
      announcements,
      externalLinks,
      assignments,
      linkedGroups,
    };
  }

  async getFileByIdForUser(fileId: string, userId: string): Promise<SchoolFileRecord | null> {
    const found = this.data.files.find(
      (f) => f.id === fileId && f.userId === userId && !f.isRemovedUpstream
    );
    return found ? { ...found } : null;
  }

  async recordCourseVisit(input: {
    userId: string;
    courseId: string;
    visitedAt?: string;
  }): Promise<void> {
    await this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) => c.id === input.courseId && c.userId === input.userId && !c.isRemovedUpstream
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const now = input.visitedAt ?? new Date().toISOString();
      const existing = this.data.courseVisits.find(
        (v) => v.userId === input.userId && v.courseId === input.courseId
      );
      if (existing) {
        existing.lastVisitedAt = now;
        existing.updatedAt = now;
      } else {
        this.data.courseVisits.push({
          id: crypto.randomUUID(),
          userId: input.userId,
          courseId: input.courseId,
          lastVisitedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
      this.persist();
    });
  }

  async listRecentlyVisitedCourses(
    userId: string,
    limit = 3
  ): Promise<SchoolRecentlyVisitedCourse[]> {
    const courseMap = new Map(
      this.data.courses
        .filter((c) => c.userId === userId && !c.isRemovedUpstream)
        .map((c) => [c.id, c])
    );

    return this.data.courseVisits
      .filter((v) => v.userId === userId && courseMap.has(v.courseId))
      .sort((a, b) => Date.parse(b.lastVisitedAt) - Date.parse(a.lastVisitedAt))
      .slice(0, Math.max(0, limit))
      .map((v) => ({
        course: { ...courseMap.get(v.courseId)! },
        lastVisitedAt: v.lastVisitedAt,
      }));
  }

  async upsertAiAssignmentEstimate(input: {
    assignmentId: string;
    userId: string;
    difficulty: number;
    minMinutes: number;
    maxMinutes: number;
    assignmentType: string;
    confidence: EstimateConfidence;
    reason: string;
    model: string;
    estimationVersion: string;
    estimatedAt?: string;
  }): Promise<SchoolAssignmentEstimateRecord> {
    return this.runSerialized(() => {
      const assignment = this.data.assignments.find(
        (a) => a.id === input.assignmentId && a.userId === input.userId && !a.isRemovedUpstream
      );
      if (!assignment) {
        throw new SchoolNotFoundError('Assignment not found.');
      }

      const now = input.estimatedAt ?? new Date().toISOString();
      const existing = this.data.assignmentEstimates.find(
        (e) => e.assignmentId === input.assignmentId && e.userId === input.userId
      );
      if (existing) {
        existing.aiDifficulty = input.difficulty;
        existing.aiMinMinutes = input.minMinutes;
        existing.aiMaxMinutes = input.maxMinutes;
        existing.aiAssignmentType = input.assignmentType;
        existing.aiConfidence = input.confidence;
        existing.aiReason = input.reason;
        existing.aiModel = input.model;
        existing.aiEstimationVersion = input.estimationVersion;
        existing.aiEstimatedAt = now;
        existing.updatedAt = now;
        this.persist();
        return { ...existing };
      }

      const created: SchoolAssignmentEstimateRecord = {
        id: crypto.randomUUID(),
        assignmentId: input.assignmentId,
        userId: input.userId,
        aiDifficulty: input.difficulty,
        aiMinMinutes: input.minMinutes,
        aiMaxMinutes: input.maxMinutes,
        aiAssignmentType: input.assignmentType,
        aiConfidence: input.confidence,
        aiReason: input.reason,
        aiModel: input.model,
        aiEstimationVersion: input.estimationVersion,
        aiEstimatedAt: now,
        studentDifficulty: null,
        studentMinMinutes: null,
        studentMaxMinutes: null,
        studentOverriddenAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.data.assignmentEstimates.push(created);
      this.persist();
      return { ...created };
    });
  }

  async upsertStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
    difficulty: number;
    minMinutes: number;
    maxMinutes: number;
    overriddenAt?: string;
  }): Promise<SchoolAssignmentEstimateRecord> {
    return this.runSerialized(() => {
      const assignment = this.data.assignments.find(
        (a) => a.id === input.assignmentId && a.userId === input.userId && !a.isRemovedUpstream
      );
      if (!assignment) {
        throw new SchoolNotFoundError('Assignment not found.');
      }

      const now = input.overriddenAt ?? new Date().toISOString();
      const existing = this.data.assignmentEstimates.find(
        (e) => e.assignmentId === input.assignmentId && e.userId === input.userId
      );
      if (existing) {
        existing.studentDifficulty = input.difficulty;
        existing.studentMinMinutes = input.minMinutes;
        existing.studentMaxMinutes = input.maxMinutes;
        existing.studentOverriddenAt = now;
        existing.updatedAt = now;
        this.persist();
        return { ...existing };
      }

      const created: SchoolAssignmentEstimateRecord = {
        id: crypto.randomUUID(),
        assignmentId: input.assignmentId,
        userId: input.userId,
        aiDifficulty: null,
        aiMinMinutes: null,
        aiMaxMinutes: null,
        aiAssignmentType: null,
        aiConfidence: null,
        aiReason: null,
        aiModel: null,
        aiEstimationVersion: null,
        aiEstimatedAt: null,
        studentDifficulty: input.difficulty,
        studentMinMinutes: input.minMinutes,
        studentMaxMinutes: input.maxMinutes,
        studentOverriddenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      this.data.assignmentEstimates.push(created);
      this.persist();
      return { ...created };
    });
  }

  async clearStudentEstimateOverride(input: {
    assignmentId: string;
    userId: string;
  }): Promise<SchoolAssignmentEstimateRecord | null> {
    return this.runSerialized(() => {
      const existing = this.data.assignmentEstimates.find(
        (e) => e.assignmentId === input.assignmentId && e.userId === input.userId
      );
      if (!existing) return null;

      existing.studentDifficulty = null;
      existing.studentMinMinutes = null;
      existing.studentMaxMinutes = null;
      existing.studentOverriddenAt = null;
      existing.updatedAt = new Date().toISOString();
      this.persist();
      return { ...existing };
    });
  }

  async listLinkedGroupsForCourse(
    courseId: string,
    userId: string
  ): Promise<SchoolCourseNoteGroupLink[]> {
    const course = this.data.courses.find(
      (c) => c.id === courseId && c.userId === userId && !c.isRemovedUpstream
    );
    if (!course) return [];

    const groups = await this.resolveNotesRepo().listGroups(userId);
    const groupMap = new Map(groups.map((g) => [g.id, g]));

    return this.data.courseNoteGroups
      .filter((l) => l.userId === userId && l.courseId === courseId && groupMap.has(l.groupId))
      .map((l) => ({
        id: l.id,
        userId: l.userId,
        courseId: course.id,
        courseName: course.name,
        courseCode: course.courseCode,
        groupId: l.groupId,
        groupName: groupMap.get(l.groupId)!.name,
        createdAt: l.createdAt,
      }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName));
  }

  async listAllCourseGroupLinksForUser(userId: string): Promise<SchoolCourseNoteGroupLink[]> {
    const courses = new Map(
      this.data.courses
        .filter((c) => c.userId === userId && !c.isRemovedUpstream)
        .map((c) => [c.id, c])
    );
    const groups = await this.resolveNotesRepo().listGroups(userId);
    const groupMap = new Map(groups.map((g) => [g.id, g]));

    return this.data.courseNoteGroups
      .filter((l) => l.userId === userId && courses.has(l.courseId) && groupMap.has(l.groupId))
      .map((l) => {
        const course = courses.get(l.courseId)!;
        const group = groupMap.get(l.groupId)!;
        return {
          id: l.id,
          userId: l.userId,
          courseId: course.id,
          courseName: course.name,
          courseCode: course.courseCode,
          groupId: group.id,
          groupName: group.name,
          createdAt: l.createdAt,
        };
      })
      .sort((a, b) => a.courseName.localeCompare(b.courseName) || a.groupName.localeCompare(b.groupName));
  }

  async linkCourseToGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<SchoolCourseNoteGroupLink> {
    const ownedGroup = await this.resolveNotesRepo().getGroupByIdForUser(
      input.groupId,
      input.userId
    );
    if (!ownedGroup) {
      throw new SchoolNotFoundError('Study group not found.');
    }

    return this.runSerialized(() => {
      const course = this.data.courses.find(
        (c) => c.id === input.courseId && c.userId === input.userId && !c.isRemovedUpstream
      );
      if (!course) {
        throw new SchoolNotFoundError('Course not found.');
      }

      const existing = this.data.courseNoteGroups.find(
        (l) =>
          l.userId === input.userId &&
          l.courseId === input.courseId &&
          l.groupId === input.groupId
      );
      if (existing) {
        return {
          id: existing.id,
          userId: existing.userId,
          courseId: course.id,
          courseName: course.name,
          courseCode: course.courseCode,
          groupId: ownedGroup.id,
          groupName: ownedGroup.name,
          createdAt: existing.createdAt,
        };
      }

      const created = {
        id: crypto.randomUUID(),
        userId: input.userId,
        courseId: input.courseId,
        groupId: input.groupId,
        createdAt: new Date().toISOString(),
      };
      this.data.courseNoteGroups.push(created);
      this.persist();

      return {
        id: created.id,
        userId: created.userId,
        courseId: course.id,
        courseName: course.name,
        courseCode: course.courseCode,
        groupId: ownedGroup.id,
        groupName: ownedGroup.name,
        createdAt: created.createdAt,
      };
    });
  }

  async unlinkCourseFromGroup(input: {
    userId: string;
    courseId: string;
    groupId: string;
  }): Promise<boolean> {
    return this.runSerialized(() => {
      const idx = this.data.courseNoteGroups.findIndex(
        (l) =>
          l.userId === input.userId &&
          l.courseId === input.courseId &&
          l.groupId === input.groupId
      );
      if (idx === -1) return false;
      this.data.courseNoteGroups.splice(idx, 1);
      this.persist();
      return true;
    });
  }

  async purgeUserSchoolData(userId: string): Promise<void> {
    await this.runSerialized(() => {
      this.data.connections = this.data.connections.filter((c) => c.userId !== userId);
      this.data.syncRuns = this.data.syncRuns.filter((r) => r.userId !== userId);
      this.data.courses = this.data.courses.filter((c) => c.userId !== userId);
      this.data.assignments = this.data.assignments.filter((a) => a.userId !== userId);
      this.data.modules = this.data.modules.filter((m) => m.userId !== userId);
      this.data.moduleItems = this.data.moduleItems.filter((mi) => mi.userId !== userId);
      this.data.pages = this.data.pages.filter((p) => p.userId !== userId);
      this.data.files = this.data.files.filter((f) => f.userId !== userId);
      this.data.announcements = this.data.announcements.filter((a) => a.userId !== userId);
      this.data.externalLinks = this.data.externalLinks.filter((l) => l.userId !== userId);
      this.data.courseVisits = this.data.courseVisits.filter((v) => v.userId !== userId);
      this.data.courseNoteGroups = this.data.courseNoteGroups.filter((l) => l.userId !== userId);
      this.data.assignmentEstimates = this.data.assignmentEstimates.filter(
        (e) => e.userId !== userId
      );
      this.persist();
    });
  }
}
