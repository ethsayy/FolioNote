import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { buildNoteExcerpt } from '../../shared/noteFormat';
import type {
  DashboardSummary,
  NoteRecord,
  NoteSourceRefEntry,
  NoteSummaryRecord,
  QuotaStatus,
  StudyGroupRecord,
  StudyNote,
  TiptapDoc,
} from '../../shared/schemas';
import { resolveLocalDevBaseDir } from './localDevDir';
import { classifySupabaseError } from './supabaseError';
import { purgeSupabaseBucketPrefix } from './supabaseStorageCleanup';
import { ConflictError } from './types';
import { getServerConfig } from '../env';

export type QuotaReservationOutcome =
  | { kind: 'reserved'; reservationId: string; quota: QuotaStatus }
  | { kind: 'replay'; noteId: string; quota: QuotaStatus }
  | { kind: 'in_progress'; quota: QuotaStatus }
  | { kind: 'exhausted'; quota: QuotaStatus };

export type NoteRevisionUpdateOutcome =
  | { kind: 'updated'; note: NoteRecord }
  | { kind: 'conflict'; currentNote: NoteRecord }
  | { kind: 'not_found' };

export interface NotesRepository {
  getUtcDateKey(now?: Date): string;
  getNextUtcResetIso(now?: Date): string;
  getQuotaStatus(userId: string, dailyLimit: number, now?: Date): Promise<QuotaStatus>;

  reserveGenerationQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuotaReservationOutcome>;

  markQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    noteId: string;
  }): Promise<void>;

  releaseQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void>;

  listGroups(userId: string): Promise<StudyGroupRecord[]>;
  getGroupByIdForUser(groupId: string, userId: string): Promise<StudyGroupRecord | null>;
  createOrGetGroup(userId: string, name: string): Promise<{ group: StudyGroupRecord; created: boolean }>;
  renameGroup(input: { groupId: string; userId: string; name: string }): Promise<StudyGroupRecord | null>;
  deleteGroup(input: { groupId: string; userId: string }): Promise<boolean>;

  createNote(input: {
    id?: string;
    userId: string;
    groupId: string | null;
    title: string;
    subject: string | null;
    editorJson: TiptapDoc;
    studyNoteJson: StudyNote;
    sourceRefs: NoteSourceRefEntry[];
    formattingProfileId: string | null;
    formattingProfileName: string;
    translatedToEnglish: boolean;
  }): Promise<NoteRecord>;

  getNoteByIdForUser(noteId: string, userId: string): Promise<NoteRecord | null>;
  listNotesForUser(
    userId: string,
    filters?: {
      search?: string;
      groupId?: string | 'ungrouped' | 'all';
      sort?: 'newest' | 'oldest' | 'modified' | 'alpha';
    }
  ): Promise<NoteSummaryRecord[]>;

  updateNoteWithRevision(input: {
    noteId: string;
    userId: string;
    expectedRevision: number;
    title?: string;
    groupId?: string | null;
    editorJson?: TiptapDoc;
  }): Promise<NoteRevisionUpdateOutcome>;

  moveNotesToGroup(input: {
    noteIds: string[];
    userId: string;
    groupId: string | null;
  }): Promise<{ updatedCount: number }>;

  deleteNotesForUser(input: {
    noteIds: string[];
    userId: string;
  }): Promise<{ deletedCount: number }>;

  getDashboardSummary(userId: string, dailyLimit: number): Promise<DashboardSummary>;

  saveDocxExport(input: {
    noteId: string;
    userId: string;
    revision: number;
    buffer: Buffer;
  }): Promise<NoteRecord>;

  markDocxExportFailed(input: {
    noteId: string;
    userId: string;
    errorMessage: string;
  }): Promise<NoteRecord | null>;

  readDocxBytes(note: NoteRecord): Promise<Buffer>;
  saveNoteAssets(input: {
    noteId: string;
    userId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void>;
  readNoteAssetBytes(input: {
    noteId: string;
    userId: string;
    fileName: string;
  }): Promise<Buffer | null>;
  purgeUserNotesData(userId: string): Promise<void>;
  getTotalActiveNoteUsageCount(userId: string): Promise<number>;
  resetUserNoteLimits(userId: string): Promise<{ releasedCount: number }>;
}

function normalizeGroupName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function resolveConfinedPath(rootDir: string, relativePath: string): string {
  const normalizedRoot = path.resolve(rootDir);
  const resolved = path.resolve(normalizedRoot, relativePath);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error('Blocked unsafe storage path traversal attempt.');
  }
  return resolved;
}

export function getUtcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getNextUtcResetIso(now: Date = new Date()): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)
  ).toISOString();
}

interface LocalNotesStoreData {
  groups: Array<{
    id: string;
    userId: string;
    name: string;
    normalizedName: string;
    createdAt: string;
    updatedAt: string;
  }>;
  notes: Array<{
    id: string;
    userId: string;
    groupId: string | null;
    title: string;
    subject: string | null;
    editorJson: TiptapDoc;
    studyNoteJson: StudyNote | null;
    sourceRefs: NoteSourceRefEntry[];
    formattingProfileId: string | null;
    formattingProfileName: string;
    translatedToEnglish: boolean;
    docxStoragePath: string | null;
    docxExportStatus: 'pending' | 'ready' | 'failed';
    docxExportError: string | null;
    revision: number;
    createdAt: string;
    updatedAt: string;
  }>;
  generationUsage: Array<{
    id: string;
    userId: string;
    usageDateUtc: string;
    idempotencyKey: string;
    status: 'reserved' | 'succeeded' | 'released';
    noteId: string | null;
    createdAt: string;
  }>;
}

export class LocalDevNotesRepository implements NotesRepository {
  private readonly storeFilePath: string;
  private readonly storageRootDir: string;
  private data: LocalNotesStoreData;
  private lockChain: Promise<void> = Promise.resolve();

  constructor(baseDir?: string) {
    const resolvedBase = resolveLocalDevBaseDir(baseDir);
    this.storeFilePath = path.resolve(resolvedBase, 'notes-store.json');
    this.storageRootDir = path.resolve(resolvedBase, 'storage');
    this.data = this.load();
  }

