import type { EmbeddedDocumentImageMeta } from '../../shared/schemas';

export interface SourceSegmentForChunking {
  label: string;
  text: string;
  pageNumber?: number;
  slideNumber?: number;
}

export interface SourceInputForChunking {
  fileName: string;
  text: string;
  segments?: SourceSegmentForChunking[];
  embeddedImages?: EmbeddedDocumentImageMeta[];
}

export interface SourceChunk {
  chunkIndex: number;
  totalChunks: number;
  content: string;
  charCount: number;
  sourceFiles: string[];
}

export const DEFAULT_MAX_CHUNK_CHARS = 12_000;
export const DEFAULT_MAX_TOTAL_SOURCE_CHARS = 240_000;

function sanitizeTagBoundaries(raw: string): string {
  return raw.replace(/<\/?source_material[^>]*>/gi, '[source_tag]').trim();
}

function splitLargeTextBlock(header: string, body: string, maxChars: number): string[] {
  const cleanBody = sanitizeTagBoundaries(body);
  if (!cleanBody) return [];

  const available = Math.max(1_000, maxChars - header.length - 4);
  if (cleanBody.length <= available) {
    return [`${header}\n${cleanBody}`];
  }

  const parts: string[] = [];
  const paragraphs = cleanBody.split(/\n{2,}/);
  let buffer = '';

  for (const para of paragraphs) {
    if (para.length > available) {
      if (buffer.trim()) {
        parts.push(`${header}\n${buffer.trim()}`);
        buffer = '';
      }
      for (let offset = 0; offset < para.length; offset += available) {
        const slice = para.slice(offset, offset + available).trim();
        if (slice) {
          parts.push(`${header}\n${slice}`);
        }
      }
      continue;
    }

    const candidate = buffer ? `${buffer}\n\n${para}` : para;
    if (candidate.length > available) {
      parts.push(`${header}\n${buffer.trim()}`);
      buffer = para;
    } else {
      buffer = candidate;
    }
  }

  if (buffer.trim()) {
    parts.push(`${header}\n${buffer.trim()}`);
  }

  return parts;
}

export function buildSourceChunks(
  sources: readonly SourceInputForChunking[],
  options: {
    maxCharsPerChunk?: number;
    maxTotalChars?: number;
  } = {}
): SourceChunk[] {
  const maxCharsPerChunk = options.maxCharsPerChunk ?? DEFAULT_MAX_CHUNK_CHARS;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_TOTAL_SOURCE_CHARS;

  const atomicUnits: Array<{ fileName: string; text: string }> = [];
  let totalChars = 0;

  for (const src of sources) {
    const safeFileName = src.fileName.replace(/[\r\n<>]/g, ' ').trim() || 'uploaded-source';
    const segments =
      src.segments && src.segments.length > 0
        ? src.segments
        : [{ label: 'Document Content', text: src.text }];

    let addedFromSegments = false;
    for (const seg of segments) {
      const segText = seg.text.trim();
      if (!segText) continue;
      addedFromSegments = true;
      const locationTag =
        seg.slideNumber !== undefined
          ? `Slide ${seg.slideNumber}`
          : seg.pageNumber !== undefined
            ? `Page ${seg.pageNumber}`
            : seg.label;
      const header = `[Source: ${safeFileName} | ${locationTag}]`;
      for (const piece of splitLargeTextBlock(header, segText, maxCharsPerChunk)) {
        totalChars += piece.length;
        if (totalChars > maxTotalChars) {
          throw new Error(
            `Combined source text exceeds the ${maxTotalChars.toLocaleString()}-character generation cap. Split large materials into smaller batches.`
          );
        }
        atomicUnits.push({ fileName: safeFileName, text: piece });
      }
    }

    if (!addedFromSegments && src.text.trim()) {
      const header = `[Source: ${safeFileName} | Document Content]`;
      for (const piece of splitLargeTextBlock(header, src.text, maxCharsPerChunk)) {
        totalChars += piece.length;
        if (totalChars > maxTotalChars) {
          throw new Error(
            `Combined source text exceeds the ${maxTotalChars.toLocaleString()}-character generation cap. Split large materials into smaller batches.`
          );
        }
        atomicUnits.push({ fileName: safeFileName, text: piece });
      }
    }
  }

  if (atomicUnits.length === 0) {
    throw new Error('No readable text was provided for note generation.');
  }

  const rawChunks: Array<{ content: string; files: Set<string> }> = [];
  let currentParts: string[] = [];
  let currentFiles = new Set<string>();
  let currentLen = 0;

  for (const unit of atomicUnits) {
    const addition = (currentParts.length > 0 ? 2 : 0) + unit.text.length;
    if (currentParts.length > 0 && currentLen + addition > maxCharsPerChunk) {
      rawChunks.push({
        content: currentParts.join('\n\n'),
        files: currentFiles,
      });
      currentParts = [unit.text];
      currentFiles = new Set([unit.fileName]);
      currentLen = unit.text.length;
    } else {
      currentParts.push(unit.text);
      currentFiles.add(unit.fileName);
      currentLen += addition;
    }
  }

  if (currentParts.length > 0) {
    rawChunks.push({
      content: currentParts.join('\n\n'),
      files: currentFiles,
    });
  }

  const totalChunks = rawChunks.length;
  return rawChunks.map((chunk, idx) => ({
    chunkIndex: idx + 1,
    totalChunks,
    content: chunk.content,
    charCount: chunk.content.length,
    sourceFiles: Array.from(chunk.files),
  }));
}
