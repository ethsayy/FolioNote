import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PublicUser, ThemeMode, UserProfile } from '../../shared/schemas';
import { resolveLocalDevBaseDir } from './localDevDir';
import {
  ConflictError,
  type AdminListedUser,
  type AuthRepository,
  type StoredAdminCredential,
  type StoredAdminSession,
  type StoredSession,
  type StoredUser,
} from './types';

interface LocalStoreData {
  users: StoredUser[];
  profiles: UserProfile[];
  sessions: StoredSession[];
  adminCredentials: StoredAdminCredential[];
  adminSessions: StoredAdminSession[];
}

export class LocalDevAuthRepository implements AuthRepository {
  private readonly filePath: string;
  private data: LocalStoreData;

  constructor(storagePath?: string) {
    this.filePath =
      storagePath ?? path.resolve(resolveLocalDevBaseDir(), 'auth-store.json');
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): LocalStoreData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
        return {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
          adminCredentials: Array.isArray(parsed.adminCredentials) ? parsed.adminCredentials : [],
          adminSessions: Array.isArray(parsed.adminSessions) ? parsed.adminSessions : [],
        };
      }
    } catch {
      // Recover cleanly with empty store if dev file was corrupted
    }
    return { users: [], profiles: [], sessions: [], adminCredentials: [], adminSessions: [] };
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const tmpPath = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  async createUserWithProfile(input: {
    username: string;
    passwordHash: string;
    recoveryKeyHash: string;
    theme: ThemeMode;
  }): Promise<{ user: PublicUser; profile: UserProfile }> {
    const exists = this.data.users.some((u) => u.username === input.username);
    if (exists) {
      throw new ConflictError('Username is unavailable.');
    }

    const now = new Date().toISOString();
    const user: StoredUser = {
      id: crypto.randomUUID(),
      username: input.username,
      passwordHash: input.passwordHash,
      recoveryKeyHash: input.recoveryKeyHash,
      deletionStatus: 'active',
      createdAt: now,
    };

    const profile: UserProfile = {
      userId: user.id,
      theme: input.theme,
      updatedAt: now,
    };

    this.data.users.push(user);
    this.data.profiles.push(profile);
    this.persist();

    return {
      user: { id: user.id, username: user.username, createdAt: user.createdAt },
      profile,
    };
  }

  async findUserByUsername(username: string): Promise<StoredUser | null> {
    return this.data.users.find((u) => u.username === username) ?? null;
  }

  async findUserById(userId: string): Promise<StoredUser | null> {
    return this.data.users.find((u) => u.id === userId) ?? null;
  }

  async listUsersForAdmin(search?: string): Promise<AdminListedUser[]> {
    const query = search?.trim().toLowerCase() ?? '';
    return this.data.users
      .filter((u) => !query || u.username.toLowerCase().includes(query))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((u) => ({
        id: u.id,
        username: u.username,
        deletionStatus: u.deletionStatus,
        createdAt: u.createdAt,
      }));
  }

  async getProfile(userId: string): Promise<UserProfile | null> {
    return this.data.profiles.find((p) => p.userId === userId) ?? null;
  }

  async updateTheme(userId: string, theme: ThemeMode): Promise<UserProfile> {
    const now = new Date().toISOString();
    let profile = this.data.profiles.find((p) => p.userId === userId);
    if (!profile) {
      profile = { userId, theme, updatedAt: now };
      this.data.profiles.push(profile);
    } else {
      profile.theme = theme;
      profile.updatedAt = now;
    }
    this.persist();
    return { ...profile };
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredSession> {
    const now = new Date().toISOString();
    const session: StoredSession = {
      id: crypto.randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      createdAt: now,
      lastSeenAt: now,
    };
    this.data.sessions.push(session);
    this.persist();
    return { ...session };
  }

  async findActiveSessionWithUser(tokenHash: string): Promise<{
    session: StoredSession;
    user: PublicUser;
    profile: UserProfile;
  } | null> {
    const nowMs = Date.now();
    const session = this.data.sessions.find(
      (s) => s.tokenHash === tokenHash && Date.parse(s.expiresAt) > nowMs
    );
    if (!session) return null;

    const user = this.data.users.find(
      (u) => u.id === session.userId && u.deletionStatus === 'active'
    );
    if (!user) return null;

    const profile = this.data.profiles.find((p) => p.userId === user.id) ?? {
      userId: user.id,
      theme: 'light' as ThemeMode,
      updatedAt: user.createdAt,
    };

    return {
      session: { ...session },
      user: { id: user.id, username: user.username, createdAt: user.createdAt },
      profile: { ...profile },
    };
  }

  async touchSession(sessionId: string): Promise<void> {
    const session = this.data.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.lastSeenAt = new Date().toISOString();
      this.persist();
    }
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.data.sessions.length !== before) {
      this.persist();
    }
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    if (this.data.sessions.length !== before) {
      this.persist();
    }
  }

  async updatePasswordAndRecoveryKey(input: {
    userId: string;
    passwordHash: string;
    recoveryKeyHash: string;
  }): Promise<void> {
    const user = this.data.users.find((u) => u.id === input.userId);
    if (!user) {
      throw new Error('User not found.');
    }
    user.passwordHash = input.passwordHash;
    user.recoveryKeyHash = input.recoveryKeyHash;
    this.persist();
  }

  async updateRecoveryKeyHash(input: {
    userId: string;
    recoveryKeyHash: string;
  }): Promise<void> {
    const user = this.data.users.find((u) => u.id === input.userId);
    if (!user) {
      throw new Error('User not found.');
    }
    user.recoveryKeyHash = input.recoveryKeyHash;
    this.persist();
  }

  async markUserPendingDeletion(userId: string): Promise<void> {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) {
      return;
    }
    if (user.deletionStatus !== 'pending_deletion') {
      user.deletionStatus = 'pending_deletion';
      this.persist();
    }
  }

  async purgeUserAuthData(userId: string): Promise<void> {
    const prevSessions = this.data.sessions.length;
    const prevProfiles = this.data.profiles.length;
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    this.data.profiles = this.data.profiles.filter((p) => p.userId !== userId);
    if (
      this.data.sessions.length !== prevSessions ||
      this.data.profiles.length !== prevProfiles
    ) {
      this.persist();
    }
  }

  async finalizeUserDeletion(userId: string): Promise<void> {
    const hasLeftoverSessions = this.data.sessions.some((s) => s.userId === userId);
    const hasLeftoverProfiles = this.data.profiles.some((p) => p.userId === userId);
    if (hasLeftoverSessions || hasLeftoverProfiles) {
      throw new Error('Cannot release username while auth records remain.');
    }
    const prevUsers = this.data.users.length;
    this.data.users = this.data.users.filter((u) => u.id !== userId);
    if (this.data.users.length !== prevUsers) {
      this.persist();
    }
  }

  async getAdminCredential(username: string): Promise<StoredAdminCredential | null> {
    const found = this.data.adminCredentials.find((c) => c.username === username);
    return found ? { ...found } : null;
  }

  async bootstrapAdminCredential(input: {
    username: string;
    passwordHash: string;
  }): Promise<boolean> {
    if (this.data.adminCredentials.some((c) => c.username === input.username)) {
      return false;
    }
    const now = new Date().toISOString();
    this.data.adminCredentials.push({
      username: input.username,
      passwordHash: input.passwordHash,
      createdAt: now,
      updatedAt: now,
    });
    this.persist();
    return true;
  }

  async updateAdminPasswordHash(input: {
    username: string;
    passwordHash: string;
  }): Promise<void> {
    const existing = this.data.adminCredentials.find((c) => c.username === input.username);
    const now = new Date().toISOString();
    if (existing) {
      existing.passwordHash = input.passwordHash;
      existing.updatedAt = now;
    } else {
      this.data.adminCredentials.push({
        username: input.username,
        passwordHash: input.passwordHash,
        createdAt: now,
        updatedAt: now,
      });
    }
    this.persist();
  }

  async createAdminSession(input: {
    username: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredAdminSession> {
    const now = new Date().toISOString();
    const session: StoredAdminSession = {
      id: crypto.randomUUID(),
      username: input.username,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      createdAt: now,
      lastSeenAt: now,
    };
    this.data.adminSessions.push(session);
    this.persist();
    return { ...session };
  }

  async findActiveAdminSession(tokenHash: string): Promise<StoredAdminSession | null> {
    const nowMs = Date.now();
    const session = this.data.adminSessions.find(
      (s) => s.tokenHash === tokenHash && Date.parse(s.expiresAt) > nowMs
    );
    return session ? { ...session } : null;
  }

  async touchAdminSession(sessionId: string): Promise<void> {
    const session = this.data.adminSessions.find((s) => s.id === sessionId);
    if (session) {
      session.lastSeenAt = new Date().toISOString();
      this.persist();
    }
  }

  async revokeAdminSessionByTokenHash(tokenHash: string): Promise<void> {
    const before = this.data.adminSessions.length;
    this.data.adminSessions = this.data.adminSessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.data.adminSessions.length !== before) {
      this.persist();
    }
  }

  async revokeAllAdminSessions(username?: string): Promise<void> {
    const before = this.data.adminSessions.length;
    this.data.adminSessions = username
      ? this.data.adminSessions.filter((s) => s.username !== username)
      : [];
    if (this.data.adminSessions.length !== before) {
      this.persist();
    }
  }
}
