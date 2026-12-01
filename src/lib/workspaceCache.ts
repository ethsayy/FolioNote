interface CacheEntry<T> {
  value: T;
  updatedAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
let activeUserId: string | null = null;

function getStorageKey(userId: string, key: string): string {
  return `folionote_swr_${userId}:${key}`;
}

function getSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access failures in restricted contexts
  }
  return null;
}

function clearSessionStorageForAllUsers(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith('folionote_swr_')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage cleanup errors
  }
}

export function setWorkspaceCacheUser(userId: string | null): void {
  const normalized = userId ? userId.trim() : null;
  if (normalized === activeUserId) {
    return;
  }
  memoryCache.clear();
  clearSessionStorageForAllUsers();
  activeUserId = normalized;
}

export function getWorkspaceCacheUser(): string | null {
  return activeUserId;
}

export function getWorkspaceCache<T>(key: string, maxAgeMs = 5 * 60 * 1000): T | undefined {
  if (!activeUserId) return undefined;
  const fullKey = getStorageKey(activeUserId, key);

  const mem = memoryCache.get(fullKey) as CacheEntry<T> | undefined;
  if (mem) {
    if (Date.now() - mem.updatedAt <= maxAgeMs) {
      return mem.value;
    }
    memoryCache.delete(fullKey);
  }

  const storage = getSessionStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(fullKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.updatedAt !== 'number') {
      storage.removeItem(fullKey);
      return undefined;
    }
    if (Date.now() - parsed.updatedAt > maxAgeMs) {
      storage.removeItem(fullKey);
      return undefined;
    }
    memoryCache.set(fullKey, parsed);
    return parsed.value;
  } catch {
    return undefined;
  }
}

export function setWorkspaceCache<T>(key: string, value: T): void {
  if (!activeUserId) return;
  const fullKey = getStorageKey(activeUserId, key);
  const entry: CacheEntry<T> = { value, updatedAt: Date.now() };
  memoryCache.set(fullKey, entry);

  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(fullKey, JSON.stringify(entry));
  } catch {
    // Ignore sessionStorage quota limits; memory cache stays populated
  }
}

export function invalidateWorkspaceCache(prefix = ''): void {
  if (!activeUserId) {
    memoryCache.clear();
    return;
  }
  const fullPrefix = getStorageKey(activeUserId, prefix);
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(fullPrefix)) {
      memoryCache.delete(key);
    }
  }

  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(fullPrefix)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage cleanup errors
  }
}
