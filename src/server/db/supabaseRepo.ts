import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PublicUser, ThemeMode, UserProfile } from '../../shared/schemas';
import { classifySupabaseError, DatabaseConfigurationError } from './supabaseError';
import {
  ConflictError,
  type AdminListedUser,
  type AuthRepository,
  type StoredAdminCredential,
  type StoredAdminSession,
  type StoredSession,
  type StoredUser,
} from './types';

interface CachedSessionEntry {
  value: {
    session: StoredSession;
    user: PublicUser;
    profile: UserProfile;
  };
  cachedAt: number;
}

const SESSION_CACHE_TTL_MS = 5_000;
const SESSION_CACHE_MAX_ENTRIES = 500;

export class SupabaseAuthRepository implements AuthRepository {
  private readonly client: SupabaseClient;
  private readonly sessionCache = new Map<string, CachedSessionEntry>();

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  private evictUserSessionsFromCache(userId: string): void {
    for (const [key, entry] of this.sessionCache.entries()) {
      if (entry.value.user.id === userId) {
        this.sessionCache.delete(key);
      }
    }
  }

  private async runAuthQuery<T>(context: string, fn: () => PromiseLike<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DatabaseConfigurationError || err instanceof ConflictError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw classifySupabaseError(context, { message });
    }
  }

  async createUserWithProfile(input: {
    username: string;
    passwordHash: string;
    recoveryKeyHash: string;
    theme: ThemeMode;
  }): Promise<{ user: PublicUser; profile: UserProfile }> {
    return this.runAuthQuery('Failed to create user', async () => {
      const { data: userRow, error: userErr } = await this.client
        .from('users')
        .insert({
          username: input.username,
          password_hash: input.passwordHash,
          recovery_key_hash: input.recoveryKeyHash,
          deletion_status: 'active',
        })
        .select('id, username, created_at')
        .single();

      if (userErr) {
        if (userErr.code === '23505') {
          throw new ConflictError('Username is unavailable.');
        }
        throw classifySupabaseError('Failed to create user', userErr);
      }

      const { data: profileRow, error: profileErr } = await this.client
        .from('profiles')
        .insert({
          user_id: userRow.id,
          theme: input.theme,
        })
        .select('user_id, theme, updated_at')
        .single();

      if (profileErr) {
        // Compensating cleanup so partial user rows are never orphaned
        await this.client.from('users').delete().eq('id', userRow.id);
        throw classifySupabaseError('Failed to create profile', profileErr);
      }

      return {
        user: {
          id: userRow.id,
          username: userRow.username,
          createdAt: userRow.created_at,
        },
        profile: {
          userId: profileRow.user_id,
          theme: profileRow.theme as ThemeMode,
          updatedAt: profileRow.updated_at,
        },
      };
    });
  }

  async findUserByUsername(username: string): Promise<StoredUser | null> {
    return this.runAuthQuery('Failed to query user', async () => {
      const { data, error } = await this.client
        .from('users')
        .select('id, username, password_hash, recovery_key_hash, deletion_status, created_at')
        .eq('username', username)
        .maybeSingle();

      if (error) {
        throw classifySupabaseError('Failed to query user', error);
      }
      if (!data) return null;

      return {
        id: data.id,
        username: data.username,
        passwordHash: data.password_hash,
        recoveryKeyHash: data.recovery_key_hash,
        deletionStatus: data.deletion_status as StoredUser['deletionStatus'],
        createdAt: data.created_at,
      };
    });
  }

  async findUserById(userId: string): Promise<StoredUser | null> {
    return this.runAuthQuery('Failed to query user by ID', async () => {
      const { data, error } = await this.client
        .from('users')
        .select('id, username, password_hash, recovery_key_hash, deletion_status, created_at')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        throw classifySupabaseError('Failed to query user by ID', error);
      }
      if (!data) return null;

      return {
        id: data.id,
        username: data.username,
        passwordHash: data.password_hash,
        recoveryKeyHash: data.recovery_key_hash,
        deletionStatus: data.deletion_status as StoredUser['deletionStatus'],
        createdAt: data.created_at,
      };
    });
  }

  async listUsersForAdmin(search?: string): Promise<AdminListedUser[]> {
    return this.runAuthQuery('Failed to list users for admin', async () => {
      let query = this.client
        .from('users')
        .select('id, username, deletion_status, created_at')
        .order('created_at', { ascending: false })
        .limit(200);

      const trimmed = search?.trim().toLowerCase() ?? '';
      if (trimmed) {
        query = query.ilike('username', `%${trimmed}%`);
      }

      const { data, error } = await query;
      if (error) {
        throw classifySupabaseError('Failed to list users for admin', error);
      }

      return (data ?? []).map((row) => ({
        id: String(row.id),
        username: String(row.username),
        deletionStatus: row.deletion_status as AdminListedUser['deletionStatus'],
        createdAt: String(row.created_at),
      }));
    });
  }

  async getProfile(userId: string): Promise<UserProfile | null> {
    return this.runAuthQuery('Failed to load profile', async () => {
      const { data, error } = await this.client
        .from('profiles')
        .select('user_id, theme, updated_at')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        throw classifySupabaseError('Failed to load profile', error);
      }
      if (!data) return null;

      return {
        userId: data.user_id,
        theme: data.theme as ThemeMode,
        updatedAt: data.updated_at,
      };
    });
  }

  async updateTheme(userId: string, theme: ThemeMode): Promise<UserProfile> {
    return this.runAuthQuery('Failed to update theme', async () => {
      const { data, error } = await this.client
        .from('profiles')
        .update({ theme })
        .eq('user_id', userId)
        .select('user_id, theme, updated_at')
        .single();

      if (error) {
        throw classifySupabaseError('Failed to update theme', error);
      }

      this.evictUserSessionsFromCache(userId);

      return {
        userId: data.user_id,
        theme: data.theme as ThemeMode,
        updatedAt: data.updated_at,
      };
    });
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredSession> {
    return this.runAuthQuery('Failed to create session', async () => {
      const { data, error } = await this.client
        .from('sessions')
        .insert({
          user_id: input.userId,
          token_hash: input.tokenHash,
          expires_at: input.expiresAt,
        })
        .select('id, user_id, token_hash, expires_at, created_at, last_seen_at')
        .single();

      if (error) {
        throw classifySupabaseError('Failed to create session', error);
      }

      return {
        id: data.id,
        userId: data.user_id,
        tokenHash: data.token_hash,
        expiresAt: data.expires_at,
        createdAt: data.created_at,
        lastSeenAt: data.last_seen_at,
      };
    });
  }

  async findActiveSessionWithUser(tokenHash: string): Promise<{
    session: StoredSession;
    user: PublicUser;
    profile: UserProfile;
  } | null> {
    const cached = this.sessionCache.get(tokenHash);
    if (cached) {
      const expiresAtMs = Date.parse(cached.value.session.expiresAt);
      if (
        Date.now() - cached.cachedAt <= SESSION_CACHE_TTL_MS &&
        Number.isFinite(expiresAtMs) &&
        expiresAtMs > Date.now()
      ) {
        return cached.value;
      }
      this.sessionCache.delete(tokenHash);
    }

    return this.runAuthQuery('Failed to validate session', async () => {
      const nowIso = new Date().toISOString();
      const { data: sessionRow, error: sessionErr } = await this.client
        .from('sessions')
        .select('id, user_id, token_hash, expires_at, created_at, last_seen_at')
        .eq('token_hash', tokenHash)
        .gt('expires_at', nowIso)
        .maybeSingle();

      if (sessionErr) {
        throw classifySupabaseError('Failed to validate session', sessionErr);
      }
      if (!sessionRow) return null;

      const [user, loadedProfile] = await Promise.all([
        this.findUserById(sessionRow.user_id),
        this.getProfile(sessionRow.user_id),
      ]);
      if (!user || user.deletionStatus !== 'active') {
        return null;
      }

      const profile = loadedProfile ?? {
        userId: user.id,
        theme: 'light' as ThemeMode,
        updatedAt: user.createdAt,
      };

      const result = {
        session: {
          id: sessionRow.id,
          userId: sessionRow.user_id,
          tokenHash: sessionRow.token_hash,
          expiresAt: sessionRow.expires_at,
          createdAt: sessionRow.created_at,
          lastSeenAt: sessionRow.last_seen_at,
        },
        user: {
          id: user.id,
          username: user.username,
          createdAt: user.createdAt,
        },
        profile,
      };

      if (this.sessionCache.size >= SESSION_CACHE_MAX_ENTRIES) {
        const oldestKey = this.sessionCache.keys().next().value;
        if (oldestKey) {
          this.sessionCache.delete(oldestKey);
        }
      }
      this.sessionCache.set(tokenHash, { value: result, cachedAt: Date.now() });

      return result;
    });
  }

  async touchSession(sessionId: string): Promise<void> {
    try {
      await this.client
        .from('sessions')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', sessionId);
    } catch {
      // Non-critical session activity timestamp update
    }
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    this.sessionCache.delete(tokenHash);
    return this.runAuthQuery('Failed to revoke session', async () => {
      const { error } = await this.client.from('sessions').delete().eq('token_hash', tokenHash);
      if (error) {
        throw classifySupabaseError('Failed to revoke session', error);
      }
    });
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    this.evictUserSessionsFromCache(userId);
    return this.runAuthQuery('Failed to revoke user sessions', async () => {
      const { error } = await this.client.from('sessions').delete().eq('user_id', userId);
      if (error) {
        throw classifySupabaseError('Failed to revoke user sessions', error);
      }
    });
  }

  async updatePasswordAndRecoveryKey(input: {
    userId: string;
    passwordHash: string;
    recoveryKeyHash: string;
  }): Promise<void> {
    return this.runAuthQuery('Failed to rotate credentials', async () => {
      const { error } = await this.client
        .from('users')
        .update({
          password_hash: input.passwordHash,
          recovery_key_hash: input.recoveryKeyHash,
        })
        .eq('id', input.userId);

      if (error) {
        throw classifySupabaseError('Failed to rotate credentials', error);
      }
    });
  }

  async updateRecoveryKeyHash(input: {
    userId: string;
    recoveryKeyHash: string;
  }): Promise<void> {
    return this.runAuthQuery('Failed to rotate recovery key', async () => {
      const { error } = await this.client
        .from('users')
        .update({ recovery_key_hash: input.recoveryKeyHash })
        .eq('id', input.userId);

      if (error) {
        throw classifySupabaseError('Failed to rotate recovery key', error);
      }
    });
  }

  async markUserPendingDeletion(userId: string): Promise<void> {
    this.evictUserSessionsFromCache(userId);
    return this.runAuthQuery('Failed to mark account for deletion', async () => {
      const { error } = await this.client
        .from('users')
        .update({ deletion_status: 'pending_deletion' })
        .eq('id', userId);

      if (error) {
        throw classifySupabaseError('Failed to mark account for deletion', error);
      }
    });
  }

  async purgeUserAuthData(userId: string): Promise<void> {
    this.evictUserSessionsFromCache(userId);
    return this.runAuthQuery('Failed to purge user auth data', async () => {
      const { error: sessionsErr } = await this.client
        .from('sessions')
        .delete()
        .eq('user_id', userId);
      if (sessionsErr) {
        throw classifySupabaseError('Failed to delete user sessions', sessionsErr);
      }

      const { error: profilesErr } = await this.client
        .from('profiles')
        .delete()
        .eq('user_id', userId);
      if (profilesErr) {
        throw classifySupabaseError('Failed to delete user profile', profilesErr);
      }
    });
  }

  async finalizeUserDeletion(userId: string): Promise<void> {
    return this.runAuthQuery('Failed to finalize account deletion', async () => {
      // Defense-in-depth: confirm zero owned child rows remain before releasing the username
      const optionalMigrationTables = new Set<string>([
        'quiz_usage',
        'school_course_note_groups',
        'school_course_visits',
        'school_assignment_estimates',
        'school_external_links',
        'school_announcements',
        'school_files',
        'school_pages',
        'school_module_items',
        'school_modules',
        'school_assignments',
        'school_courses',
        'lms_sync_runs',
        'lms_connections',
      ]);

      const tablesToVerify = [
        'school_course_note_groups',
        'school_course_visits',
        'school_assignment_estimates',
        'school_external_links',
        'school_announcements',
        'school_files',
        'school_pages',
        'school_module_items',
        'school_modules',
        'school_assignments',
        'school_courses',
        'lms_sync_runs',
        'lms_connections',
        'quiz_attempts',
        'quiz_usage',
        'quizzes',
        'generation_usage',
        'notes',
        'groups',
        'formatting_files',
        'formatting_profiles',
        'uploads',
        'profiles',
        'sessions',
      ] as const;

      for (const table of tablesToVerify) {
        const { count, error } = await this.client
          .from(table)
          .select('*', { count: 'exact', head: true })
          .eq('user_id', userId);

        if (error) {
          if (
            optionalMigrationTables.has(table) &&
            (error.code === '42P01' || error.code === 'PGRST205')
          ) {
            continue;
          }
          throw classifySupabaseError(`Failed to verify cleanup for ${table}`, error);
        }
        if ((count ?? 0) > 0) {
          throw new Error(`Owned rows still remain in ${table}; username not released.`);
        }
      }

      const { error: delUserErr } = await this.client
        .from('users')
        .delete()
        .eq('id', userId)
        .eq('deletion_status', 'pending_deletion');

      if (delUserErr) {
        throw classifySupabaseError('Failed to finalize account deletion', delUserErr);
      }
    });
  }

  private isMissingAdminMigration(err: { code?: string; message?: string } | null | undefined): boolean {
    if (!err) return false;
    return (
      err.code === '42P01' ||
      err.code === 'PGRST205' ||
      /admin_credentials|admin_sessions/i.test(err.message ?? '')
    );
  }

  private missingAdminMigrationError(): DatabaseConfigurationError {
    return new DatabaseConfigurationError(
      'Admin tables are missing in Supabase. Run supabase/migrations/0005_admin_and_limits.sql in your Supabase SQL Editor.',
      503
    );
  }

  async getAdminCredential(username: string): Promise<StoredAdminCredential | null> {
    return this.runAuthQuery('Failed to read admin credentials', async () => {
      const { data, error } = await this.client
        .from('admin_credentials')
        .select('username, password_hash, created_at, updated_at')
        .eq('username', username)
        .maybeSingle();

      if (error) {
        if (this.isMissingAdminMigration(error)) {
          return null;
        }
        throw classifySupabaseError('Failed to read admin credentials', error);
      }
      if (!data) return null;

      return {
        username: String(data.username),
        passwordHash: String(data.password_hash),
        createdAt: String(data.created_at),
        updatedAt: String(data.updated_at),
      };
    });
  }

  async bootstrapAdminCredential(input: {
    username: string;
    passwordHash: string;
  }): Promise<boolean> {
    return this.runAuthQuery('Failed to initialize admin account', async () => {
      const { error } = await this.client.from('admin_credentials').insert({
        username: input.username,
        password_hash: input.passwordHash,
      });

      if (error) {
        if (error.code === '23505') {
          return false;
        }
        if (this.isMissingAdminMigration(error)) {
          throw this.missingAdminMigrationError();
        }
        throw classifySupabaseError('Failed to initialize admin account', error);
      }

      return true;
    });
  }

  async updateAdminPasswordHash(input: {
    username: string;
    passwordHash: string;
  }): Promise<void> {
    return this.runAuthQuery('Failed to update admin password', async () => {
      const { error } = await this.client.from('admin_credentials').upsert(
        {
          username: input.username,
          password_hash: input.passwordHash,
        },
        { onConflict: 'username' }
      );

      if (error) {
        if (this.isMissingAdminMigration(error)) {
          throw this.missingAdminMigrationError();
        }
        throw classifySupabaseError('Failed to update admin password', error);
      }
    });
  }

  async createAdminSession(input: {
    username: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredAdminSession> {
    return this.runAuthQuery('Failed to create admin session', async () => {
      const { data, error } = await this.client
        .from('admin_sessions')
        .insert({
          username: input.username,
          token_hash: input.tokenHash,
          expires_at: input.expiresAt,
        })
        .select('id, username, token_hash, expires_at, created_at, last_seen_at')
        .single();

      if (error) {
        if (this.isMissingAdminMigration(error)) {
          throw this.missingAdminMigrationError();
        }
        throw classifySupabaseError('Failed to create admin session', error);
      }

      return {
        id: String(data.id),
        username: String(data.username),
        tokenHash: String(data.token_hash),
        expiresAt: String(data.expires_at),
        createdAt: String(data.created_at),
        lastSeenAt: String(data.last_seen_at),
      };
    });
  }

  async findActiveAdminSession(tokenHash: string): Promise<StoredAdminSession | null> {
    return this.runAuthQuery('Failed to validate admin session', async () => {
      const nowIso = new Date().toISOString();
      const { data, error } = await this.client
        .from('admin_sessions')
        .select('id, username, token_hash, expires_at, created_at, last_seen_at')
        .eq('token_hash', tokenHash)
        .gt('expires_at', nowIso)
        .maybeSingle();

      if (error) {
        if (this.isMissingAdminMigration(error)) {
          return null;
        }
        throw classifySupabaseError('Failed to validate admin session', error);
      }
      if (!data) return null;

      return {
        id: String(data.id),
        username: String(data.username),
        tokenHash: String(data.token_hash),
        expiresAt: String(data.expires_at),
        createdAt: String(data.created_at),
        lastSeenAt: String(data.last_seen_at),
      };
    });
  }

  async touchAdminSession(sessionId: string): Promise<void> {
    try {
      await this.client
        .from('admin_sessions')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', sessionId);
    } catch {
      // Non-critical session activity timestamp update
    }
  }

  async revokeAdminSessionByTokenHash(tokenHash: string): Promise<void> {
    return this.runAuthQuery('Failed to revoke admin session', async () => {
      const { error } = await this.client
        .from('admin_sessions')
        .delete()
        .eq('token_hash', tokenHash);
      if (error && !this.isMissingAdminMigration(error)) {
        throw classifySupabaseError('Failed to revoke admin session', error);
      }
    });
  }

  async revokeAllAdminSessions(username?: string): Promise<void> {
    return this.runAuthQuery('Failed to revoke admin sessions', async () => {
      let query = this.client.from('admin_sessions').delete();
      if (username) {
        query = query.eq('username', username);
      } else {
        query = query.neq('username', '');
      }
      const { error } = await query;
      if (error && !this.isMissingAdminMigration(error)) {
        throw classifySupabaseError('Failed to revoke admin sessions', error);
      }
    });
  }
}