  getUtcDateKey(now: Date = new Date()): string {
    return getUtcDateKey(now);
  }

  getNextUtcResetIso(now: Date = new Date()): string {
    return getNextUtcResetIso(now);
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

  private load(): LocalNotesStoreData {
    try {
      if (fs.existsSync(this.storeFilePath)) {
        const raw = fs.readFileSync(this.storeFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalNotesStoreData>;
        return {
          groups: Array.isArray(parsed.groups) ? parsed.groups : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          generationUsage: Array.isArray(parsed.generationUsage) ? parsed.generationUsage : [],
        };
      }
    } catch {
      // Recover cleanly if dev store is corrupted
    }
    return { groups: [], notes: [], generationUsage: [] };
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

  private buildQuotaStatusSync(userId: string, dailyLimit: number, now: Date): QuotaStatus {
    const dateKey = this.getUtcDateKey(now);
    const usedToday = this.data.generationUsage.filter(
      (u) =>
        u.userId === userId &&
        u.usageDateUtc === dateKey &&
        (u.status === 'reserved' || u.status === 'succeeded')
    ).length;

    return {
      usedToday,
      dailyLimit,
      remaining: Math.max(0, dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: this.getNextUtcResetIso(now),
    };
  }

  async getQuotaStatus(userId: string, dailyLimit: number, now: Date = new Date()): Promise<QuotaStatus> {
    return this.buildQuotaStatusSync(userId, dailyLimit, now);
  }

  async reserveGenerationQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuotaReservationOutcome> {
    return this.runSerialized(() => {
      const now = input.now ?? new Date();
      const dateKey = this.getUtcDateKey(now);

      const existing = this.data.generationUsage.find(
        (u) =>
          u.userId === input.userId &&
          u.usageDateUtc === dateKey &&
          u.idempotencyKey === input.idempotencyKey
      );

      if (existing) {
        const quota = this.buildQuotaStatusSync(input.userId, input.dailyLimit, now);
        if (existing.status === 'succeeded' && existing.noteId) {
          return { kind: 'replay', noteId: existing.noteId, quota };
        }
        if (existing.status === 'reserved') {
          return { kind: 'in_progress', quota };
        }
        if (existing.status === 'released') {
          if (quota.usedToday >= input.dailyLimit) {
            return { kind: 'exhausted', quota };
          }
          existing.status = 'reserved';
          existing.noteId = null;
          this.persist();
          return {
            kind: 'reserved',
            reservationId: existing.id,
            quota: this.buildQuotaStatusSync(input.userId, input.dailyLimit, now),
          };
        }
      }

      const currentQuota = this.buildQuotaStatusSync(input.userId, input.dailyLimit, now);
      if (currentQuota.usedToday >= input.dailyLimit) {
        return { kind: 'exhausted', quota: currentQuota };
      }

      const reservationId = crypto.randomUUID();
      this.data.generationUsage.push({
        id: reservationId,
        userId: input.userId,
        usageDateUtc: dateKey,
        idempotencyKey: input.idempotencyKey,
        status: 'reserved',
        noteId: null,
        createdAt: now.toISOString(),
      });
      this.persist();

      return {
        kind: 'reserved',
        reservationId,
        quota: this.buildQuotaStatusSync(input.userId, input.dailyLimit, now),
      };
    });
  }

  async markQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    noteId: string;
  }): Promise<void> {
    await this.runSerialized(() => {
      const entry = this.data.generationUsage.find(
        (u) => u.id === input.reservationId && u.userId === input.userId
      );
      if (!entry) return;
      entry.status = 'succeeded';
      entry.noteId = input.noteId;
      this.persist();
    });
  }

  async releaseQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void> {
    await this.runSerialized(() => {
      const entry = this.data.generationUsage.find(
        (u) => u.id === input.reservationId && u.userId === input.userId
      );
      if (!entry || entry.status !== 'reserved') return;
      entry.status = 'released';
      entry.noteId = null;
      this.persist();
    });
  }

  private toGroupRecord(
    group: LocalNotesStoreData['groups'][number],
    userId: string
  ): StudyGroupRecord {
    const noteCount = this.data.notes.filter(
      (n) => n.userId === userId && n.groupId === group.id
    ).length;
    return {
      id: group.id,
      userId: group.userId,
      name: group.name,
      noteCount,
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    };
  }

  async listGroups(userId: string): Promise<StudyGroupRecord[]> {
    return this.data.groups
      .filter((g) => g.userId === userId)
      .map((g) => this.toGroupRecord(g, userId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getGroupByIdForUser(groupId: string, userId: string): Promise<StudyGroupRecord | null> {
    const found = this.data.groups.find((g) => g.id === groupId && g.userId === userId);
    return found ? this.toGroupRecord(found, userId) : null;
  }

  async createOrGetGroup(
    userId: string,
    name: string
  ): Promise<{ group: StudyGroupRecord; created: boolean }> {
    return this.runSerialized(() => {
      const trimmed = name.trim();
      const normalized = normalizeGroupName(trimmed);
      const existing = this.data.groups.find(
        (g) => g.userId === userId && g.normalizedName === normalized
      );
      if (existing) {
        return { group: this.toGroupRecord(existing, userId), created: false };
      }

      const now = new Date().toISOString();
      const group = {
        id: crypto.randomUUID(),
        userId,
        name: trimmed,
        normalizedName: normalized,
        createdAt: now,
        updatedAt: now,
      };
      this.data.groups.push(group);
      this.persist();
      return { group: this.toGroupRecord(group, userId), created: true };
    });
  }

  async renameGroup(input: {
    groupId: string;
    userId: string;
    name: string;
  }): Promise<StudyGroupRecord | null> {
    return this.runSerialized(() => {
      const target = this.data.groups.find(
        (g) => g.id === input.groupId && g.userId === input.userId
      );
      if (!target) return null;

      const trimmed = input.name.trim();
      const normalized = normalizeGroupName(trimmed);
      const duplicate = this.data.groups.find(
        (g) =>
          g.userId === input.userId &&
          g.id !== input.groupId &&
          g.normalizedName === normalized
      );
      if (duplicate) {
        throw new ConflictError('A study group with this name already exists.');
      }

      target.name = trimmed;
      target.normalizedName = normalized;
      target.updatedAt = new Date().toISOString();
      this.persist();
      return this.toGroupRecord(target, input.userId);
    });
  }

  async deleteGroup(input: { groupId: string; userId: string }): Promise<boolean> {
    return this.runSerialized(() => {
      const idx = this.data.groups.findIndex(
        (g) => g.id === input.groupId && g.userId === input.userId
      );
      if (idx === -1) return false;

      this.data.groups.splice(idx, 1);
      const now = new Date().toISOString();
      for (const note of this.data.notes) {
        if (note.userId === input.userId && note.groupId === input.groupId) {
          note.groupId = null;
          note.updatedAt = now;
        }
      }
      this.persist();
      return true;
    });
  }

  private hydrateNote(raw: LocalNotesStoreData['notes'][number]): NoteRecord {
    const group = raw.groupId
      ? this.data.groups.find((g) => g.id === raw.groupId && g.userId === raw.userId)
      : null;
    return {
      ...raw,
      groupName: group?.name ?? null,
    };
  }

  private summarizeNote(raw: LocalNotesStoreData['notes'][number]): NoteSummaryRecord {
    const group = raw.groupId
      ? this.data.groups.find((g) => g.id === raw.groupId && g.userId === raw.userId)
      : null;
    const sourceFileNames = Array.from(new Set(raw.sourceRefs.map((r) => r.fileName)));
    return {
      id: raw.id,
      userId: raw.userId,
      groupId: raw.groupId,
      groupName: group?.name ?? null,
      title: raw.title,
      subject: raw.subject,
      formattingProfileName: raw.formattingProfileName,
      translatedToEnglish: raw.translatedToEnglish,
      docxExportStatus: raw.docxExportStatus,
      sourceFileNames,
      excerpt: buildNoteExcerpt(raw.editorJson),
      revision: raw.revision,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    };
  }

  async createNote(input: {
    id?: string;
    userId: string;
    groupId: string | null;
    title: string;
    subject: string | null;
    editorJson: TiptapDoc;
    studyNoteJson: StudyNote;
    sourceRefs: NoteSourceRefEntry[];
    formattingProfileId: string | null;
    formattingProfileName: string;
    translatedToEnglish: boolean;
  }): Promise<NoteRecord> {
    return this.runSerialized(() => {
      const now = new Date().toISOString();
      const record: LocalNotesStoreData['notes'][number] = {
        id: input.id ?? crypto.randomUUID(),
        userId: input.userId,
        groupId: input.groupId,
        title: input.title,
        subject: input.subject,
        editorJson: input.editorJson,
        studyNoteJson: input.studyNoteJson,
        sourceRefs: input.sourceRefs,
        formattingProfileId: input.formattingProfileId,
        formattingProfileName: input.formattingProfileName,
        translatedToEnglish: input.translatedToEnglish,
        docxStoragePath: null,
        docxExportStatus: 'pending',
        docxExportError: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.data.notes.push(record);
      this.persist();
      return this.hydrateNote(record);
    });
  }

  async getNoteByIdForUser(noteId: string, userId: string): Promise<NoteRecord | null> {
    const found = this.data.notes.find((n) => n.id === noteId && n.userId === userId);
    return found ? this.hydrateNote(found) : null;
  }

  async listNotesForUser(
    userId: string,
    filters: {
      search?: string;
      groupId?: string | 'ungrouped' | 'all';
      sort?: 'newest' | 'oldest' | 'modified' | 'alpha';
    } = {}
  ): Promise<NoteSummaryRecord[]> {
    const query = filters.search?.trim().toLowerCase() ?? '';
    const groupFilter = filters.groupId ?? 'all';
    const sort = filters.sort ?? 'newest';

    let matched = this.data.notes.filter((n) => n.userId === userId);

    if (groupFilter === 'ungrouped') {
      matched = matched.filter((n) => n.groupId === null);
    } else if (groupFilter !== 'all') {
      matched = matched.filter((n) => n.groupId === groupFilter);
    }

    if (query) {
      matched = matched.filter((n) => {
        if (n.title.toLowerCase().includes(query)) return true;
        if (n.subject && n.subject.toLowerCase().includes(query)) return true;
        return buildNoteExcerpt(n.editorJson, 2000).toLowerCase().includes(query);
      });
    }

    matched.sort((a, b) => {
      switch (sort) {
        case 'oldest':
          return Date.parse(a.createdAt) - Date.parse(b.createdAt);
        case 'modified':
          return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        case 'alpha':
          return a.title.localeCompare(b.title);
        case 'newest':
        default:
          return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      }
    });

    return matched.map((n) => this.summarizeNote(n));
  }

  async updateNoteWithRevision(input: {
    noteId: string;
    userId: string;
    expectedRevision: number;
    title?: string;
    groupId?: string | null;
    editorJson?: TiptapDoc;
  }): Promise<NoteRevisionUpdateOutcome> {
    return this.runSerialized(() => {
      const note = this.data.notes.find(
        (n) => n.id === input.noteId && n.userId === input.userId
      );
      if (!note) {
        return { kind: 'not_found' };
      }

      if (note.revision !== input.expectedRevision) {
        return { kind: 'conflict', currentNote: this.hydrateNote(note) };
      }

      if (input.groupId) {
        const ownedGroup = this.data.groups.find(
          (g) => g.id === input.groupId && g.userId === input.userId
        );
        if (!ownedGroup) {
          throw new Error('Selected study group was not found.');
        }
      }

      if (input.title !== undefined) {
        note.title = input.title.trim();
      }
      if (input.groupId !== undefined) {
        note.groupId = input.groupId;
      }
      if (input.editorJson !== undefined) {
        note.editorJson = input.editorJson;
      }

      note.revision += 1;
      note.docxExportStatus = 'pending';
      note.docxExportError = null;
      note.updatedAt = new Date().toISOString();
      this.persist();

      return { kind: 'updated', note: this.hydrateNote(note) };
    });
  }

  async moveNotesToGroup(input: {
    noteIds: string[];
    userId: string;
    groupId: string | null;
  }): Promise<{ updatedCount: number }> {
    return this.runSerialized(() => {
      if (input.groupId) {
        const ownedGroup = this.data.groups.find(
          (g) => g.id === input.groupId && g.userId === input.userId
        );
        if (!ownedGroup) {
          throw new Error('Selected study group was not found.');
        }
      }

      const idSet = new Set(input.noteIds);
      const now = new Date().toISOString();
      let updatedCount = 0;

      for (const note of this.data.notes) {
        if (note.userId === input.userId && idSet.has(note.id)) {
          note.groupId = input.groupId;
          note.updatedAt = now;
          updatedCount += 1;
        }
      }

      if (updatedCount > 0) {
        this.persist();
      }
      return { updatedCount };
    });
  }

  async deleteNotesForUser(input: {
    noteIds: string[];
    userId: string;
  }): Promise<{ deletedCount: number }> {
    return this.runSerialized(() => {
      const idSet = new Set(input.noteIds);
      const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
      const pathsToRemove: string[] = [];
      const kept: LocalNotesStoreData['notes'] = [];
      let deletedCount = 0;

      for (const note of this.data.notes) {
        if (note.userId === input.userId && idSet.has(note.id)) {
          deletedCount += 1;
          if (note.docxStoragePath) {
            pathsToRemove.push(note.docxStoragePath);
          }
        } else {
          kept.push(note);
        }
      }

      if (deletedCount > 0) {
        this.data.notes = kept;
        this.persist();
      }

      for (const relPath of pathsToRemove) {
        try {
          const abs = resolveConfinedPath(bucketRoot, relPath);
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } catch {
          // Ignore missing or already cleaned file
        }
      }

      for (const noteId of input.noteIds) {
        try {
          const assetsDir = resolveConfinedPath(
            bucketRoot,
            path.posix.join(input.userId, 'assets', noteId)
          );
          if (fs.existsSync(assetsDir)) {
            fs.rmSync(assetsDir, { recursive: true, force: true });
          }
        } catch {
          // Ignore asset cleanup errors
        }
      }

      return { deletedCount };
    });
  }

  async getDashboardSummary(userId: string, dailyLimit: number): Promise<DashboardSummary> {
    const quota = await this.getQuotaStatus(userId, dailyLimit);
    const userNotes = this.data.notes.filter((n) => n.userId === userId);
    const recentNotes = [...userNotes]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 3)
      .map((n) => this.summarizeNote(n));
    const groups = await this.listGroups(userId);
    const topGroups = [...groups]
      .filter((g) => g.noteCount > 0)
      .sort((a, b) => b.noteCount - a.noteCount || a.name.localeCompare(b.name))
      .slice(0, 3);

    return {
      quota,
      totalNotes: userNotes.length,
      recentNotes,
      topGroups,
      groups,
    };
  }

  async saveDocxExport(input: {
    noteId: string;
    userId: string;
    revision: number;
    buffer: Buffer;
  }): Promise<NoteRecord> {
    const relPath = path.posix.join(input.userId, input.noteId, `rev-${input.revision}.docx`);
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
    const targetFile = resolveConfinedPath(bucketRoot, relPath);
    fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(targetFile, input.buffer, { mode: 0o600 });

    return this.runSerialized(() => {
      const note = this.data.notes.find(
        (n) => n.id === input.noteId && n.userId === input.userId
      );
      if (!note) {
        try {
          if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
        } catch {
          // Ignore cleanup error
        }
        throw new Error('Note not found.');
      }

      if (note.revision > input.revision) {
        try {
          if (note.docxStoragePath !== relPath && fs.existsSync(targetFile)) {
            fs.unlinkSync(targetFile);
          }
        } catch {
          // Ignore stale cleanup error
        }
        return this.hydrateNote(note);
      }

      const prevPath = note.docxStoragePath;
      note.docxStoragePath = relPath;
      note.docxExportStatus = 'ready';
      note.docxExportError = null;
      this.persist();

      if (prevPath && prevPath !== relPath) {
        try {
          const prevAbs = resolveConfinedPath(bucketRoot, prevPath);
          if (fs.existsSync(prevAbs)) fs.unlinkSync(prevAbs);
        } catch {
          // Ignore stale cleanup failure
        }
      }
      return this.hydrateNote(note);
    });
  }

  async markDocxExportFailed(input: {
    noteId: string;
    userId: string;
    errorMessage: string;
  }): Promise<NoteRecord | null> {
    return this.runSerialized(() => {
      const note = this.data.notes.find(
        (n) => n.id === input.noteId && n.userId === input.userId
      );
      if (!note) return null;
      note.docxExportStatus = 'failed';
      note.docxExportError = input.errorMessage.slice(0, 300);
      this.persist();
      return this.hydrateNote(note);
    });
  }

  async readDocxBytes(note: NoteRecord): Promise<Buffer> {
    if (!note.docxStoragePath) {
      throw new Error('DOCX export has not been generated for this note yet.');
    }
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
    const filePath = resolveConfinedPath(bucketRoot, note.docxStoragePath);
    if (!fs.existsSync(filePath)) {
      throw new Error('DOCX file was not found in storage. Click Retry DOCX export.');
    }
    return fs.readFileSync(filePath);
  }

  async saveNoteAssets(input: {
    noteId: string;
    userId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void> {
    if (input.assets.length === 0) return;
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
    const assetsDir = resolveConfinedPath(
      bucketRoot,
      path.posix.join(input.userId, 'assets', input.noteId)
    );
    fs.mkdirSync(assetsDir, { recursive: true, mode: 0o700 });
    for (const asset of input.assets) {
      const target = resolveConfinedPath(assetsDir, asset.fileName);
      fs.writeFileSync(target, asset.bytes, { mode: 0o600 });
    }
  }

  async readNoteAssetBytes(input: {
    noteId: string;
    userId: string;
    fileName: string;
  }): Promise<Buffer | null> {
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
    const assetPath = resolveConfinedPath(
      bucketRoot,
      path.posix.join(input.userId, 'assets', input.noteId, input.fileName)
    );
    if (!fs.existsSync(assetPath)) return null;
    return fs.readFileSync(assetPath);
  }

  async purgeUserNotesData(userId: string): Promise<void> {
    await this.runSerialized(() => {
      const bucketRoot = resolveConfinedPath(this.storageRootDir, 'note-exports');
      const userNotes = this.data.notes.filter((n) => n.userId === userId);
      for (const note of userNotes) {
        if (note.docxStoragePath) {
          try {
            const abs = resolveConfinedPath(bucketRoot, note.docxStoragePath);
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
          } catch {
            // Ignore already removed file
          }
        }
      }

      const userExportDir = resolveConfinedPath(bucketRoot, userId);
      if (fs.existsSync(userExportDir)) {
        fs.rmSync(userExportDir, { recursive: true, force: true });
      }

      const prevNotes = this.data.notes.length;
      const prevGroups = this.data.groups.length;
      const prevUsage = this.data.generationUsage.length;

      this.data.notes = this.data.notes.filter((n) => n.userId !== userId);
      this.data.groups = this.data.groups.filter((g) => g.userId !== userId);
      this.data.generationUsage = this.data.generationUsage.filter((u) => u.userId !== userId);

      if (
        this.data.notes.length !== prevNotes ||
        this.data.groups.length !== prevGroups ||
        this.data.generationUsage.length !== prevUsage
      ) {
        this.persist();
      }
    });
  }

  async getTotalActiveNoteUsageCount(userId: string): Promise<number> {
    return this.data.generationUsage.filter(
      (u) => u.userId === userId && (u.status === 'reserved' || u.status === 'succeeded')
    ).length;
  }

  async resetUserNoteLimits(userId: string): Promise<{ releasedCount: number }> {
    return this.runSerialized(() => {
      let releasedCount = 0;
      for (const entry of this.data.generationUsage) {
        if (entry.userId === userId && (entry.status === 'reserved' || entry.status === 'succeeded')) {
          entry.status = 'released';
          entry.noteId = null;
          releasedCount += 1;
        }
      }
      if (releasedCount > 0) {
        this.persist();
      }
      return { releasedCount };
    });
  }
}

export class SupabaseNotesRepository implements NotesRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  getUtcDateKey(now: Date = new Date()): string {
    return getUtcDateKey(now);
  }

  getNextUtcResetIso(now: Date = new Date()): string {
    return getNextUtcResetIso(now);
  }

  async getQuotaStatus(userId: string, dailyLimit: number, now: Date = new Date()): Promise<QuotaStatus> {
    const dateKey = this.getUtcDateKey(now);
    const { count, error } = await this.client
      .from('generation_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('usage_date_utc', dateKey)
      .in('status', ['reserved', 'succeeded']);

    if (error) {
      throw new Error(`Failed to read daily quota: ${error.message}`);
    }

    const usedToday = count ?? 0;
    return {
      usedToday,
      dailyLimit,
      remaining: Math.max(0, dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: this.getNextUtcResetIso(now),
    };
  }

  async reserveGenerationQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuotaReservationOutcome> {
    const now = input.now ?? new Date();
    const dateKey = this.getUtcDateKey(now);

    const { data, error } = await this.client.rpc('reserve_generation_quota', {
      p_user_id: input.userId,
      p_usage_date_utc: dateKey,
      p_idempotency_key: input.idempotencyKey,
      p_daily_limit: input.dailyLimit,
    });

    if (error) {
      throw new Error(`Failed to reserve generation quota: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.outcome !== 'string') {
      throw new Error('Quota reservation RPC returned an invalid response.');
    }

    const usedToday = Number(row.used_count ?? 0);
    const quota: QuotaStatus = {
      usedToday,
      dailyLimit: input.dailyLimit,
      remaining: Math.max(0, input.dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: this.getNextUtcResetIso(now),
    };

    if (row.outcome === 'replay' && row.existing_note_id) {
      return { kind: 'replay', noteId: String(row.existing_note_id), quota };
    }
    if (row.outcome === 'in_progress') {
      return { kind: 'in_progress', quota };
    }
    if (row.outcome === 'exhausted') {
      return { kind: 'exhausted', quota };
    }
    return {
      kind: 'reserved',
      reservationId: String(row.reservation_id),
      quota,
    };
  }

  async markQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    noteId: string;
  }): Promise<void> {
    const { error } = await this.client
      .from('generation_usage')
      .update({ status: 'succeeded', note_id: input.noteId })
      .eq('id', input.reservationId)
      .eq('user_id', input.userId);

    if (error) {
      throw new Error(`Failed to finalize quota usage: ${error.message}`);
    }
  }

  async releaseQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void> {
    await this.client
      .from('generation_usage')
      .update({ status: 'released', note_id: null })
      .eq('id', input.reservationId)
      .eq('user_id', input.userId)
      .eq('status', 'reserved');
  }

  async listGroups(userId: string): Promise<StudyGroupRecord[]> {
    const { data: groups, error } = await this.client
      .from('groups')
      .select('id, user_id, name, created_at, updated_at')
      .eq('user_id', userId)
      .order('name', { ascending: true });

    if (error) {
      throw new Error(`Failed to list study groups: ${error.message}`);
    }

    const { data: noteGroups } = await this.client
      .from('notes')
      .select('group_id')
      .eq('user_id', userId)
      .not('group_id', 'is', null);

    const counts = new Map<string, number>();
    for (const row of noteGroups ?? []) {
      if (row.group_id) {
        counts.set(row.group_id, (counts.get(row.group_id) ?? 0) + 1);
      }
    }

    return (groups ?? []).map((g) => ({
      id: g.id,
      userId: g.user_id,
      name: g.name,
      noteCount: counts.get(g.id) ?? 0,
      createdAt: g.created_at,
      updatedAt: g.updated_at,
    }));
  }

  async getGroupByIdForUser(groupId: string, userId: string): Promise<StudyGroupRecord | null> {
    const { data, error } = await this.client
      .from('groups')
      .select('id, user_id, name, created_at, updated_at')
      .eq('id', groupId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load study group: ${error.message}`);
    }
    if (!data) return null;

    const { count } = await this.client
      .from('notes')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('group_id', groupId);

    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      noteCount: count ?? 0,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async createOrGetGroup(
    userId: string,
    name: string
  ): Promise<{ group: StudyGroupRecord; created: boolean }> {
    const trimmed = name.trim();
    const normalized = normalizeGroupName(trimmed);

    const { data: existing } = await this.client
      .from('groups')
      .select('id, user_id, name, created_at, updated_at')
      .eq('user_id', userId)
      .eq('normalized_name', normalized)
      .maybeSingle();

    if (existing) {
      return {
        group: {
          id: existing.id,
          userId: existing.user_id,
          name: existing.name,
          noteCount: 0,
          createdAt: existing.created_at,
          updatedAt: existing.updated_at,
        },
        created: false,
      };
    }

    const { data, error } = await this.client
      .from('groups')
      .insert({
        user_id: userId,
        name: trimmed,
        normalized_name: normalized,
      })
      .select('id, user_id, name, created_at, updated_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new ConflictError('A study group with this name already exists.');
      }
      throw classifySupabaseError('Failed to create study group', error);
    }

    return {
      group: {
        id: data.id,
        userId: data.user_id,
        name: data.name,
        noteCount: 0,
        createdAt: data.created_at,
        updatedAt: data.updated_at,
      },
      created: true,
    };
  }

  async renameGroup(input: {
    groupId: string;
    userId: string;
    name: string;
  }): Promise<StudyGroupRecord | null> {
    const trimmed = input.name.trim();
    const normalized = normalizeGroupName(trimmed);

    const { data, error } = await this.client
      .from('groups')
      .update({
        name: trimmed,
        normalized_name: normalized,
      })
      .eq('id', input.groupId)
      .eq('user_id', input.userId)
      .select('id, user_id, name, created_at, updated_at')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') {
        throw new ConflictError('A study group with this name already exists.');
      }
      throw classifySupabaseError('Failed to rename study group', error);
    }
    if (!data) return null;

    const { count } = await this.client
      .from('notes')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', input.userId)
      .eq('group_id', input.groupId);

    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      noteCount: count ?? 0,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async deleteGroup(input: { groupId: string; userId: string }): Promise<boolean> {
    const { data, error } = await this.client
      .from('groups')
      .delete()
      .eq('id', input.groupId)
      .eq('user_id', input.userId)
      .select('id');

    if (error) {
      throw classifySupabaseError('Failed to delete study group', error);
    }
    return Array.isArray(data) && data.length > 0;
  }

  private mapSupabaseNote(row: Record<string, unknown>, groupName: string | null): NoteRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      groupId: row.group_id ? String(row.group_id) : null,
      groupName,
      title: String(row.title),
      subject: row.subject ? String(row.subject) : null,
      editorJson: row.editor_json as TiptapDoc,
      studyNoteJson: (row.study_note_json as StudyNote | null) ?? null,
      sourceRefs: Array.isArray(row.source_refs_json)
        ? (row.source_refs_json as NoteSourceRefEntry[])
        : [],
      formattingProfileId: row.formatting_profile_id ? String(row.formatting_profile_id) : null,
      formattingProfileName: String(row.formatting_profile_name ?? 'Default Study Notes'),
      translatedToEnglish: Boolean(row.translated_to_english),
      docxStoragePath: row.docx_storage_path ? String(row.docx_storage_path) : null,
      docxExportStatus:
        (row.docx_export_status as NoteRecord['docxExportStatus']) ?? 'pending',
      docxExportError: row.docx_export_error ? String(row.docx_export_error) : null,
      revision: Number(row.revision ?? 1),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async createNote(input: {
    id?: string;
    userId: string;
    groupId: string | null;
    title: string;
    subject: string | null;
    editorJson: TiptapDoc;
    studyNoteJson: StudyNote;
    sourceRefs: NoteSourceRefEntry[];
    formattingProfileId: string | null;
    formattingProfileName: string;
    translatedToEnglish: boolean;
  }): Promise<NoteRecord> {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const safeProfileUuid =
      input.formattingProfileId && uuidRegex.test(input.formattingProfileId)
        ? input.formattingProfileId
        : null;

    const { data, error } = await this.client
      .from('notes')
      .insert({
        ...(input.id ? { id: input.id } : {}),
        user_id: input.userId,
        group_id: input.groupId,
        title: input.title,
        subject: input.subject,
        editor_json: input.editorJson,
        study_note_json: input.studyNoteJson,
        source_refs_json: input.sourceRefs,
        formatting_profile_id: safeProfileUuid,
        formatting_profile_name: input.formattingProfileName,
        translated_to_english: input.translatedToEnglish,
        docx_export_status: 'pending',
        revision: 1,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`Failed to save study note: ${error?.message ?? 'DB error'}`);
    }

    const group = input.groupId
      ? await this.getGroupByIdForUser(input.groupId, input.userId)
      : null;

    return this.mapSupabaseNote(data as Record<string, unknown>, group?.name ?? null);
  }

  async getNoteByIdForUser(noteId: string, userId: string): Promise<NoteRecord | null> {
    const { data, error } = await this.client
      .from('notes')
      .select('*')
      .eq('id', noteId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load note: ${error.message}`);
    }
    if (!data) return null;

    const row = data as Record<string, unknown>;
    const group = row.group_id
      ? await this.getGroupByIdForUser(String(row.group_id), userId)
      : null;
    return this.mapSupabaseNote(row, group?.name ?? null);
  }

  private async listSlimNotesAndGroups(
    userId: string,
    filters: {
      search?: string;
      groupId?: string | 'ungrouped' | 'all';
      sort?: 'newest' | 'oldest' | 'modified' | 'alpha';
    } = {}
  ): Promise<{ summaries: NoteSummaryRecord[]; groups: StudyGroupRecord[] }> {
    let query = this.client
      .from('notes')
      .select(
        'id, user_id, group_id, title, subject, editor_json, source_refs_json, formatting_profile_id, formatting_profile_name, translated_to_english, docx_storage_path, docx_export_status, docx_export_error, revision, created_at, updated_at'
      )
      .eq('user_id', userId);

    if (filters.groupId === 'ungrouped') {
      query = query.is('group_id', null);
    } else if (filters.groupId && filters.groupId !== 'all') {
      query = query.eq('group_id', filters.groupId);
    }

    switch (filters.sort) {
      case 'oldest':
        query = query.order('created_at', { ascending: true });
        break;
      case 'modified':
        query = query.order('updated_at', { ascending: false });
        break;
      case 'alpha':
        query = query.order('title', { ascending: true });
        break;
      case 'newest':
      default:
        query = query.order('created_at', { ascending: false });
        break;
    }

    const [{ data, error }, groups] = await Promise.all([query, this.listGroups(userId)]);
    if (error) {
      throw new Error(`Failed to list notes: ${error.message}`);
    }

    const groupNames = new Map(groups.map((g) => [g.id, g.name]));
    const searchLower = filters.search?.trim().toLowerCase() ?? '';

    const summaries: NoteSummaryRecord[] = [];
    for (const raw of (data ?? []) as Array<Record<string, unknown>>) {
      const note = this.mapSupabaseNote(
        raw,
        raw.group_id ? groupNames.get(String(raw.group_id)) ?? null : null
      );
      const excerpt = buildNoteExcerpt(note.editorJson);
      if (searchLower) {
        const matches =
          note.title.toLowerCase().includes(searchLower) ||
          (note.subject && note.subject.toLowerCase().includes(searchLower)) ||
          buildNoteExcerpt(note.editorJson, 2000).toLowerCase().includes(searchLower);
        if (!matches) continue;
      }
      summaries.push({
        id: note.id,
        userId: note.userId,
        groupId: note.groupId,
        groupName: note.groupName,
        title: note.title,
        subject: note.subject,
        formattingProfileName: note.formattingProfileName,
        translatedToEnglish: note.translatedToEnglish,
        docxExportStatus: note.docxExportStatus,
        sourceFileNames: Array.from(new Set(note.sourceRefs.map((r) => r.fileName))),
        excerpt,
        revision: note.revision,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      });
    }

    return { summaries, groups };
  }

  async listNotesForUser(
    userId: string,
    filters: {
      search?: string;
      groupId?: string | 'ungrouped' | 'all';
      sort?: 'newest' | 'oldest' | 'modified' | 'alpha';
    } = {}
  ): Promise<NoteSummaryRecord[]> {
    const { summaries } = await this.listSlimNotesAndGroups(userId, filters);
    return summaries;
  }

  async updateNoteWithRevision(input: {
    noteId: string;
    userId: string;
    expectedRevision: number;
    title?: string;
    groupId?: string | null;
    editorJson?: TiptapDoc;
  }): Promise<NoteRevisionUpdateOutcome> {
    if (input.groupId) {
      const ownedGroup = await this.getGroupByIdForUser(input.groupId, input.userId);
      if (!ownedGroup) {
        throw new Error('Selected study group was not found.');
      }
    }

    const patch: Record<string, unknown> = {
      revision: input.expectedRevision + 1,
      docx_export_status: 'pending',
      docx_export_error: null,
    };
    if (input.title !== undefined) {
      patch.title = input.title.trim();
    }
    if (input.groupId !== undefined) {
      patch.group_id = input.groupId;
    }
    if (input.editorJson !== undefined) {
      patch.editor_json = input.editorJson;
    }

    const { data, error } = await this.client
      .from('notes')
      .update(patch)
      .eq('id', input.noteId)
      .eq('user_id', input.userId)
      .eq('revision', input.expectedRevision)
      .select('*')
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to save study note', error);
    }

    if (!data) {
      const currentNote = await this.getNoteByIdForUser(input.noteId, input.userId);
      if (!currentNote) {
        return { kind: 'not_found' };
      }
      return { kind: 'conflict', currentNote };
    }

    const row = data as Record<string, unknown>;
    const group = row.group_id
      ? await this.getGroupByIdForUser(String(row.group_id), input.userId)
      : null;

    return {
      kind: 'updated',
      note: this.mapSupabaseNote(row, group?.name ?? null),
    };
  }

  async moveNotesToGroup(input: {
    noteIds: string[];
    userId: string;
    groupId: string | null;
  }): Promise<{ updatedCount: number }> {
    const uniqueIds = Array.from(new Set(input.noteIds));
    if (uniqueIds.length === 0) return { updatedCount: 0 };

    if (input.groupId) {
      const ownedGroup = await this.getGroupByIdForUser(input.groupId, input.userId);
      if (!ownedGroup) {
        throw new Error('Selected study group was not found.');
      }
    }

    const { data, error } = await this.client
      .from('notes')
      .update({ group_id: input.groupId })
      .in('id', uniqueIds)
      .eq('user_id', input.userId)
      .select('id');

    if (error) {
      throw classifySupabaseError('Failed to move notes', error);
    }
    return { updatedCount: Array.isArray(data) ? data.length : 0 };
  }

  async deleteNotesForUser(input: {
    noteIds: string[];
    userId: string;
  }): Promise<{ deletedCount: number }> {
    const uniqueIds = Array.from(new Set(input.noteIds));
    if (uniqueIds.length === 0) return { deletedCount: 0 };

    const { data: existingRows, error: selectErr } = await this.client
      .from('notes')
      .select('id, docx_storage_path')
      .in('id', uniqueIds)
      .eq('user_id', input.userId);

    if (selectErr) {
      throw classifySupabaseError('Failed to load notes for deletion', selectErr);
    }

    const rows = existingRows ?? [];
    if (rows.length === 0) {
      return { deletedCount: 0 };
    }

    const ownedIds = rows.map((r) => String(r.id));
    const storagePaths = rows
      .map((r) => (r.docx_storage_path ? String(r.docx_storage_path) : null))
      .filter((p): p is string => Boolean(p));

    const { error: deleteErr } = await this.client
      .from('notes')
      .delete()
      .in('id', ownedIds)
      .eq('user_id', input.userId);

    if (deleteErr) {
      throw classifySupabaseError('Failed to delete notes', deleteErr);
    }

    if (storagePaths.length > 0) {
      await this.client.storage.from('note-exports').remove(storagePaths).catch(() => {});
    }

    await Promise.all(
      ownedIds.map((noteId) =>
        purgeSupabaseBucketPrefix(this.client, 'note-exports', `${input.userId}/assets/${noteId}`, []).catch(
          () => {}
        )
      )
    );

    return { deletedCount: ownedIds.length };
  }

  async getDashboardSummary(userId: string, dailyLimit: number): Promise<DashboardSummary> {
    const [quota, { summaries: allNotes, groups }] = await Promise.all([
      this.getQuotaStatus(userId, dailyLimit),
      this.listSlimNotesAndGroups(userId, { sort: 'modified' }),
    ]);

    const topGroups = [...groups]
      .filter((g) => g.noteCount > 0)
      .sort((a, b) => b.noteCount - a.noteCount || a.name.localeCompare(b.name))
      .slice(0, 3);

    return {
      quota,
      totalNotes: allNotes.length,
      recentNotes: allNotes.slice(0, 3),
      topGroups,
      groups,
    };
  }

  async saveDocxExport(input: {
    noteId: string;
    userId: string;
    revision: number;
    buffer: Buffer;
  }): Promise<NoteRecord> {
    const existing = await this.getNoteByIdForUser(input.noteId, input.userId);
    if (!existing) {
      throw new Error('Note not found.');
    }

    const storagePath = `${input.userId}/${input.noteId}/rev-${input.revision}.docx`;
    const { error: uploadErr } = await this.client.storage
      .from('note-exports')
      .upload(storagePath, input.buffer, {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        upsert: true,
      });

    if (uploadErr) {
      throw new Error(`Failed to upload DOCX export: ${uploadErr.message}`);
    }

    const { data: updatedRow, error: updErr } = await this.client
      .from('notes')
      .update({
        docx_storage_path: storagePath,
        docx_export_status: 'ready',
        docx_export_error: null,
      })
      .eq('id', input.noteId)
      .eq('user_id', input.userId)
      .lte('revision', input.revision)
      .select('id')
      .maybeSingle();

    if (updErr) {
      throw classifySupabaseError('Failed to record DOCX export path', updErr);
    }

    if (!updatedRow) {
      if (existing.docxStoragePath !== storagePath) {
        await this.client.storage.from('note-exports').remove([storagePath]).catch(() => {});
      }
      return (await this.getNoteByIdForUser(input.noteId, input.userId))!;
    }

    if (existing.docxStoragePath && existing.docxStoragePath !== storagePath) {
      await this.client.storage.from('note-exports').remove([existing.docxStoragePath]).catch(() => {});
    }

    return (await this.getNoteByIdForUser(input.noteId, input.userId))!;
  }

  async markDocxExportFailed(input: {
    noteId: string;
    userId: string;
    errorMessage: string;
  }): Promise<NoteRecord | null> {
    await this.client
      .from('notes')
      .update({
        docx_export_status: 'failed',
        docx_export_error: input.errorMessage.slice(0, 300),
      })
      .eq('id', input.noteId)
      .eq('user_id', input.userId);

    return this.getNoteByIdForUser(input.noteId, input.userId);
  }

  async readDocxBytes(note: NoteRecord): Promise<Buffer> {
    if (!note.docxStoragePath) {
      throw new Error('DOCX export has not been generated for this note yet.');
    }
    const { data, error } = await this.client.storage
      .from('note-exports')
      .download(note.docxStoragePath);
    if (error || !data) {
      throw new Error(`DOCX file not found in storage: ${error?.message ?? 'Missing'}`);
    }
    return Buffer.from(await data.arrayBuffer());
  }

  async saveNoteAssets(input: {
    noteId: string;
    userId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void> {
    for (const asset of input.assets) {
      const storagePath = `${input.userId}/assets/${input.noteId}/${asset.fileName}`;
      const { error } = await this.client.storage
        .from('note-exports')
        .upload(storagePath, asset.bytes, {
          contentType: asset.mimeType,
          upsert: true,
        });
      if (error) {
        throw new Error(`Failed to persist note image asset: ${error.message}`);
      }
    }
  }

  async readNoteAssetBytes(input: {
    noteId: string;
    userId: string;
    fileName: string;
  }): Promise<Buffer | null> {
    const storagePath = `${input.userId}/assets/${input.noteId}/${input.fileName}`;
    const { data, error } = await this.client.storage
      .from('note-exports')
      .download(storagePath);
    if (error || !data) {
      return null;
    }
    return Buffer.from(await data.arrayBuffer());
  }

  async purgeUserNotesData(userId: string): Promise<void> {
    const { data: noteRows, error: selectErr } = await this.client
      .from('notes')
      .select('docx_storage_path')
      .eq('user_id', userId);

    if (selectErr) {
      throw classifySupabaseError('Failed to list user notes for deletion', selectErr);
    }

    const docxPaths = (noteRows ?? [])
      .map((r) => (r.docx_storage_path ? String(r.docx_storage_path) : ''))
      .filter(Boolean);

    await purgeSupabaseBucketPrefix(this.client, 'note-exports', userId, docxPaths);

    const { error: delUsageErr } = await this.client
      .from('generation_usage')
      .delete()
      .eq('user_id', userId);
    if (delUsageErr) {
      throw classifySupabaseError('Failed to delete generation usage records', delUsageErr);
    }

    const { error: delNotesErr } = await this.client
      .from('notes')
      .delete()
      .eq('user_id', userId);
    if (delNotesErr) {
      throw classifySupabaseError('Failed to delete user notes', delNotesErr);
    }

    const { error: delGroupsErr } = await this.client
      .from('groups')
      .delete()
      .eq('user_id', userId);
    if (delGroupsErr) {
      throw classifySupabaseError('Failed to delete user groups', delGroupsErr);
    }
  }

  async getTotalActiveNoteUsageCount(userId: string): Promise<number> {
    const { count, error } = await this.client
      .from('generation_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .in('status', ['reserved', 'succeeded']);

    if (error) {
      throw classifySupabaseError('Failed to count active note usage', error);
    }
    return count ?? 0;
  }

  async resetUserNoteLimits(userId: string): Promise<{ releasedCount: number }> {
    const { data, error } = await this.client
      .from('generation_usage')
      .update({ status: 'released', note_id: null })
      .eq('user_id', userId)
      .in('status', ['reserved', 'succeeded'])
      .select('id');

    if (error) {
      throw classifySupabaseError('Failed to reset user note limits', error);
    }

    return { releasedCount: Array.isArray(data) ? data.length : 0 };
  }
}

export function createNotesRepository(): NotesRepository {
  const config = getServerConfig();
  if (config.backendMode === 'supabase') {
    return new SupabaseNotesRepository(config.supabaseUrl, config.supabaseServiceRoleKey);
  }
  return new LocalDevNotesRepository();
}
