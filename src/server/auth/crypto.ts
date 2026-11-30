import crypto from 'node:crypto';
import { normalizeRecoveryKey } from '../../shared/schemas';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;

const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function scryptAsync(secret: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      secret,
      salt,
      KEY_LENGTH,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

export async function hashSecret(secret: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(secret, salt);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifySecret(secret: string, storedHash: string): Promise<boolean> {
  if (typeof secret !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const hashHex = parts[5];

  if (
    !Number.isSafeInteger(n) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    n < 2 ||
    (n & (n - 1)) !== 0 ||
    r < 1 ||
    p < 1 ||
    !saltHex ||
    !hashHex ||
    saltHex.length % 2 !== 0 ||
    hashHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(hashHex)
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }

  try {
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(secret, salt, expected.length, { N: n, r, p }, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });

    if (derived.length !== expected.length) {
      return false;
    }

    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// Precomputed dummy scrypt hash to equalize timing when a username is not found on login.
const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$000102030405060708090a0b0c0d0e0f$000102030405060708090a0b0c0d0e0f000102030405060708090a0b0c0d0e0f000102030405060708090a0b0c0d0e0f000102030405060708090a0b0c0d0e0f';

export async function hashPassword(password: string): Promise<string> {
  return hashSecret(password);
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return verifySecret(password, storedHash);
}

export async function simulatePasswordVerify(password: string): Promise<void> {
  await verifySecret(password, DUMMY_PASSWORD_HASH);
}

export function generateRecoveryKey(): string {
  const chars: string[] = [];
  const randomBytes = crypto.randomBytes(24);
  for (let i = 0; i < 24; i++) {
    chars.push(RECOVERY_ALPHABET[randomBytes[i] % RECOVERY_ALPHABET.length]);
  }
  const groups = [
    chars.slice(0, 4).join(''),
    chars.slice(4, 8).join(''),
    chars.slice(8, 12).join(''),
    chars.slice(12, 16).join(''),
    chars.slice(16, 20).join(''),
    chars.slice(20, 24).join(''),
  ];
  return `FN-${groups.join('-')}`;
}

export async function hashRecoveryKey(rawKey: string): Promise<string> {
  return hashSecret(normalizeRecoveryKey(rawKey));
}

export async function verifyRecoveryKey(inputKey: string, storedHash: string): Promise<boolean> {
  return verifySecret(normalizeRecoveryKey(inputKey), storedHash);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
