import crypto from 'node:crypto';

export type TokenEncryptionErrorCode =
  | 'missing_key'
  | 'invalid_key'
  | 'invalid_payload'
  | 'decrypt_failed';

export class TokenEncryptionError extends Error {
  readonly code: TokenEncryptionErrorCode;

  constructor(code: TokenEncryptionErrorCode, message: string) {
    super(message);
    this.name = 'TokenEncryptionError';
    this.code = code;
  }
}

export interface EncryptedSecretPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: string;
}

export type EncryptionKeyInput = string | Readonly<Record<string, string>>;

const AES_ALGORITHM = 'aes-256-gcm';
const REQUIRED_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const DEFAULT_KEY_VERSION = 'v1';

/**
 * Parses a 32-byte symmetric key from either:
 * - 64-character hex string
 * - 32-byte standard/URL-safe base64 string
 * Fails closed on empty, malformed, or wrong-length keys.
 */
export function parseEncryptionKey(rawKey: string): Buffer {
  if (typeof rawKey !== 'string') {
    throw new TokenEncryptionError('missing_key', 'Encryption key configuration is missing.');
  }

  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new TokenEncryptionError('missing_key', 'Encryption key configuration is missing.');
  }

  if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    if (trimmed.length !== REQUIRED_KEY_BYTES * 2) {
      throw new TokenEncryptionError(
        'invalid_key',
        'Hex encryption key must decode to exactly 32 bytes.'
      );
    }
    return Buffer.from(trimmed, 'hex');
  }

  // Normalize base64url characters to standard base64 for strict validation
  const normalizedBase64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedBase64)) {
    throw new TokenEncryptionError(
      'invalid_key',
      'Encryption key must be a valid 32-byte base64 or 64-character hex string.'
    );
  }

  const decoded = Buffer.from(normalizedBase64, 'base64');
  if (decoded.length !== REQUIRED_KEY_BYTES) {
    throw new TokenEncryptionError(
      'invalid_key',
      'Base64 encryption key must decode to exactly 32 bytes.'
    );
  }

  // Ensure no trailing non-zero padding bits / truncated corruption
  const unpaddedExpected = decoded.toString('base64').replace(/=+$/, '');
  const unpaddedActual = normalizedBase64.replace(/=+$/, '');
  if (unpaddedActual !== unpaddedExpected) {
    throw new TokenEncryptionError('invalid_key', 'Encryption key contains invalid base64 padding.');
  }

  return decoded;
}

export function isEncryptionKeyConfigured(keyInput: EncryptionKeyInput | undefined | null): boolean {
  if (!keyInput) return false;
  try {
    if (typeof keyInput === 'string') {
      parseEncryptionKey(keyInput);
      return true;
    }
    if (typeof keyInput === 'object') {
      const entries = Object.values(keyInput);
      if (entries.length === 0) return false;
      parseEncryptionKey(entries[0]);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function resolveKeyForVersion(keyInput: EncryptionKeyInput, keyVersion: string): Buffer {
  if (typeof keyVersion !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(keyVersion.trim())) {
    throw new TokenEncryptionError('invalid_payload', 'Encryption key version is invalid.');
  }
  const cleanVersion = keyVersion.trim();

  if (typeof keyInput === 'string') {
    return parseEncryptionKey(keyInput);
  }

  if (!keyInput || typeof keyInput !== 'object') {
    throw new TokenEncryptionError('missing_key', 'Encryption keyring configuration is missing.');
  }

  if (!Object.prototype.hasOwnProperty.call(keyInput, cleanVersion)) {
    throw new TokenEncryptionError(
      'invalid_key',
      `Encryption key for version "${cleanVersion}" is not configured.`
    );
  }

  const candidate = keyInput[cleanVersion];
  return parseEncryptionKey(candidate);
}

function decodeStrictBase64(value: string, expectedLength?: number): Buffer {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TokenEncryptionError('invalid_payload', 'Encrypted secret payload is incomplete.');
  }
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new TokenEncryptionError('invalid_payload', 'Encrypted secret payload encoding is invalid.');
  }
  const buf = Buffer.from(trimmed, 'base64');
  if (expectedLength !== undefined && buf.length !== expectedLength) {
    throw new TokenEncryptionError('invalid_payload', 'Encrypted secret payload length is invalid.');
  }
  return buf;
}

export function encryptSecret(
  plaintext: string,
  keyInput: EncryptionKeyInput,
  keyVersion: string = DEFAULT_KEY_VERSION
): EncryptedSecretPayload {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TokenEncryptionError('invalid_payload', 'Secret value must be a non-empty string.');
  }

  const cleanVersion = keyVersion.trim() || DEFAULT_KEY_VERSION;
  const key = resolveKeyForVersion(keyInput, cleanVersion);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  // Bind keyVersion as Additional Authenticated Data so version downgrade/tampering fails closed
  cipher.setAAD(Buffer.from(cleanVersion, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: cleanVersion,
  };
}

export function decryptSecret(
  payload: EncryptedSecretPayload,
  keyInput: EncryptionKeyInput
): string {
  if (!payload || typeof payload !== 'object') {
    throw new TokenEncryptionError('invalid_payload', 'Encrypted secret payload is missing.');
  }

  const cleanVersion = typeof payload.keyVersion === 'string' ? payload.keyVersion.trim() : '';
  const key = resolveKeyForVersion(keyInput, cleanVersion);
  const iv = decodeStrictBase64(payload.iv, IV_BYTES);
  const authTag = decodeStrictBase64(payload.authTag, AUTH_TAG_BYTES);
  const ciphertext = decodeStrictBase64(payload.ciphertext);

  if (ciphertext.length === 0) {
    throw new TokenEncryptionError('invalid_payload', 'Encrypted secret ciphertext is empty.');
  }

  try {
    const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(cleanVersion, 'utf8'));
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    if (!decrypted) {
      throw new TokenEncryptionError('decrypt_failed', 'Failed to decrypt stored credential.');
    }
    return decrypted;
  } catch (err) {
    if (err instanceof TokenEncryptionError) {
      throw err;
    }
    throw new TokenEncryptionError('decrypt_failed', 'Failed to decrypt stored credential.');
  }
}

/**
 * Scrubs Bearer credentials, Canvas-style access tokens, token query parameters,
 * and any caller-supplied secret literals before logging or raising safe errors.
 */
export function redactSensitiveText(
  text: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = []
): string {
  if (!text) return '';
  let result = text;

  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.trim().length > 0) {
      result = result.split(secret).join('[REDACTED]');
    }
  }

  // Redact Authorization / Bearer headers
  result = result.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  // Redact Canvas-style prefixed tokens (e.g. 1234~abcdef...)
  result = result.replace(/\b\d{1,10}~[A-Za-z0-9._-]{12,}\b/g, '[REDACTED]');
  // Redact token-like query or key=value fragments
  result = result.replace(
    /\b(access_token|refresh_token|authorization|client_secret|token)\s*([=:])\s*([^\s&"']+)/gi,
    '$1$2[REDACTED]'
  );

  return result;
}
