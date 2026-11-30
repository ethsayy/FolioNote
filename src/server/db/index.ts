import { getServerConfig } from '../env';
import { LocalDevAuthRepository } from './localDevRepo';
import { SupabaseAuthRepository } from './supabaseRepo';
import type { AuthRepository } from './types';
import {
  LocalDevWorkspaceRepository,
  SupabaseWorkspaceRepository,
  type WorkspaceRepository,
} from './workspaceRepo';
import {
  LocalDevNotesRepository,
  SupabaseNotesRepository,
  type NotesRepository,
} from './notesRepo';
import {
  LocalDevQuizzesRepository,
  SupabaseQuizzesRepository,
  type QuizzesRepository,
} from './quizzesRepo';
import { LocalDevSchoolRepository } from './schoolLocalDevRepo';
import type { SchoolRepository } from './schoolRepo';
import { SupabaseSchoolRepository } from './schoolSupabaseRepo';

let cachedRepo: AuthRepository | null = null;
let cachedWorkspaceRepo: WorkspaceRepository | null = null;
let cachedNotesRepo: NotesRepository | null = null;
let cachedQuizzesRepo: QuizzesRepository | null = null;
let cachedSchoolRepo: SchoolRepository | null = null;

export function getAuthRepository(): AuthRepository {
  if (!cachedRepo) {
    const config = getServerConfig();
    if (config.backendMode === 'supabase') {
      cachedRepo = new SupabaseAuthRepository(
        config.supabaseUrl,
        config.supabaseServiceRoleKey
      );
    } else {
      cachedRepo = new LocalDevAuthRepository();
    }
  }
  return cachedRepo;
}

export function getWorkspaceRepository(): WorkspaceRepository {
  if (!cachedWorkspaceRepo) {
    const config = getServerConfig();
    if (config.backendMode === 'supabase') {
      cachedWorkspaceRepo = new SupabaseWorkspaceRepository(
        config.supabaseUrl,
        config.supabaseServiceRoleKey
      );
    } else {
      cachedWorkspaceRepo = new LocalDevWorkspaceRepository();
    }
  }
  return cachedWorkspaceRepo;
}

export function getNotesRepository(): NotesRepository {
  if (!cachedNotesRepo) {
    const config = getServerConfig();
    if (config.backendMode === 'supabase') {
      cachedNotesRepo = new SupabaseNotesRepository(
        config.supabaseUrl,
        config.supabaseServiceRoleKey
      );
    } else {
      cachedNotesRepo = new LocalDevNotesRepository();
    }
  }
  return cachedNotesRepo;
}

export function getQuizzesRepository(): QuizzesRepository {
  if (!cachedQuizzesRepo) {
    const config = getServerConfig();
    if (config.backendMode === 'supabase') {
      cachedQuizzesRepo = new SupabaseQuizzesRepository(
        config.supabaseUrl,
        config.supabaseServiceRoleKey
      );
    } else {
      cachedQuizzesRepo = new LocalDevQuizzesRepository();
    }
  }
  return cachedQuizzesRepo;
}

export function getSchoolRepository(): SchoolRepository {
  if (!cachedSchoolRepo) {
    const config = getServerConfig();
    if (config.backendMode === 'supabase') {
      cachedSchoolRepo = new SupabaseSchoolRepository(
        config.supabaseUrl,
        config.supabaseServiceRoleKey
      );
    } else {
      cachedSchoolRepo = new LocalDevSchoolRepository(undefined, () => getNotesRepository());
    }
  }
  return cachedSchoolRepo;
}
