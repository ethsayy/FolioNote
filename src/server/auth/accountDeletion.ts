import type { NotesRepository } from '../db/notesRepo';
import type { QuizzesRepository } from '../db/quizzesRepo';
import type { SchoolRepository } from '../db/schoolRepo';
import type { AuthRepository } from '../db/types';
import type { WorkspaceRepository } from '../db/workspaceRepo';

export class AccountCleanupIncompleteError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = 'AccountCleanupIncompleteError';
  }
}

export interface ExecuteAccountDeletionInput {
  userId: string;
  authRepo: AuthRepository;
  workspaceRepo: WorkspaceRepository;
  notesRepo: NotesRepository;
  quizzesRepo: QuizzesRepository;
  schoolRepo?: SchoolRepository;
  maxAttempts?: number;
  retryDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a retryable, idempotent cascading account deletion across all
 * storage buckets and database tables.
 *
 * Order of operations:
 * 1. Mark `users.deletion_status = 'pending_deletion'` so the username remains
 *    reserved and the user cannot re-authenticate during cleanup.
 * 2. Revoke all active user sessions immediately.
 * 3. Purge child data and storage objects in dependency-safe order with retries.
 * 4. Delete the `users` row (releasing the username) ONLY after every purge step
 *    and verification check completes without error.
 */
export async function executeAccountDeletion({
  userId,
  authRepo,
  workspaceRepo,
  notesRepo,
  quizzesRepo,
  schoolRepo,
  maxAttempts = 3,
  retryDelayMs = 150,
}: ExecuteAccountDeletionInput): Promise<void> {
  const attempts = Math.max(1, maxAttempts);

  await authRepo.markUserPendingDeletion(userId);
  await authRepo.revokeAllUserSessions(userId);

  let lastError: unknown = null;
  let purged = false;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      if (schoolRepo) {
        await schoolRepo.purgeUserSchoolData(userId);
      }
      await quizzesRepo.purgeUserQuizzesData(userId);
      await notesRepo.purgeUserNotesData(userId);
      await workspaceRepo.purgeUserWorkspaceData(userId);
      await authRepo.purgeUserAuthData(userId);
      purged = true;
      break;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(retryDelayMs * attempt);
      }
    }
  }

  if (!purged) {
    const reason = lastError instanceof Error ? lastError.message : 'Unexpected cleanup error';
    console.error('[account deletion] cleanup incomplete for user', userId, reason);
    throw new AccountCleanupIncompleteError(
      'Account cleanup could not finish right now. All sessions have been revoked and your username remains reserved until cleanup succeeds.'
    );
  }

  try {
    await authRepo.finalizeUserDeletion(userId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unexpected finalization error';
    console.error('[account deletion] finalization failed for user', userId, reason);
    throw new AccountCleanupIncompleteError(
      'Account cleanup could not finish right now. All sessions have been revoked and your username remains reserved until cleanup succeeds.'
    );
  }
}
