import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cachedFallbackBaseDir: string | null = null;

function isDirWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    }
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the local-dev storage directory. If an explicit path is supplied (e.g. unit tests),
 * it is used directly. Otherwise, `.local-dev-data` under CWD is preferred, falling back to
 * OS temp storage when running on a read-only filesystem (such as serverless /var/task).
 */
export function resolveLocalDevBaseDir(explicitBaseDir?: string): string {
  if (explicitBaseDir) {
    return explicitBaseDir;
  }
  const preferred = path.resolve(process.cwd(), '.local-dev-data');
  if (isDirWritable(preferred)) {
    return preferred;
  }
  if (!cachedFallbackBaseDir) {
    cachedFallbackBaseDir = path.join(os.tmpdir(), 'folionote-local-dev-data');
  }
  return cachedFallbackBaseDir;
}
