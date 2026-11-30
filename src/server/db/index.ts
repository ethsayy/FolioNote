import { getServerConfig } from '../env';
import { LocalDevAuthRepository } from './localDevRepo';
import { SupabaseAuthRepository } from './supabaseRepo';
import type { AuthRepository } from './types';
import {
  LocalDevWorkspaceRepository,
  SupabaseWorkspaceRepository,
  type WorkspaceRepository,
} from './workspaceRepo';

let cachedRepo: AuthRepository | null = null;
let cachedWorkspaceRepo: WorkspaceRepository | null = null;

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

