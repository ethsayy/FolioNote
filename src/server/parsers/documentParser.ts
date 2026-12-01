import { XMLParser } from 'fast-xml-parser';
import { inspectZipSafely, normalizeExtension, verifyFileSignature } from './security';

export const MAX_EXTRACTED_CHARS = 400_000;
export const MAX_PDF_PARSE_PAGES = 120;
export const MAX_OCR_PAGES = 15;
export const SCANNED_PAGE_MIN_CHARS = 20;

export interface ParsedSegment {
  label: string;
  text: string;
  pageNumber?: number;
  slideNumber?: number;
}

export interface ParsedDocumentStats {
  chars: number;
  pagesOrSlides: number;
  headings: number;
  tables: number;
  lists: number;
  embeddedImageCount: number;
}

export interface ParsedDocumentResult {
  extension: string;
  detectedKind: string;
  text: string;
  segments: ParsedSegment[];
  needsOcr: boolean;
  needsOcrPages: number[];
  warnings: string[];
  stats: ParsedDocumentStats;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  trimValues: false,
  processEntities: false, // XXE hardening: disable external/entity expansion
  allowBooleanAttributes: true,
});

function truncateSafely(text: string, warnings: string[]): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (normalized.length > MAX_EXTRACTED_CHARS) {
    warnings.push(
      `Extracted text was truncated at ${MAX_EXTRACTED_CHARS.toLocaleString()} characters to keep processing bounded.`
    );
    return normalized.slice(0, MAX_EXTRACTED_CHARS);
  }
  return normalized;
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function collectOrderedNodeText(nodes: unknown): string {
  if (!Array.isArray(nodes)) return '';
  let out = '';
  for (const item of nodes) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record['#text'] === 'string') {
      out += decodeBasicXmlEntities(record['#text']);
      continue;
    }
    for (const [key, val] of Object.entries(record)) {
      if (key === ':@') continue;
      if (key === 'w:tab' || key === 'a:tab') {
        out += '\t';
      } else if (key === 'w:br' || key === 'w:cr' || key === 'a:br') {
        out += '\n';
      } else if (Array.isArray(val)) {
        out += collectOrderedNodeText(val);
      }
    }
  }
  return out;
}

function getElementChildren(item: unknown, tagName: string): unknown[] {
  if (!item || typeof item !== 'object') return [];
  const val = (item as Record<string, unknown>)[tagName];
  return Array.isArray(val) ? val : [];
}

function getElementAttr(item: unknown, attrName: string): string | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const attrs = (item as Record<string, unknown>)[':@'];
  if (!attrs || typeof attrs !== 'object') return undefined;
  const value = (attrs as Record<string, unknown>)[`@_${attrName}`];
  return typeof value === 'string' ? value : undefined;
}

function parseDocxParagraph(pItem: unknown): {
  text: string;
  headingLevel: number | null;
  isListItem: boolean;
} {
  const children = getElementChildren(pItem, 'w:p');
  let headingLevel: number | null = null;
  let isListItem = false;
  let text = '';

  for (const child of children) {
    if (!child || typeof child !== 'object') continue;
    const rec = child as Record<string, unknown>;

    if (Array.isArray(rec['w:pPr'])) {
      for (const prop of rec['w:pPr']) {
        if (!prop || typeof prop !== 'object') continue;
        const propRec = prop as Record<string, unknown>;
        if ('w:pStyle' in propRec) {
          const styleVal = (getElementAttr(prop, 'w:val') ?? '').toLowerCase();
          if (styleVal === 'title' || styleVal === 'heading1' || styleVal === '1') {
            headingLevel = 1;
          } else if (styleVal === 'subtitle' || styleVal === 'heading2' || styleVal === '2') {
            headingLevel = 2;
          } else if (styleVal.startsWith('heading')) {
            const match = styleVal.match(/heading(\d)/);
            headingLevel = match ? Math.min(4, Math.max(1, Number(match[1]))) : 2;
          }
        }
        if ('w:numPr' in propRec) {
          isListItem = true;
        }
      }
    } else if (Array.isArray(rec['w:r'])) {
      text += collectOrderedNodeText(rec['w:r']);
    } else if (Array.isArray(rec['w:hyperlink'])) {
      text += collectOrderedNodeText(rec['w:hyperlink']);
    } else if (Array.isArray(rec['w:sdt'])) {
      text += collectOrderedNodeText(rec['w:sdt']);
    }
  }

  return {
    text: text.replace(/\s+\n/g, '\n').trim(),
    headingLevel,
    isListItem,
  };
}

