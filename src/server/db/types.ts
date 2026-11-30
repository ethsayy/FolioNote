import type { PublicUser, ThemeMode, UserProfile } from '../../shared/schemas';

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export interface StoredUser extends PublicUser {
  passwordHash: string;
  recoveryKeyHash: string;
  deletionStatus: 'active' | 'pending_deletion';
}

export interface StoredSession {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface StoredAdminCredential {
  username: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredAdminSession {
  id: string;
  username: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface AdminListedUser {
  id: string;
  username: string;
  deletionStatus: 'active' | 'pending_deletion';
  createdAt: string;
}

export interface AuthRepository {
  createUserWithProfile(input: {
    username: string;
    passwordHash: string;
    recoveryKeyHash: string;
    theme: ThemeMode;
  }): Promise<{ user: PublicUser; profile: UserProfile }>;

  findUserByUsername(username: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<StoredUser | null>;
  listUsersForAdmin(search?: string): Promise<AdminListedUser[]>;

  getProfile(userId: string): Promise<UserProfile | null>;
  updateTheme(userId: string, theme: ThemeMode): Promise<UserProfile>;

  createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredSession>;

  findActiveSessionWithUser(tokenHash: string): Promise<{
    session: StoredSession;
    user: PublicUser;
    profile: UserProfile;
  } | null>;

  touchSession(sessionId: string): Promise<void>;
  revokeSessionByTokenHash(tokenHash: string): Promise<void>;
  revokeAllUserSessions(userId: string): Promise<void>;

  updatePasswordAndRecoveryKey(input: {
    userId: string;
    passwordHash: string;
    recoveryKeyHash: string;
  }): Promise<void>;

  updateRecoveryKeyHash(input: {
    userId: string;
    recoveryKeyHash: string;
  }): Promise<void>;

  markUserPendingDeletion(userId: string): Promise<void>;
  purgeUserAuthData(userId: string): Promise<void>;
  finalizeUserDeletion(userId: string): Promise<void>;

  getAdminCredential(username: string): Promise<StoredAdminCredential | null>;
  bootstrapAdminCredential(input: {
    username: string;
    passwordHash: string;
  }): Promise<boolean>;
  updateAdminPasswordHash(input: {
    username: string;
    passwordHash: string;
  }): Promise<void>;
  createAdminSession(input: {
    username: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<StoredAdminSession>;
  findActiveAdminSession(tokenHash: string): Promise<StoredAdminSession | null>;
  touchAdminSession(sessionId: string): Promise<void>;
  revokeAdminSessionByTokenHash(tokenHash: string): Promise<void>;
  revokeAllAdminSessions(username?: string): Promise<void>;
}
