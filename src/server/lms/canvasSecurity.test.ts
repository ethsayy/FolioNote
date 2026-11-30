import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  CanvasUrlValidationError,
  isDisallowedIpAddress,
  sanitizeExternalHttpUrl,
  validateCanvasApiPaginationUrl,
  validateCanvasBaseUrl,
  validateCanvasFileDownloadUrl,
} from './security/canvasUrlValidator.ts';
import {
  extractExternalLinksFromHtml,
  extractPlainTextExcerpt,
  sanitizeLmsHtml,
} from './security/htmlSanitizer.ts';
import {
  TokenEncryptionError,
  decryptSecret,
  encryptSecret,
  isEncryptionKeyConfigured,
  parseEncryptionKey,
  redactSensitiveText,
} from './security/tokenEncryption.ts';

const PUBLIC_DNS = async () => [{ address: '54.212.100.12', family: 4 as const }];

test('AES-256-GCM encryption round-trips, enforces key length, detects tampering, and supports key rotation', () => {
  const keyV1 = crypto.randomBytes(32).toString('base64');
  const keyV2 = crypto.randomBytes(32).toString('hex');
  const fakeSecret = 'fake-test-token-placeholder-0001';

  const encrypted = encryptSecret(fakeSecret, keyV1, 'v1');
  assert.notEqual(encrypted.ciphertext, fakeSecret);
  assert.equal(encrypted.keyVersion, 'v1');
  assert.equal(decryptSecret(encrypted, keyV1), fakeSecret);

  // Key rotation via keyring
  const encryptedV2 = encryptSecret(fakeSecret, { v1: keyV1, v2: keyV2 }, 'v2');
  assert.equal(decryptSecret(encryptedV2, { v1: keyV1, v2: keyV2 }), fakeSecret);
  assert.equal(decryptSecret(encrypted, { v1: keyV1, v2: keyV2 }), fakeSecret);

  // Fail closed on missing or invalid-length keys
  assert.throws(() => parseEncryptionKey(''), (err: unknown) =>
    err instanceof TokenEncryptionError && err.code === 'missing_key'
  );
  assert.throws(
    () => parseEncryptionKey(Buffer.from('too-short').toString('base64')),
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'invalid_key'
  );
  assert.throws(
    () => parseEncryptionKey('abcd'.repeat(8)), // 32 hex chars = 16 bytes, not 32 bytes
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'invalid_key'
  );

  // Tamper detection (authTag, ciphertext, iv, keyVersion AAD mismatch, wrong key)
  const flippedTag = Buffer.from(encrypted.authTag, 'base64');
  flippedTag[0] ^= 0xff;
  assert.throws(
    () => decryptSecret({ ...encrypted, authTag: flippedTag.toString('base64') }, keyV1),
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'decrypt_failed'
  );

  const flippedCipher = Buffer.from(encrypted.ciphertext, 'base64');
  flippedCipher[0] ^= 0x01;
  assert.throws(
    () => decryptSecret({ ...encrypted, ciphertext: flippedCipher.toString('base64') }, keyV1),
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'decrypt_failed'
  );

  assert.throws(
    () => decryptSecret({ ...encrypted, keyVersion: 'v2' }, { v1: keyV1, v2: keyV2 }),
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'decrypt_failed'
  );

  assert.throws(
    () => decryptSecret(encrypted, keyV2),
    (err: unknown) => err instanceof TokenEncryptionError && err.code === 'decrypt_failed'
  );

  assert.equal(isEncryptionKeyConfigured(keyV1), true);
  assert.equal(isEncryptionKeyConfigured(keyV2), true);
  assert.equal(isEncryptionKeyConfigured(''), false);
  assert.equal(isEncryptionKeyConfigured('short-invalid-key'), false);
});

test('redactSensitiveText removes Bearer headers, Canvas-style tokens, and known secrets', () => {
  const secret = 'fake-secret-value-xyz';
  const raw = `GET failed with Authorization: Bearer ${secret} and token=99999~ABCDEFGHIJKLMNOPQRSTUV and access_token=abcdef123456`;
  const redacted = redactSensitiveText(raw, [secret]);
  assert.equal(redacted.includes(secret), false);
  assert.equal(redacted.includes('99999~ABCDEFGHIJKLMNOPQRSTUV'), false);
  assert.equal(redacted.includes('abcdef123456'), false);
  assert.match(redacted, /\[REDACTED\]/);
});