function collectDocxCellParagraphs(nodes: unknown[]): string[] {
  const cellParagraphs: string[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    if ('w:p' in rec) {
      const p = parseDocxParagraph(node);
      if (p.text) cellParagraphs.push(p.text);
    } else if ('w:sdt' in rec) {
      const sdtChildren = getElementChildren(node, 'w:sdt');
      for (const sChild of sdtChildren) {
        if (sChild && typeof sChild === 'object' && 'w:sdtContent' in (sChild as Record<string, unknown>)) {
          cellParagraphs.push(...collectDocxCellParagraphs(getElementChildren(sChild, 'w:sdtContent')));
        }
      }
    } else if ('w:tbl' in rec) {
      const nestedTable = parseDocxTable(node);
      if (nestedTable) cellParagraphs.push(nestedTable.replace(/\n/g, ' / '));
    }
  }
  return cellParagraphs;
}

function parseDocxTable(tblItem: unknown): string {
  const tblChildren = getElementChildren(tblItem, 'w:tbl');
  const rows: string[] = [];

  for (const child of tblChildren) {
    const trChildren = getElementChildren(child, 'w:tr');
    if (trChildren.length === 0) continue;

    const cells: string[] = [];
    for (const trChild of trChildren) {
      const tcChildren = getElementChildren(trChild, 'w:tc');
      if (tcChildren.length === 0) continue;

      const cellParagraphs = collectDocxCellParagraphs(tcChildren);
      cells.push(cellParagraphs.join(' / ').replace(/\|/g, '\\|'));
    }

    if (cells.some((c) => c.length > 0)) {
      rows.push(`| ${cells.join(' | ')} |`);
    }
  }

  if (rows.length >= 2) {
    const colCount = Math.max(1, rows[0].split('|').length - 2);
    const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
    return [rows[0], separator, ...rows.slice(1)].join('\n');
  }
  return rows.join('\n');
}

async function parseDocx(buffer: Buffer): Promise<ParsedDocumentResult> {
  const warnings: string[] = [];
  const archive = await inspectZipSafely(buffer);
  const hasDocumentXml = archive.entryNames.includes('word/document.xml');
  if (!hasDocumentXml) {
    throw new Error('Invalid DOCX structure: missing word/document.xml.');
  }

  const documentXml = await archive.readTextEntry('word/document.xml');
  if (!documentXml) {
    throw new Error('Could not read word/document.xml.');
  }

  const parsed = xmlParser.parse(documentXml) as unknown[];
  const docNode = parsed.find((n) => n && typeof n === 'object' && 'w:document' in n);
  const docChildren = getElementChildren(docNode, 'w:document');
  const bodyNode = docChildren.find((n) => n && typeof n === 'object' && 'w:body' in n);
  const bodyChildren = getElementChildren(bodyNode, 'w:body');

  const lines: string[] = [];
  let headings = 0;
  let tables = 0;
  let lists = 0;

  const walkBodyNodes = (nodes: unknown[]) => {
    for (const child of nodes) {
      if (!child || typeof child !== 'object') continue;
      const rec = child as Record<string, unknown>;
      if ('w:p' in rec) {
        const p = parseDocxParagraph(child);
        if (!p.text) continue;
        if (p.headingLevel) {
          headings += 1;
          lines.push(`${'#'.repeat(p.headingLevel)} ${p.text}`);
        } else if (p.isListItem) {
          lists += 1;
          lines.push(`- ${p.text}`);
        } else {
          lines.push(p.text);
        }
      } else if ('w:tbl' in rec) {
        const tableMd = parseDocxTable(child);
        if (tableMd) {
          tables += 1;
          lines.push(tableMd);
        }
      } else if ('w:sdt' in rec) {
        for (const sdtChild of getElementChildren(child, 'w:sdt')) {
          if (sdtChild && typeof sdtChild === 'object' && 'w:sdtContent' in (sdtChild as Record<string, unknown>)) {
            walkBodyNodes(getElementChildren(sdtChild, 'w:sdtContent'));
          }
        }
      }
    }
  };

  walkBodyNodes(bodyChildren);

  const text = truncateSafely(lines.join('\n\n'), warnings);
  if (!text) {
    warnings.push('No readable text content was found inside this DOCX file.');
  }

  return {
    extension: '.docx',
    detectedKind: 'zip_openxml',
    text,
    segments: text ? [{ label: 'Document Body', text }] : [],
    needsOcr: false,
    needsOcrPages: [],
    warnings,
    stats: {
      chars: text.length,
      pagesOrSlides: 1,
      headings,
      tables,
      lists,
      embeddedImageCount: archive.entryNames.filter((n) => n.startsWith('word/media/')).length,
    },
  };
}

