import zlib from 'node:zlib';

export interface InspectedEmbeddedImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  ext: 'png' | 'jpg' | 'gif' | 'webp';
  width: number;
  height: number;
}

const MIN_EMBEDDED_IMAGE_DIMENSION = 16;
const MAX_EMBEDDED_IMAGE_DIMENSION = 12_000;

const ASSET_FILE_NAME_REGEX = /^img_[a-zA-Z0-9_-]{1,56}\.(png|jpg|jpeg|gif|webp)$/i;

export function validateAssetFileName(rawName: unknown): string | null {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }
  if (!ASSET_FILE_NAME_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function mimeTypeFromAssetName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

function isReasonableDimensions(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= MIN_EMBEDDED_IMAGE_DIMENSION &&
    height >= MIN_EMBEDDED_IMAGE_DIMENSION &&
    width <= MAX_EMBEDDED_IMAGE_DIMENSION &&
    height <= MAX_EMBEDDED_IMAGE_DIMENSION
  );
}

function readPngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSig.length; i += 1) {
    if (bytes[i] !== pngSig[i]) return null;
  }
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return { width, height };
}

function readGifDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  const header = bytes.toString('ascii', 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return null;
  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  return { width, height };
}

function readJpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;

  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;

    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }
    if (offset + 1 >= bytes.length) break;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && segmentLength >= 7 && offset + 7 <= bytes.length) {
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      return { width, height };
    }

    offset += segmentLength;
  }

  return null;
}

function readWebpDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      return { width, height };
    }
  } else if (chunk === 'VP8L' && bytes.length >= 25) {
    if (bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height };
    }
  } else if (chunk === 'VP8X' && bytes.length >= 30) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height };
  }
  return null;
}

export function inspectEmbeddedImageBytes(bytes: Buffer): InspectedEmbeddedImage | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10) return null;

  const png = readPngDimensions(bytes);
  if (png && isReasonableDimensions(png.width, png.height)) {
    return { mimeType: 'image/png', ext: 'png', width: png.width, height: png.height };
  }

  const jpeg = readJpegDimensions(bytes);
  if (jpeg && isReasonableDimensions(jpeg.width, jpeg.height)) {
    return { mimeType: 'image/jpeg', ext: 'jpg', width: jpeg.width, height: jpeg.height };
  }

  const gif = readGifDimensions(bytes);
  if (gif && isReasonableDimensions(gif.width, gif.height)) {
    return { mimeType: 'image/gif', ext: 'gif', width: gif.width, height: gif.height };
  }

  const webp = readWebpDimensions(bytes);
  if (webp && isReasonableDimensions(webp.width, webp.height)) {
    return { mimeType: 'image/webp', ext: 'webp', width: webp.width, height: webp.height };
  }

  return null;
}

// Precompute CRC32 table for PNG chunk checksums
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBytes = Buffer.allocUnsafe(4);
  lenBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.allocUnsafe(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBytes, typeBytes, data, crcBytes]);
}

export function encodeRawPixelsToPng(params: {
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  data: Uint8Array;
}): Buffer | null {
  const { width, height, channels, data } = params;
  if (!isReasonableDimensions(width, height)) return null;

  const expectedLen = width * height * channels;
  if (data.length < expectedLen) return null;

  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = width * channels;
  const rawScanlines = Buffer.allocUnsafe(height * (rowStride + 1));
  for (let y = 0; y < height; y += 1) {
    const destOffset = y * (rowStride + 1);
    const srcOffset = y * rowStride;
    rawScanlines[destOffset] = 0; // None filter
    rawScanlines.set(data.subarray(srcOffset, srcOffset + rowStride), destOffset + 1);
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
