import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PublicUser, ThemeMode, UserProfile } from '../../shared/schemas';
import { classifySupabaseError } from './supabaseError';
import {
  ConflictError,
  type AuthRepository,
  type StoredSession,
  type StoredUser,
} from './types';

export class SupabaseAuthRepository implements AuthRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  async createUserWithProfile(input: {
    username: string;
    passwordHash: string;
    recoveryKeyHash: string;
    theme: ThemeMode;
  }): Promise<{ user: PublicUser; profile: UserProfile }> {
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
  }

  async findUserByUsername(username: string): Promise<StoredUser | null> {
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
  }

  async findUserById(userId: string): Promise<StoredUser | null> {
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
  }

  async getProfile(userId: string): Promise<UserProfile | null> {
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
  }

  async updateTheme(userId: string, theme: ThemeMode): Promise<UserProfile> {
    const { data, error } = await this.client
      .from('profiles')
      .update({ theme })
      .eq('user_id', userId)
      .select('user_id, theme, updated_at')
      .single();

    if (error) {
      throw classifySupabaseError('Failed to update theme', error);
    }

    return {
      userId: data.user_id,
      theme: data.theme as ThemeMode,
      updatedAt: data.updated_at,
    };
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredSession> {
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
  }

  async findActiveSessionWithUser(tokenHash: string): Promise<{
    session: StoredSession;
    user: PublicUser;
    profile: UserProfile;
  } | null> {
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

    const user = await this.findUserById(sessionRow.user_id);
    if (!user || user.deletionStatus !== 'active') {
      return null;
    }

    const profile = (await this.getProfile(user.id)) ?? {
      userId: user.id,
      theme: 'light' as ThemeMode,
      updatedAt: user.createdAt,
    };

    return {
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
  }

  async touchSession(sessionId: string): Promise<void> {
    await this.client
      .from('sessions')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', sessionId);
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    const { error } = await this.client.from('sessions').delete().eq('token_hash', tokenHash);
    if (error) {
      throw classifySupabaseError('Failed to revoke session', error);
    }
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    const { error } = await this.client.from('sessions').delete().eq('user_id', userId);
    if (error) {
      throw classifySupabaseError('Failed to revoke user sessions', error);
    }
  }

  async updatePasswordAndRecoveryKey(input: {
    userId: string;
    passwordHash: string;
    recoveryKeyHash: string;
  }): Promise<void> {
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
  }
}