function extractPptxShapeParagraphs(nodeList: unknown): string[] {
  if (!Array.isArray(nodeList)) return [];
  const paragraphs: string[] = [];

  for (const node of nodeList) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;

    if (Array.isArray(rec['a:p'])) {
      const text = collectOrderedNodeText(rec['a:p']).replace(/\s+/g, ' ').trim();
      if (text) paragraphs.push(text);
    } else {
      for (const [key, val] of Object.entries(rec)) {
        if (key === ':@') continue;
        if (Array.isArray(val)) {
          paragraphs.push(...extractPptxShapeParagraphs(val));
        }
      }
    }
  }

  return paragraphs;
}

async function parsePptx(buffer: Buffer): Promise<ParsedDocumentResult> {
  const warnings: string[] = [];
  const archive = await inspectZipSafely(buffer);

  const slideEntries = archive.entryNames
    .map((name) => {
      const match = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
      return match ? { name, slideNumber: Number(match[1]) } : null;
    })
    .filter((item): item is { name: string; slideNumber: number } => item !== null)
    .sort((a, b) => a.slideNumber - b.slideNumber);

  if (slideEntries.length === 0) {
    throw new Error('Invalid PPTX structure: no slides found under ppt/slides/.');
  }

  const embeddedImageCount = archive.entryNames.filter((name) =>
    /^ppt\/media\/.+\.(png|jpg|jpeg)$/i.test(name)
  ).length;

  const segments: ParsedSegment[] = [];
  let headings = 0;

  for (const slide of slideEntries) {
    const xml = await archive.readTextEntry(slide.name);
    if (!xml) continue;
    const parsed = xmlParser.parse(xml) as unknown[];
    const paragraphs = extractPptxShapeParagraphs(parsed);

    const notesPath = `ppt/notesSlides/notesSlide${slide.slideNumber}.xml`;
    let notesLines: string[] = [];
    if (archive.entryNames.includes(notesPath)) {
      const notesXml = await archive.readTextEntry(notesPath);
      if (notesXml) {
        const notesParsed = xmlParser.parse(notesXml) as unknown[];
        notesLines = extractPptxShapeParagraphs(notesParsed).filter(
          (line) => !/^\d+$/.test(line.trim())
        );
      }
    }

    if (paragraphs.length > 0) {
      headings += 1;
    }

    const slideParts: string[] = [`## Slide ${slide.slideNumber}`];
    if (paragraphs.length > 0) {
      slideParts.push(...paragraphs);
    }
    if (notesLines.length > 0) {
      slideParts.push(`Speaker notes: ${notesLines.join(' ')}`);
    }

    const slideText = slideParts.join('\n').trim();
    segments.push({
      label: `Slide ${slide.slideNumber}`,
      slideNumber: slide.slideNumber,
      text: slideText,
    });
  }

  const combined = truncateSafely(
    segments.map((s) => s.text).join('\n\n'),
    warnings
  );

  if (embeddedImageCount > 0) {
    warnings.push(
      `Detected ${embeddedImageCount} embedded PNG/JPG image${embeddedImageCount === 1 ? '' : 's'} in slides; best-effort browser OCR can scan embedded media.`
    );
  }

  return {
    extension: '.pptx',
    detectedKind: 'zip_openxml',
    text: combined,
    segments,
    needsOcr: embeddedImageCount > 0,
    needsOcrPages: [],
    warnings,
    stats: {
      chars: combined.length,
      pagesOrSlides: slideEntries.length,
      headings,
      tables: 0,
      lists: 0,
      embeddedImageCount,
    },
  };
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocumentResult> {
  const warnings: string[] = [];
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const globalWithPdfWorker = globalThis as typeof globalThis & {
    pdfjsWorker?: typeof pdfjsWorker;
  };
  if (!globalWithPdfWorker.pdfjsWorker?.WorkerMessageHandler) {
    globalWithPdfWorker.pdfjsWorker = pdfjsWorker;
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise> | null = null;
  try {
    pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;
    const pagesToParse = Math.min(totalPages, MAX_PDF_PARSE_PAGES);

    if (totalPages > MAX_PDF_PARSE_PAGES) {
      warnings.push(
        `PDF has ${totalPages} pages; only the first ${MAX_PDF_PARSE_PAGES} pages were inspected.`
      );
    }

    const segments: ParsedSegment[] = [];
    const needsOcrPages: number[] = [];
    let skippedOcrPages = 0;

    for (let pageNum = 1; pageNum <= pagesToParse; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const content = await page.getTextContent();
      const strings = content.items
        .map((item) => ('str' in item && typeof item.str === 'string' ? item.str : ''))
        .filter((s) => s.length > 0);
      const pageText = strings.join(' ').replace(/\s+/g, ' ').trim();

      if (pageText.replace(/\s+/g, '').length < SCANNED_PAGE_MIN_CHARS) {
        if (needsOcrPages.length < MAX_OCR_PAGES) {
          needsOcrPages.push(pageNum);
        } else {
          skippedOcrPages += 1;
        }
      }

      segments.push({
        label: `Page ${pageNum}`,
        pageNumber: pageNum,
        text: pageText ? `## Page ${pageNum}\n${pageText}` : `## Page ${pageNum}\n[Scanned or image-only page — awaiting browser OCR]`,
      });
    }

    if (skippedOcrPages > 0) {
      warnings.push(
        `Browser OCR is capped at ${MAX_OCR_PAGES} scanned pages per PDF; ${skippedOcrPages} additional low-text pages were not queued for OCR.`
      );
    }

    if (needsOcrPages.length > 0) {
      warnings.push(
        `${needsOcrPages.length} PDF page${needsOcrPages.length === 1 ? '' : 's'} had little or no selectable text and require best-effort browser OCR.`
      );
    }

    const text = truncateSafely(
      segments.map((s) => s.text).join('\n\n'),
      warnings
    );

    return {
      extension: '.pdf',
      detectedKind: 'pdf',
      text,
      segments,
      needsOcr: needsOcrPages.length > 0,
      needsOcrPages,
      warnings,
      stats: {
        chars: text.length,
        pagesOrSlides: totalPages,
        headings: segments.length,
        tables: 0,
        lists: 0,
        embeddedImageCount: 0,
      },
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

function parsePlainOrMarkdown(buffer: Buffer, extension: '.txt' | '.md'): ParsedDocumentResult {
  const warnings: string[] = [];
  let decoded = '';
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    decoded = new TextDecoder('windows-1252').decode(buffer);
    warnings.push('Input used non-UTF-8 characters; decoded using safe Latin fallback.');
  }

  // Strip UTF-8 BOM if present
  decoded = decoded.replace(/^\uFEFF/, '');
  const text = truncateSafely(decoded, warnings);

  const lines = text.split('\n');
  const headings =
    extension === '.md' ? lines.filter((l) => /^#{1,6}\s+/.test(l.trim())).length : 0;
  const lists =
    extension === '.md'
      ? lines.filter((l) => /^(\s*[-*+]|\s*\d+\.)\s+/.test(l)).length
      : 0;
  const tables =
    extension === '.md'
      ? lines.filter((l) => /^\s*\|.+\|\s*$/.test(l)).length
      : 0;

  return {
    extension,
    detectedKind: 'utf8_text',
    text,
    segments: text ? [{ label: extension === '.md' ? 'Markdown Document' : 'Plain Text', text }] : [],
    needsOcr: false,
    needsOcrPages: [],
    warnings,
    stats: {
      chars: text.length,
      pagesOrSlides: 1,
      headings,
      tables,
      lists,
      embeddedImageCount: 0,
    },
  };
}

export async function parseDocumentBuffer(input: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
}): Promise<ParsedDocumentResult> {
  const ext = normalizeExtension(input.fileName);
  const sig = verifyFileSignature(input.buffer, ext, input.mimeType ?? '');
  if (!sig.valid) {
    throw new Error(sig.error ?? 'File signature verification failed.');
  }

  if (ext === '.docx') {
    return parseDocx(input.buffer);
  }
  if (ext === '.pptx') {
    return parsePptx(input.buffer);
  }
  if (ext === '.pdf') {
    return parsePdf(input.buffer);
  }
  if (ext === '.txt' || ext === '.md') {
    return parsePlainOrMarkdown(input.buffer, ext);
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    return {
      extension: ext,
      detectedKind: sig.detectedKind,
      text: '',
      segments: [],
      needsOcr: true,
      needsOcrPages: [1],
      warnings: ['Image validated. Run best-effort browser OCR to extract text before generation.'],
      stats: {
        chars: 0,
        pagesOrSlides: 1,
        headings: 0,
        tables: 0,
        lists: 0,
        embeddedImageCount: 1,
      },
    };
  }

  throw new Error(`Unsupported file extension: ${ext || 'unknown'}.`);
}
