import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  QuotaStatus,
  QuizAttemptPayload,
  QuizAttemptRecord,
  QuizAttemptSummary,
  QuizQuestion,
  QuizQuestionType,
  QuizRecord,
  QuizSummaryRecord,
} from '../../shared/schemas';
import { getServerConfig } from '../env';
import { resolveLocalDevBaseDir } from './localDevDir';
import { getNextUtcResetIso, getUtcDateKey } from './notesRepo';
import { classifySupabaseError } from './supabaseError';

export type QuizQuotaReservationOutcome =
  | { kind: 'reserved'; reservationId: string; quota: QuotaStatus }
  | { kind: 'replay'; quizId: string; quota: QuotaStatus }
  | { kind: 'in_progress'; quota: QuotaStatus }
  | { kind: 'exhausted'; quota: QuotaStatus };

export interface QuizzesRepository {
  getQuizQuotaStatus(userId: string, dailyLimit: number, now?: Date): Promise<QuotaStatus>;

  reserveQuizQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuizQuotaReservationOutcome>;

  markQuizQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    quizId: string;
  }): Promise<void>;

  releaseQuizQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void>;

  createQuiz(input: {
    userId: string;
    title: string;
    questionCount: number;
    questionTypes: QuizQuestionType[];
    questions: QuizQuestion[];
    sourceNoteIds: string[];
    sourceNoteTitles: string[];
  }): Promise<QuizRecord>;

  getQuizByIdForUser(quizId: string, userId: string): Promise<QuizRecord | null>;

  listQuizzesForUser(
    userId: string,
    filters?: { noteId?: string }
  ): Promise<QuizSummaryRecord[]>;

  deleteQuizForUser(quizId: string, userId: string): Promise<boolean>;

  createQuizAttempt(input: {
    quizId: string;
    userId: string;
    score: number;
    payload: QuizAttemptPayload;
  }): Promise<QuizAttemptRecord>;

  listQuizAttemptsForUser(quizId: string, userId: string): Promise<QuizAttemptSummary[]>;

  getQuizAttemptByIdForUser(
    quizId: string,
    attemptId: string,
    userId: string
  ): Promise<QuizAttemptRecord | null>;

  purgeUserQuizzesData(userId: string): Promise<void>;
  getTotalActiveQuizUsageCount(userId: string): Promise<number>;
  resetUserQuizLimits(userId: string): Promise<{ releasedCount: number }>;
}

interface LocalQuizzesStoreData {
  quizzes: Array<{
    id: string;
    userId: string;
    title: string;
    questionCount: number;
    questionTypes: QuizQuestionType[];
    questions: QuizQuestion[];
    sourceNoteIds: string[];
    sourceNoteTitles: string[];
    createdAt: string;
  }>;
  attempts: Array<{
    id: string;
    quizId: string;
    userId: string;
    score: number;
    payload: QuizAttemptPayload;
    submittedAt: string;
  }>;
  quizUsage: Array<{
    id: string;
    userId: string;
    usageDateUtc: string;
    idempotencyKey: string;
    status: 'reserved' | 'succeeded' | 'released';
    quizId: string | null;
    createdAt: string;
  }>;
}

export class LocalDevQuizzesRepository implements QuizzesRepository {
  private readonly storeFilePath: string;
  private data: LocalQuizzesStoreData;
  private lockChain: Promise<void> = Promise.resolve();

