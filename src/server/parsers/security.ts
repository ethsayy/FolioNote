import path from 'node:path';
import JSZip from 'jszip';

export const DEFAULT_MAX_ZIP_ENTRIES = 1000;
export const DEFAULT_MAX_ZIP_TOTAL_BYTES = 80 * 1024 * 1024; // 80 MB uncompressed
export const DEFAULT_MAX_ZIP_ENTRY_BYTES = 35 * 1024 * 1024; // 35 MB per uncompressed entry
export const DEFAULT_MAX_ZIP_DEPTH = 12;

export const REJECTED_ACTIVE_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.mjs',
  '.cjs',
  '.hta',
  '.msi',
  '.scr',
  '.jar',
  '.sh',
  '.bin',
  '.docm',
  '.pptm',
  '.xlsm',
  '.dotm',
  '.potm',
  '.html',
  '.htm',
  '.svg',
]);

const EXPECTED_MIMES_BY_EXT: Record<string, string[]> = {
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
    '',
  ],
  '.pptx': [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
    '',
  ],
  '.pdf': ['application/pdf', 'application/x-pdf', 'application/octet-stream', ''],
  '.txt': ['text/plain', 'application/octet-stream', ''],
  '.md': ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream', ''],
  '.png': ['image/png', 'application/octet-stream', ''],
  '.jpg': ['image/jpeg', 'image/pjpeg', 'application/octet-stream', ''],
  '.jpeg': ['image/jpeg', 'image/pjpeg', 'application/octet-stream', ''],
};

export interface SignatureValidationResult {
  valid: boolean;
  detectedKind: 'zip_openxml' | 'pdf' | 'png' | 'jpeg' | 'utf8_text' | 'unknown';
  error?: string;
}

export function normalizeExtension(fileNameOrExt: string): string {
  const clean = fileNameOrExt.trim().toLowerCase();
  if (clean.startsWith('.') && !clean.includes('/') && !clean.includes('\\')) {
    return clean;
  }
  return path.posix.extname(clean);
}

export function hasZipMagic(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  );
}

export function hasPdfMagic(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  // Allow leading whitespace/BOM before %PDF- (within first 16 bytes)
  const head = buffer.subarray(0, Math.min(16, buffer.length)).toString('ascii');
  return head.includes('%PDF-');
}

export function hasPngMagic(buffer: Buffer): boolean {
  if (buffer.length < 8) return false;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return sig.every((byte, idx) => buffer[idx] === byte);
}

