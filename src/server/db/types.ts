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

export interface AuthRepository {
  createUserWithProfile(input: {
    username: string;
    passwordHash: string;
    recoveryKeyHash: string;
    theme: ThemeMode;
  }): Promise<{ user: PublicUser; profile: UserProfile }>;

  findUserByUsername(username: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<StoredUser | null>;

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
}