  constructor(baseDir?: string) {
    const resolvedBase = resolveLocalDevBaseDir(baseDir);
    this.storeFilePath = path.resolve(resolvedBase, 'quizzes-store.json');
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

  private load(): LocalQuizzesStoreData {
    try {
      if (fs.existsSync(this.storeFilePath)) {
        const raw = fs.readFileSync(this.storeFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalQuizzesStoreData>;
        return {
          quizzes: Array.isArray(parsed.quizzes) ? parsed.quizzes : [],
          attempts: Array.isArray(parsed.attempts) ? parsed.attempts : [],
          quizUsage: Array.isArray(parsed.quizUsage) ? parsed.quizUsage : [],
        };
      }
    } catch {
      // Recover cleanly on corrupted local dev store
    }
    return { quizzes: [], attempts: [], quizUsage: [] };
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
    const dateKey = getUtcDateKey(now);
    const staleCutoffMs = now.getTime() - 90_000;
    const usedToday = this.data.quizUsage.filter((u) => {
      if (u.userId !== userId || u.usageDateUtc !== dateKey) return false;
      if (u.status === 'succeeded') return true;
      if (u.status === 'reserved') {
        const createdMs = u.createdAt ? Date.parse(u.createdAt) : 0;
        return Number.isFinite(createdMs) && createdMs >= staleCutoffMs;
      }
      return false;
    }).length;

    return {
      usedToday,
      dailyLimit,
      remaining: Math.max(0, dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: getNextUtcResetIso(now),
    };
  }

  async getQuizQuotaStatus(
    userId: string,
    dailyLimit: number,
    now: Date = new Date()
  ): Promise<QuotaStatus> {
    return this.buildQuotaStatusSync(userId, dailyLimit, now);
  }

  async reserveQuizQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuizQuotaReservationOutcome> {
    return this.runSerialized(() => {
      const now = input.now ?? new Date();
      const dateKey = getUtcDateKey(now);

      const existing = this.data.quizUsage.find(
        (u) =>
          u.userId === input.userId &&
          u.usageDateUtc === dateKey &&
          u.idempotencyKey === input.idempotencyKey
      );

      if (existing) {
        const quota = this.buildQuotaStatusSync(input.userId, input.dailyLimit, now);
        if (existing.status === 'succeeded' && existing.quizId) {
          return { kind: 'replay', quizId: existing.quizId, quota };
        }
        if (existing.status === 'reserved') {
          const ageMs = existing.createdAt ? now.getTime() - new Date(existing.createdAt).getTime() : 0;
          if (ageMs > 90_000) {
            if (quota.usedToday >= input.dailyLimit) {
              return { kind: 'exhausted', quota };
            }
            existing.createdAt = now.toISOString();
            this.persist();
            return {
              kind: 'reserved',
              reservationId: existing.id,
              quota: this.buildQuotaStatusSync(input.userId, input.dailyLimit, now),
            };
          }
          return { kind: 'in_progress', quota };
        }
        if (existing.status === 'released') {
          if (quota.usedToday >= input.dailyLimit) {
            return { kind: 'exhausted', quota };
          }
          existing.status = 'reserved';
          existing.createdAt = now.toISOString();
          existing.quizId = null;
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
      this.data.quizUsage.push({
        id: reservationId,
        userId: input.userId,
        usageDateUtc: dateKey,
        idempotencyKey: input.idempotencyKey,
        status: 'reserved',
        quizId: null,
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

  async markQuizQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    quizId: string;
  }): Promise<void> {
    await this.runSerialized(() => {
      const entry = this.data.quizUsage.find(
        (u) => u.id === input.reservationId && u.userId === input.userId
      );
      if (!entry) return;
      entry.status = 'succeeded';
      entry.quizId = input.quizId;
      this.persist();
    });
  }

  async releaseQuizQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void> {
    await this.runSerialized(() => {
      const entry = this.data.quizUsage.find(
        (u) => u.id === input.reservationId && u.userId === input.userId
      );
      if (!entry || entry.status !== 'reserved') return;
      entry.status = 'released';
      entry.quizId = null;
      this.persist();
    });
  }

  async createQuiz(input: {
    userId: string;
    title: string;
    questionCount: number;
    questionTypes: QuizQuestionType[];
    questions: QuizQuestion[];
    sourceNoteIds: string[];
    sourceNoteTitles: string[];
  }): Promise<QuizRecord> {
    return this.runSerialized(() => {
      const record: QuizRecord = {
        id: crypto.randomUUID(),
        userId: input.userId,
        title: input.title,
        questionCount: input.questionCount,
        questionTypes: input.questionTypes,
        questions: input.questions,
        sourceNoteIds: input.sourceNoteIds,
        sourceNoteTitles: input.sourceNoteTitles,
        createdAt: new Date().toISOString(),
      };
      this.data.quizzes.push(record);
      this.persist();
      return record;
    });
  }

  async getQuizByIdForUser(quizId: string, userId: string): Promise<QuizRecord | null> {
    const found = this.data.quizzes.find((q) => q.id === quizId && q.userId === userId);
    return found ? { ...found } : null;
  }

  async listQuizzesForUser(
    userId: string,
    filters: { noteId?: string } = {}
  ): Promise<QuizSummaryRecord[]> {
    let matched = this.data.quizzes.filter((q) => q.userId === userId);
    if (filters.noteId) {
      matched = matched.filter((q) => q.sourceNoteIds.includes(filters.noteId!));
    }

    return matched
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((quiz) => {
        const quizAttempts = this.data.attempts
          .filter((a) => a.quizId === quiz.id && a.userId === userId)
          .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
        const bestScore =
          quizAttempts.length > 0
            ? Math.max(...quizAttempts.map((a) => a.score))
            : null;
        return {
          id: quiz.id,
          userId: quiz.userId,
          title: quiz.title,
          questionCount: quiz.questionCount,
          questionTypes: quiz.questionTypes,
          sourceNoteIds: quiz.sourceNoteIds,
          sourceNoteTitles: quiz.sourceNoteTitles,
          attemptCount: quizAttempts.length,
          latestScore: quizAttempts[0]?.score ?? null,
          bestScore,
          lastAttemptAt: quizAttempts[0]?.submittedAt ?? null,
          createdAt: quiz.createdAt,
        };
      });
  }

  async deleteQuizForUser(quizId: string, userId: string): Promise<boolean> {
    return this.runSerialized(() => {
      const idx = this.data.quizzes.findIndex((q) => q.id === quizId && q.userId === userId);
      if (idx === -1) return false;
      this.data.quizzes.splice(idx, 1);
      this.data.attempts = this.data.attempts.filter(
        (a) => !(a.quizId === quizId && a.userId === userId)
      );
      this.persist();
      return true;
    });
  }

  async createQuizAttempt(input: {
    quizId: string;
    userId: string;
    score: number;
    payload: QuizAttemptPayload;
  }): Promise<QuizAttemptRecord> {
    return this.runSerialized(() => {
      const record: QuizAttemptRecord = {
        id: crypto.randomUUID(),
        quizId: input.quizId,
        userId: input.userId,
        score: input.score,
        earnedPoints: input.payload.earnedPoints,
        maxPoints: input.payload.maxPoints,
        payload: input.payload,
        submittedAt: new Date().toISOString(),
      };
      this.data.attempts.push(record);
      this.persist();
      return record;
    });
  }

  async listQuizAttemptsForUser(
    quizId: string,
    userId: string
  ): Promise<QuizAttemptSummary[]> {
    return this.data.attempts
      .filter((a) => a.quizId === quizId && a.userId === userId)
      .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))
      .map((a) => ({
        id: a.id,
        quizId: a.quizId,
        score: a.score,
        earnedPoints: a.payload.earnedPoints,
        maxPoints: a.payload.maxPoints,
        submittedAt: a.submittedAt,
      }));
  }

  async getQuizAttemptByIdForUser(
    quizId: string,
    attemptId: string,
    userId: string
  ): Promise<QuizAttemptRecord | null> {
    const found = this.data.attempts.find(
      (a) => a.id === attemptId && a.quizId === quizId && a.userId === userId
    );
    if (!found) return null;
    return {
      id: found.id,
      quizId: found.quizId,
      userId: found.userId,
      score: found.score,
      earnedPoints: found.payload.earnedPoints,
      maxPoints: found.payload.maxPoints,
      payload: found.payload,
      submittedAt: found.submittedAt,
    };
  }

  async purgeUserQuizzesData(userId: string): Promise<void> {
    await this.runSerialized(() => {
      const prevQuizzes = this.data.quizzes.length;
      const prevAttempts = this.data.attempts.length;
      const prevUsage = this.data.quizUsage.length;

      this.data.attempts = this.data.attempts.filter((a) => a.userId !== userId);
      this.data.quizUsage = this.data.quizUsage.filter((u) => u.userId !== userId);
      this.data.quizzes = this.data.quizzes.filter((q) => q.userId !== userId);

      if (
        this.data.quizzes.length !== prevQuizzes ||
        this.data.attempts.length !== prevAttempts ||
        this.data.quizUsage.length !== prevUsage
      ) {
        this.persist();
      }
    });
  }

  async getTotalActiveQuizUsageCount(userId: string): Promise<number> {
    return this.data.quizUsage.filter(
      (u) => u.userId === userId && (u.status === 'reserved' || u.status === 'succeeded')
    ).length;
  }

  async resetUserQuizLimits(userId: string): Promise<{ releasedCount: number }> {
    return this.runSerialized(() => {
      let releasedCount = 0;
      for (const entry of this.data.quizUsage) {
        if (entry.userId === userId && (entry.status === 'reserved' || entry.status === 'succeeded')) {
          entry.status = 'released';
          entry.quizId = null;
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

export class SupabaseQuizzesRepository implements QuizzesRepository {
  private readonly client: SupabaseClient;
  // In-memory idempotency/reservation fallback only when migration 0004 hasn't been applied yet
  private readonly fallbackReservations = new Map<
    string,
    { userId: string; dateKey: string; idempotencyKey: string; status: 'reserved' | 'succeeded' | 'released'; quizId: string | null; createdAt?: number }
  >();

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  private isMissingMigration0004(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;
    const msg = error.message ?? '';
    return (
      error.code === '42P01' ||
      error.code === '42883' ||
      error.code === 'PGRST202' ||
      error.code === 'PGRST205' ||
      /quiz_usage|reserve_quiz_quota/i.test(msg)
    );
  }

  async getQuizQuotaStatus(
    userId: string,
    dailyLimit: number,
    now: Date = new Date()
  ): Promise<QuotaStatus> {
    const dateKey = getUtcDateKey(now);
    const staleCutoffIso = new Date(now.getTime() - 90_000).toISOString();
    const { count, error } = await this.client
      .from('quiz_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('usage_date_utc', dateKey)
      .or(`status.eq.succeeded,and(status.eq.reserved,created_at.gte.${staleCutoffIso})`);

    if (error) {
      if (this.isMissingMigration0004(error)) {
        const startOfDayIso = `${dateKey}T00:00:00.000Z`;
        const { count: quizCount } = await this.client
          .from('quizzes')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .gte('created_at', startOfDayIso);
        const usedToday = quizCount ?? 0;
        return {
          usedToday,
          dailyLimit,
          remaining: Math.max(0, dailyLimit - usedToday),
          usageDateUtc: dateKey,
          resetsAtUtc: getNextUtcResetIso(now),
        };
      }
      throw classifySupabaseError('Failed to read daily quiz quota', error);
    }

    const usedToday = count ?? 0;
    return {
      usedToday,
      dailyLimit,
      remaining: Math.max(0, dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: getNextUtcResetIso(now),
    };
  }

  async reserveQuizQuota(input: {
    userId: string;
    dailyLimit: number;
    idempotencyKey: string;
    now?: Date;
  }): Promise<QuizQuotaReservationOutcome> {
    const now = input.now ?? new Date();
    const dateKey = getUtcDateKey(now);

    const { data, error } = await this.client.rpc('reserve_quiz_quota', {
      p_user_id: input.userId,
      p_usage_date_utc: dateKey,
      p_idempotency_key: input.idempotencyKey,
      p_daily_limit: input.dailyLimit,
    });

    if (error) {
      if (this.isMissingMigration0004(error)) {
        const quota = await this.getQuizQuotaStatus(input.userId, input.dailyLimit, now);
        const key = `${input.userId}:${dateKey}:${input.idempotencyKey}`;
        const existing = this.fallbackReservations.get(key);
        if (existing) {
          if (existing.status === 'succeeded' && existing.quizId) {
            return { kind: 'replay', quizId: existing.quizId, quota };
          }
          if (existing.status === 'reserved') {
            const ageMs = existing.createdAt ? now.getTime() - existing.createdAt : 0;
            if (ageMs > 90_000) {
              existing.createdAt = now.getTime();
              return {
                kind: 'reserved',
                reservationId: key,
                quota,
              };
            }
            return { kind: 'in_progress', quota };
          }
        }
        if (quota.usedToday >= input.dailyLimit) {
          return { kind: 'exhausted', quota };
        }
        this.fallbackReservations.set(key, {
          userId: input.userId,
          dateKey,
          idempotencyKey: input.idempotencyKey,
          status: 'reserved',
          quizId: null,
          createdAt: now.getTime(),
        });
        return {
          kind: 'reserved',
          reservationId: key,
          quota: {
            ...quota,
            usedToday: quota.usedToday + 1,
            remaining: Math.max(0, input.dailyLimit - (quota.usedToday + 1)),
          },
        };
      }
      throw classifySupabaseError('Failed to reserve quiz quota', error);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.outcome !== 'string') {
      throw new Error('Quiz quota reservation RPC returned an invalid response.');
    }

    const usedToday = Number(row.used_count ?? 0);
    const quota: QuotaStatus = {
      usedToday,
      dailyLimit: input.dailyLimit,
      remaining: Math.max(0, input.dailyLimit - usedToday),
      usageDateUtc: dateKey,
      resetsAtUtc: getNextUtcResetIso(now),
    };

    if (row.outcome === 'replay' && row.existing_quiz_id) {
      return { kind: 'replay', quizId: String(row.existing_quiz_id), quota };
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

  async markQuizQuotaSucceeded(input: {
    reservationId: string;
    userId: string;
    quizId: string;
  }): Promise<void> {
    const fallbackEntry = this.fallbackReservations.get(input.reservationId);
    if (fallbackEntry && fallbackEntry.userId === input.userId) {
      fallbackEntry.status = 'succeeded';
      fallbackEntry.quizId = input.quizId;
      return;
    }

    const { error } = await this.client
      .from('quiz_usage')
      .update({ status: 'succeeded', quiz_id: input.quizId })
      .eq('id', input.reservationId)
      .eq('user_id', input.userId);

    if (error && !this.isMissingMigration0004(error)) {
      throw classifySupabaseError('Failed to finalize quiz quota', error);
    }
  }

  async releaseQuizQuotaReservation(input: {
    reservationId: string;
    userId: string;
  }): Promise<void> {
    const fallbackEntry = this.fallbackReservations.get(input.reservationId);
    if (fallbackEntry && fallbackEntry.userId === input.userId && fallbackEntry.status === 'reserved') {
      fallbackEntry.status = 'released';
      fallbackEntry.quizId = null;
      return;
    }

    await this.client
      .from('quiz_usage')
      .update({ status: 'released', quiz_id: null })
      .eq('id', input.reservationId)
      .eq('user_id', input.userId)
      .eq('status', 'reserved');
  }

  private mapSupabaseQuiz(row: Record<string, unknown>): QuizRecord {
    const questions = Array.isArray(row.questions_json)
      ? (row.questions_json as QuizQuestion[])
      : [];
    const sourceNoteIds = Array.isArray(row.source_note_ids)
      ? (row.source_note_ids as unknown[]).map((id) => String(id))
      : [];
    const titleSet = new Map<string, string>();
    for (const q of questions) {
      if (q.sourceNoteId && q.sourceNoteTitle && !titleSet.has(q.sourceNoteId)) {
        titleSet.set(q.sourceNoteId, q.sourceNoteTitle);
      }
    }
    const sourceNoteTitles = sourceNoteIds.map(
      (id) => titleSet.get(id) ?? 'Study Note'
    );

    return {
      id: String(row.id),
      userId: String(row.user_id),
      title: String(row.title),
      questionCount: Number(row.question_count ?? questions.length),
      questionTypes: Array.isArray(row.question_types)
        ? (row.question_types as QuizQuestionType[])
        : [],
      questions,
      sourceNoteIds,
      sourceNoteTitles,
      createdAt: String(row.created_at),
    };
  }

  async createQuiz(input: {
    userId: string;
    title: string;
    questionCount: number;
    questionTypes: QuizQuestionType[];
    questions: QuizQuestion[];
    sourceNoteIds: string[];
    sourceNoteTitles: string[];
  }): Promise<QuizRecord> {
    const { data, error } = await this.client
      .from('quizzes')
      .insert({
        user_id: input.userId,
        title: input.title,
        question_count: input.questionCount,
        question_types: input.questionTypes,
        questions_json: input.questions,
        source_note_ids: input.sourceNoteIds,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to save generated quiz', error ?? {});
    }

    const mapped = this.mapSupabaseQuiz(data as Record<string, unknown>);
    return {
      ...mapped,
      sourceNoteTitles: input.sourceNoteTitles,
    };
  }

  async getQuizByIdForUser(quizId: string, userId: string): Promise<QuizRecord | null> {
    const { data, error } = await this.client
      .from('quizzes')
      .select('*')
      .eq('id', quizId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load quiz', error);
    }
    if (!data) return null;
    return this.mapSupabaseQuiz(data as Record<string, unknown>);
  }

  async listQuizzesForUser(
    userId: string,
    filters: { noteId?: string } = {}
  ): Promise<QuizSummaryRecord[]> {
    let query = this.client
      .from('quizzes')
      .select('id, user_id, title, question_count, question_types, source_note_ids, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (filters.noteId) {
      query = query.contains('source_note_ids', [filters.noteId]);
    }

    const [
      { data: quizRows, error: quizErr },
      { data: attemptRows, error: attemptErr },
      { data: noteTitleRows },
    ] = await Promise.all([
      query,
      this.client
        .from('quiz_attempts')
        .select('id, quiz_id, score, submitted_at')
        .eq('user_id', userId)
        .order('submitted_at', { ascending: false }),
      this.client
        .from('notes')
        .select('id, title')
        .eq('user_id', userId),
    ]);

    if (quizErr) {
      throw classifySupabaseError('Failed to list quizzes', quizErr);
    }
    if (attemptErr) {
      throw classifySupabaseError('Failed to load quiz attempts', attemptErr);
    }

    const noteTitleMap = new Map<string, string>();
    for (const row of (noteTitleRows ?? []) as Array<Record<string, unknown>>) {
      if (row.id && row.title) {
        noteTitleMap.set(String(row.id), String(row.title));
      }
    }

    const attemptsByQuiz = new Map<
      string,
      Array<{ score: number; submittedAt: string }>
    >();
    for (const row of (attemptRows ?? []) as Array<Record<string, unknown>>) {
      const qid = String(row.quiz_id);
      const list = attemptsByQuiz.get(qid) ?? [];
      list.push({
        score: Number(row.score),
        submittedAt: String(row.submitted_at),
      });
      attemptsByQuiz.set(qid, list);
    }

    return (quizRows ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      const quizId = String(row.id);
      const sourceNoteIds = Array.isArray(row.source_note_ids)
        ? (row.source_note_ids as unknown[]).map((id) => String(id))
        : [];
      const sourceNoteTitles = sourceNoteIds.map(
        (id) => noteTitleMap.get(id) ?? 'Study Note'
      );
      const attempts = attemptsByQuiz.get(quizId) ?? [];
      const bestScore =
        attempts.length > 0 ? Math.max(...attempts.map((a) => a.score)) : null;

      return {
        id: quizId,
        userId: String(row.user_id),
        title: String(row.title),
        questionCount: Number(row.question_count ?? 0),
        questionTypes: Array.isArray(row.question_types)
          ? (row.question_types as QuizQuestionType[])
          : [],
        sourceNoteIds,
        sourceNoteTitles,
        attemptCount: attempts.length,
        latestScore: attempts[0]?.score ?? null,
        bestScore,
        lastAttemptAt: attempts[0]?.submittedAt ?? null,
        createdAt: String(row.created_at),
      };
    });
  }

  async deleteQuizForUser(quizId: string, userId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('quizzes')
      .delete()
      .eq('id', quizId)
      .eq('user_id', userId)
      .select('id');

    if (error) {
      throw classifySupabaseError('Failed to delete quiz', error);
    }
    return Array.isArray(data) && data.length > 0;
  }

  private mapSupabaseAttempt(row: Record<string, unknown>): QuizAttemptRecord {
    const payload = row.answers_json as QuizAttemptPayload;
    return {
      id: String(row.id),
      quizId: String(row.quiz_id),
      userId: String(row.user_id),
      score: Number(row.score),
      earnedPoints: Number(payload?.earnedPoints ?? 0),
      maxPoints: Number(payload?.maxPoints ?? 0),
      payload,
      submittedAt: String(row.submitted_at),
    };
  }

  async createQuizAttempt(input: {
    quizId: string;
    userId: string;
    score: number;
    payload: QuizAttemptPayload;
  }): Promise<QuizAttemptRecord> {
    const { data, error } = await this.client
      .from('quiz_attempts')
      .insert({
        quiz_id: input.quizId,
        user_id: input.userId,
        answers_json: input.payload,
        score: input.score,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw classifySupabaseError('Failed to save quiz attempt', error ?? {});
    }

    return this.mapSupabaseAttempt(data as Record<string, unknown>);
  }

  async listQuizAttemptsForUser(
    quizId: string,
    userId: string
  ): Promise<QuizAttemptSummary[]> {
    const { data, error } = await this.client
      .from('quiz_attempts')
      .select('id, quiz_id, score, answers_json, submitted_at')
      .eq('quiz_id', quizId)
      .eq('user_id', userId)
      .order('submitted_at', { ascending: false });

    if (error) {
      throw classifySupabaseError('Failed to list quiz attempts', error);
    }

    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
      const payload = row.answers_json as Partial<QuizAttemptPayload> | null;
      return {
        id: String(row.id),
        quizId: String(row.quiz_id),
        score: Number(row.score),
        earnedPoints: Number(payload?.earnedPoints ?? 0),
        maxPoints: Number(payload?.maxPoints ?? 0),
        submittedAt: String(row.submitted_at),
      };
    });
  }

  async getQuizAttemptByIdForUser(
    quizId: string,
    attemptId: string,
    userId: string
  ): Promise<QuizAttemptRecord | null> {
    const { data, error } = await this.client
      .from('quiz_attempts')
      .select('*')
      .eq('id', attemptId)
      .eq('quiz_id', quizId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw classifySupabaseError('Failed to load quiz attempt', error);
    }
    if (!data) return null;
    return this.mapSupabaseAttempt(data as Record<string, unknown>);
  }

  async purgeUserQuizzesData(userId: string): Promise<void> {
    const { error: delAttemptsErr } = await this.client
      .from('quiz_attempts')
      .delete()
      .eq('user_id', userId);
    if (delAttemptsErr) {
      throw classifySupabaseError('Failed to delete quiz attempts', delAttemptsErr);
    }

    const { error: delUsageErr } = await this.client
      .from('quiz_usage')
      .delete()
      .eq('user_id', userId);
    if (delUsageErr && !this.isMissingMigration0004(delUsageErr)) {
      throw classifySupabaseError('Failed to delete quiz usage records', delUsageErr);
    }

    for (const [key, entry] of this.fallbackReservations.entries()) {
      if (entry.userId === userId) {
        this.fallbackReservations.delete(key);
      }
    }

    const { error: delQuizzesErr } = await this.client
      .from('quizzes')
      .delete()
      .eq('user_id', userId);
    if (delQuizzesErr) {
      throw classifySupabaseError('Failed to delete user quizzes', delQuizzesErr);
    }
  }

  async getTotalActiveQuizUsageCount(userId: string): Promise<number> {
    const { count, error } = await this.client
      .from('quiz_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .in('status', ['reserved', 'succeeded']);

    if (error) {
      if (this.isMissingMigration0004(error)) {
        return 0;
      }
      throw classifySupabaseError('Failed to count active quiz usage', error);
    }
    return count ?? 0;
  }

  async resetUserQuizLimits(userId: string): Promise<{ releasedCount: number }> {
    let releasedCount = 0;
    for (const entry of this.fallbackReservations.values()) {
      if (entry.userId === userId && (entry.status === 'reserved' || entry.status === 'succeeded')) {
        entry.status = 'released';
        entry.quizId = null;
        releasedCount += 1;
      }
    }

    const { data, error } = await this.client
      .from('quiz_usage')
      .update({ status: 'released', quiz_id: null })
      .eq('user_id', userId)
      .in('status', ['reserved', 'succeeded'])
      .select('id');

    if (error) {
      if (this.isMissingMigration0004(error)) {
        return { releasedCount };
      }
      throw classifySupabaseError('Failed to reset user quiz limits', error);
    }

    return { releasedCount: releasedCount + (Array.isArray(data) ? data.length : 0) };
  }
}