test('validateCanvasBaseUrl enforces HTTPS, host allowlist, and blocks SSRF targets and private DNS', async () => {
  const valid = await validateCanvasBaseUrl('https://ucshs-lms.instructure.com/', {
    allowedHosts: ['ucshs-lms.instructure.com'],
    resolveDns: PUBLIC_DNS,
  });
  assert.equal(valid.institutionOrigin, 'https://ucshs-lms.instructure.com');
  assert.equal(valid.hostname, 'ucshs-lms.instructure.com');

  const rejectedCases: Array<{ url: string; allowedHosts?: string[]; dnsIps?: string[] }> = [
    { url: 'http://ucshs-lms.instructure.com' },
    { url: 'https://user:pass@ucshs-lms.instructure.com' },
    { url: 'https://ucshs-lms.instructure.com:8443' },
    { url: 'https://ucshs-lms.instructure.com/courses/123' },
    { url: 'https://ucshs-lms.instructure.com?next=evil' },
    { url: 'https://ucshs-lms.instructure.com#frag' },
    { url: 'https://localhost' },
    { url: 'https://127.0.0.1' },
    { url: 'https://169.254.169.254' },
    { url: 'https://10.0.0.5' },
    { url: 'https://192.168.1.10' },
    { url: 'https://172.16.0.4' },
    { url: 'https://[::1]' },
    { url: 'https://[fc00::1]' },
    { url: 'https://metadata.google.internal' },
    { url: 'https://canvas.local' },
    { url: 'https://other-school.instructure.com', allowedHosts: ['ucshs-lms.instructure.com'] },
    // DNS rebinding / private DNS resolution
    { url: 'https://rebind.example.edu', dnsIps: ['127.0.0.1'] },
    { url: 'https://rebind2.example.edu', dnsIps: ['54.212.100.12', '169.254.169.254'] },
    { url: 'https://rebind6.example.edu', dnsIps: ['::ffff:10.0.0.1'] },
  ];

  for (const item of rejectedCases) {
    await assert.rejects(
      () =>
        validateCanvasBaseUrl(item.url, {
          allowedHosts: item.allowedHosts,
          resolveDns: item.dnsIps
            ? async () =>
                item.dnsIps!.map((ip) => ({
                  address: ip,
                  family: ip.includes(':') ? (6 as const) : (4 as const),
                }))
            : PUBLIC_DNS,
        }),
      (err: unknown) => err instanceof CanvasUrlValidationError
    );
  }

  // IP range classifier spot checks
  assert.equal(isDisallowedIpAddress('127.0.0.1'), true);
  assert.equal(isDisallowedIpAddress('10.20.30.40'), true);
  assert.equal(isDisallowedIpAddress('100.64.0.1'), true);
  assert.equal(isDisallowedIpAddress('169.254.169.254'), true);
  assert.equal(isDisallowedIpAddress('172.31.255.254'), true);
  assert.equal(isDisallowedIpAddress('192.168.100.1'), true);
  assert.equal(isDisallowedIpAddress('fe80::1'), true);
  assert.equal(isDisallowedIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isDisallowedIpAddress('54.212.100.12'), false);
  assert.equal(isDisallowedIpAddress('2606:4700:4700::1111'), false);
});

test('pagination, file download, and external URL validators block cross-origin and unsafe URLs', async () => {
  const origin = 'https://ucshs-lms.instructure.com';
  const validNext = validateCanvasApiPaginationUrl(
    'https://ucshs-lms.instructure.com/api/v1/courses/10/assignments?page=bookmark%3A2',
    origin
  );
  assert.match(validNext, /^https:\/\/ucshs-lms\.instructure\.com\/api\/v1\//);

  assert.throws(
    () =>
      validateCanvasApiPaginationUrl(
        'https://evil.example.com/api/v1/courses/10/assignments',
        origin
      ),
    (err: unknown) => err instanceof CanvasUrlValidationError
  );
  assert.throws(
    () => validateCanvasApiPaginationUrl('https://ucshs-lms.instructure.com/login', origin),
    (err: unknown) => err instanceof CanvasUrlValidationError
  );
  assert.throws(
    () =>
      validateCanvasApiPaginationUrl(
        'https://ucshs-lms.instructure.com/api/v1/../../admin',
        origin
      ),
    (err: unknown) => err instanceof CanvasUrlValidationError
  );

  const safeDownload = await validateCanvasFileDownloadUrl(
    'https://instructure-uploads.s3.us-east-1.amazonaws.com/file.pdf?X-Amz-Signature=abc',
    { resolveDns: PUBLIC_DNS }
  );
  assert.match(safeDownload, /^https:\/\//);

  await assert.rejects(
    () =>
      validateCanvasFileDownloadUrl('https://internal-cdn.example.com/secret', {
        resolveDns: async () => [{ address: '10.1.2.3', family: 4 }],
      }),
    (err: unknown) => err instanceof CanvasUrlValidationError
  );

  assert.equal(sanitizeExternalHttpUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalHttpUrl('http://127.0.0.1:8080/admin'), null);
  assert.equal(
    sanitizeExternalHttpUrl('https://docs.python.org/3/tutorial/'),
    'https://docs.python.org/3/tutorial/'
  );
});

test('HTML sanitizer strips XSS payloads, unsafe schemes, inline styles, and extracts safe excerpts/links', () => {
  const origin = 'https://ucshs-lms.instructure.com';
  const dirty = `
    <h2 style="color:red" onclick="alert(1)">Week 1 Syllabus</h2>
    <script>fetch('https://evil.test')</script>
    <iframe src="https://evil.test/frame"></iframe>
    <svg onload="alert(2)"><circle cx="5" cy="5" r="5"/></svg>
    <p>Read <a href="javascript:alert(3)" onclick="evil()">bad link</a> and
       <a href="https://khanacademy.org/math">Khan Academy</a> and
       <a href="/courses/101/modules">Canvas Modules</a>.
    </p>
    <img src="x" onerror="alert(4)" />
    <xmp><img src=x onerror=alert(5)></xmp>
  `;

  const clean = sanitizeLmsHtml(dirty, { baseOrigin: origin });
  assert.ok(clean);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('<xmp'), false);
  assert.equal(clean.includes('<iframe'), false);
  assert.equal(clean.includes('<svg'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('onerror'), false);
  assert.equal(clean.includes('style='), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.match(clean, /href="https:\/\/khanacademy\.org\/math"/);
  assert.match(clean, /rel="noopener noreferrer"/);
  assert.match(clean, /href="https:\/\/ucshs-lms\.instructure\.com\/courses\/101\/modules"/);

  const excerpt = extractPlainTextExcerpt(dirty, 80);
  assert.ok(excerpt);
  assert.equal(excerpt.includes('fetch'), false);
  assert.match(excerpt, /Week 1 Syllabus/);

  // Only external links outside Canvas origin should be returned
  const externalLinks = extractExternalLinksFromHtml(clean, origin);
  assert.equal(externalLinks.length, 1);
  assert.deepEqual(externalLinks[0], {
    title: 'Khan Academy',
    destinationUrl: 'https://khanacademy.org/math',
  });
});