export function hasJpegMagic(buffer: Buffer): boolean {
  if (buffer.length < 3) return false;
  return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

export function looksLikeSafePlainText(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  // Reject binary signatures masquerading as .txt/.md
  if (hasZipMagic(buffer) || hasPdfMagic(buffer) || hasPngMagic(buffer) || hasJpegMagic(buffer)) {
    return false;
  }
  const sampleLimit = Math.min(buffer.length, 64 * 1024);
  for (let i = 0; i < sampleLimit; i += 1) {
    if (buffer[i] === 0x00) {
      return false;
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    // Allow Latin-1/Windows-1252 readable plain text if it contains printable characters and no NUL bytes
    return true;
  }
}

export function verifyFileSignature(
  buffer: Buffer,
  fileNameOrExt: string,
  declaredMime = ''
): SignatureValidationResult {
  const ext = normalizeExtension(fileNameOrExt);
  const normalizedMime = declaredMime.split(';')[0].trim().toLowerCase();

  if (!buffer || buffer.length === 0) {
    return { valid: false, detectedKind: 'unknown', error: 'Uploaded file is empty.' };
  }

  const allowedMimes = EXPECTED_MIMES_BY_EXT[ext];
  if (!allowedMimes) {
    return {
      valid: false,
      detectedKind: 'unknown',
      error: `Unsupported file format (${ext || 'unknown'}). Macro-enabled and executable formats are not accepted.`,
    };
  }

  if (normalizedMime && !allowedMimes.includes(normalizedMime)) {
    return {
      valid: false,
      detectedKind: 'unknown',
      error: `Declared MIME type (${normalizedMime}) does not match file extension ${ext}.`,
    };
  }

  if (ext === '.docx' || ext === '.pptx') {
    if (!hasZipMagic(buffer)) {
      return {
        valid: false,
        detectedKind: 'unknown',
        error: `File signature mismatch: ${ext} must be a valid OpenXML ZIP archive.`,
      };
    }
    return { valid: true, detectedKind: 'zip_openxml' };
  }

  if (ext === '.pdf') {
    if (!hasPdfMagic(buffer)) {
      return {
        valid: false,
        detectedKind: 'unknown',
        error: 'File signature mismatch: expected %PDF- header for .pdf file.',
      };
    }
    return { valid: true, detectedKind: 'pdf' };
  }

  if (ext === '.png') {
    if (!hasPngMagic(buffer)) {
      return {
        valid: false,
        detectedKind: 'unknown',
        error: 'File signature mismatch: invalid PNG image header.',
      };
    }
    return { valid: true, detectedKind: 'png' };
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    if (!hasJpegMagic(buffer)) {
      return {
        valid: false,
        detectedKind: 'unknown',
        error: 'File signature mismatch: invalid JPEG image header.',
      };
    }
    return { valid: true, detectedKind: 'jpeg' };
  }

  if (ext === '.txt' || ext === '.md') {
    if (!looksLikeSafePlainText(buffer)) {
      return {
        valid: false,
        detectedKind: 'unknown',
        error: `File signature mismatch: ${ext} appears to contain binary content.`,
      };
    }
    return { valid: true, detectedKind: 'utf8_text' };
  }

  return { valid: false, detectedKind: 'unknown', error: 'Unsupported file signature.' };
}

export interface SafeZipLimits {
  maxEntries?: number;
  maxTotalBytes?: number;
  maxEntryBytes?: number;
  maxDepth?: number;
}

export interface SafeZipArchive {
  zip: JSZip;
  entryNames: string[];
  totalUncompressedBytes: number;
  readTextEntry: (entryName: string, maxBytes?: number) => Promise<string | null>;
  readBinaryEntry: (entryName: string, maxBytes?: number) => Promise<Buffer | null>;
}

export function isSafeZipEntryPath(entryName: string, maxDepth = DEFAULT_MAX_ZIP_DEPTH): boolean {
  if (!entryName || entryName.includes('\0') || entryName.includes('\\')) {
    return false;
  }
  if (entryName.startsWith('/')) {
    return false;
  }
  const segments = entryName.split('/').filter((seg) => seg.length > 0);
  if (segments.length > maxDepth) {
    return false;
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      return false;
    }
  }
  return true;
}

export function isDangerousZipEntry(entryName: string): boolean {
  const lower = entryName.toLowerCase();
  const base = path.posix.basename(lower);

  if (
    lower.includes('vbaproject.bin') ||
    lower.includes('vbadata.xml') ||
    lower.includes('/activex/') ||
    lower.startsWith('activex/') ||
    lower.includes('/embeddings/')
  ) {
    return true;
  }

  const ext = path.posix.extname(base);
  if (ext && REJECTED_ACTIVE_EXTENSIONS.has(ext)) {
    return true;
  }

  return false;
}

export async function inspectZipSafely(
  buffer: Buffer,
  limits: SafeZipLimits = {}
): Promise<SafeZipArchive> {
  const maxEntries = limits.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_MAX_ZIP_TOTAL_BYTES;
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_MAX_ZIP_ENTRY_BYTES;
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_ZIP_DEPTH;

  if (!hasZipMagic(buffer)) {
    throw new Error('Archive header is invalid or corrupted.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  } catch {
    throw new Error('Archive could not be opened safely (corrupted or unsupported ZIP structure).');
  }

  const entries = Object.values(zip.files);
  if (entries.length > maxEntries) {
    throw new Error(`Archive contains too many entries (${entries.length} > ${maxEntries}).`);
  }

  const safeNames: string[] = [];
  let runningTotalBytes = 0;

  for (const entry of entries) {
    if (!isSafeZipEntryPath(entry.name, maxDepth)) {
      throw new Error(`Archive contains an unsafe path (${entry.name}).`);
    }

    if (entry.dir) continue;

    if (isDangerousZipEntry(entry.name)) {
      throw new Error(
        `Archive contains macros, active content, or embedded scripts (${path.posix.basename(entry.name)}), which are not permitted.`
      );
    }

    // Read uncompressed size safely (JSZip _data carries uncompressedSize when available, and verify actual bytes on read)
    const internalData = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
    const declaredSize = typeof internalData?.uncompressedSize === 'number' ? internalData.uncompressedSize : 0;

    if (declaredSize > maxEntryBytes) {
      throw new Error(`Archive entry exceeds size limit (${entry.name}).`);
    }

    // Verify actual uncompressed length on XML/document entries so forged headers cannot bypass limits
    const lower = entry.name.toLowerCase();
    const shouldMeasureActual =
      lower.endsWith('.xml') || lower.endsWith('.rels') || declaredSize === 0;

    let actualSize = declaredSize;
    if (shouldMeasureActual) {
      const content = await entry.async('uint8array');
      actualSize = content.byteLength;
      if (actualSize > maxEntryBytes) {
        throw new Error(`Archive entry exceeds decompressed byte limit (${entry.name}).`);
      }
    }

    runningTotalBytes += actualSize;
    if (runningTotalBytes > maxTotalBytes) {
      throw new Error('Archive exceeds total decompressed size limit.');
    }

    safeNames.push(entry.name);
  }

  return {
    zip,
    entryNames: safeNames,
    totalUncompressedBytes: runningTotalBytes,
    readTextEntry: async (entryName: string, entryLimit = maxEntryBytes): Promise<string | null> => {
      const entry = zip.file(entryName);
      if (!entry) return null;
      const raw = await entry.async('uint8array');
      if (raw.byteLength > entryLimit) {
        throw new Error(`Archive XML entry exceeds allowed size (${entryName}).`);
      }
      return new TextDecoder('utf-8', { fatal: false }).decode(raw);
    },
    readBinaryEntry: async (entryName: string, entryLimit = maxEntryBytes): Promise<Buffer | null> => {
      const entry = zip.file(entryName);
      if (!entry) return null;
      const raw = await entry.async('uint8array');
      if (raw.byteLength > entryLimit) {
        throw new Error(`Archive binary entry exceeds allowed size (${entryName}).`);
      }
      return Buffer.from(raw);
    },
  };
}
