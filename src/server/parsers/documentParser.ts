import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { encodeRawPixelsToPng, inspectEmbeddedImageBytes } from './embeddedImages';
import { inspectZipSafely, normalizeExtension, verifyFileSignature, type SafeZipArchive } from './security';

export const MAX_EXTRACTED_CHARS = 400_000;
export const MAX_PDF_PARSE_PAGES = 120;
export const MAX_OCR_PAGES = 15;
export const SCANNED_PAGE_MIN_CHARS = 20;
export const MAX_EXTRACTED_IMAGES_PER_FILE = 80;
export const MAX_EXTRACTED_IMAGE_BYTES = 5 * 1024 * 1024;

export interface ParsedSegment {
  label: string;
  text: string;
  pageNumber?: number;
  slideNumber?: number;
}

export interface ExtractedDocumentImage {
  id: string;
  fileName: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  ext: 'png' | 'jpg' | 'gif' | 'webp';
  width: number;
  height: number;
  contextHint?: string;
  bytes: Buffer;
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
  extractedImages: ExtractedDocumentImage[];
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

function createImageCollector() {
  const images: ExtractedDocumentImage[] = [];
  const byKey = new Map<string, ExtractedDocumentImage>();

  return {
    register(key: string, bytes: Buffer, contextHint?: string): ExtractedDocumentImage | null {
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.contextHint && contextHint) {
          existing.contextHint = contextHint.slice(0, 200);
        }
        return existing;
      }
      if (images.length >= MAX_EXTRACTED_IMAGES_PER_FILE) {
        return null;
      }
      if (!bytes || bytes.length === 0 || bytes.length > MAX_EXTRACTED_IMAGE_BYTES) {
        return null;
      }
      const inspected = inspectEmbeddedImageBytes(bytes);
      if (!inspected) {
        return null;
      }

      const index = images.length + 1;
      const id = `img_${index}`;
      const fileName = `${id}.${inspected.ext}`;
      const cleanHint = contextHint
        ?.replace(/[\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);

      const entry: ExtractedDocumentImage = {
        id,
        fileName,
        mimeType: inspected.mimeType,
        ext: inspected.ext,
        width: inspected.width,
        height: inspected.height,
        ...(cleanHint ? { contextHint: cleanHint } : {}),
        bytes,
      };
      images.push(entry);
      byKey.set(key, entry);
      return entry;
    },
    list(): ExtractedDocumentImage[] {
      return images;
    },
  };
}

function formatEmbeddedImageMarker(img: ExtractedDocumentImage): string {
  return img.contextHint
    ? `[Embedded Image: ${img.fileName} (${img.contextHint})]`
    : `[Embedded Image: ${img.fileName}]`;
}

function resolveOpenXmlRelationshipTarget(baseDir: string, target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    return path.posix.normalize(trimmed.slice(1));
  }
  const joined = path.posix.normalize(path.posix.join(baseDir, trimmed));
  if (joined.startsWith('..')) return null;
  return joined;
}

async function readOpenXmlRelsMap(
  archive: SafeZipArchive,
  relsPath: string,
  sourceDir: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!archive.entryNames.includes(relsPath)) return map;
  const xml = await archive.readTextEntry(relsPath);
  if (!xml) return map;

  try {
    const parsed = xmlParser.parse(xml) as unknown[];
    const walkRels = (nodes: unknown) => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const rec = node as Record<string, unknown>;
        if ('Relationship' in rec) {
          const rId = getElementAttr(node, 'Id');
          const target = getElementAttr(node, 'Target');
          const targetMode = (getElementAttr(node, 'TargetMode') ?? '').toLowerCase();
          if (rId && target && targetMode !== 'external') {
            const resolved = resolveOpenXmlRelationshipTarget(sourceDir, target);
            if (resolved) {
              map.set(rId, resolved);
            }
          }
        }
        for (const [k, v] of Object.entries(rec)) {
          if (k !== ':@' && Array.isArray(v)) {
            walkRels(v);
          }
        }
      }
    };
    walkRels(parsed);
  } catch {
    // Best-effort relationship parsing
  }
  return map;
}

interface ImageRefHit {
  rId: string;
  hint?: string;
}

function collectDrawingImageRefs(nodes: unknown, inheritedHint?: string): ImageRefHit[] {
  if (!Array.isArray(nodes)) return [];
  const hits: ImageRefHit[] = [];

  // Pre-scan same-level descriptor nodes (wp:docPr / p:cNvPr)
  let localHint = inheritedHint;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    if ('wp:docPr' in rec || 'p:cNvPr' in rec) {
      const descr = getElementAttr(node, 'descr')?.trim();
      const title = getElementAttr(node, 'title')?.trim();
      const name = getElementAttr(node, 'name')?.trim();
      const picked = descr || title || (name && !/^Picture\s+\d+$/i.test(name) ? name : '');
      if (picked) {
        localHint = picked;
      }
    }
    if ('p:nvPicPr' in rec) {
      for (const child of getElementChildren(node, 'p:nvPicPr')) {
        if (child && typeof child === 'object' && 'p:cNvPr' in (child as Record<string, unknown>)) {
          const descr = getElementAttr(child, 'descr')?.trim();
          const title = getElementAttr(child, 'title')?.trim();
          const name = getElementAttr(child, 'name')?.trim();
          const picked = descr || title || (name && !/^Picture\s+\d+$/i.test(name) ? name : '');
          if (picked) {
            localHint = picked;
          }
        }
      }
    }
  }

  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    if ('a:blip' in rec) {
      const embedId = getElementAttr(node, 'r:embed') || getElementAttr(node, 'r:link');
      if (embedId) {
        hits.push({ rId: embedId, hint: localHint });
      }
    } else if ('v:imagedata' in rec) {
      const relId = getElementAttr(node, 'r:id') || getElementAttr(node, 'o:relid');
      if (relId) {
        const title = getElementAttr(node, 'o:title')?.trim();
        hits.push({ rId: relId, hint: title || localHint });
      }
    }

    for (const [key, val] of Object.entries(rec)) {
      if (key === ':@') continue;
      if (Array.isArray(val)) {
        hits.push(...collectDrawingImageRefs(val, localHint));
      }
    }
  }

  return hits;
}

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

async function resolveDocxImageMarkers(
  refs: ImageRefHit[],
  archive: SafeZipArchive,
  relsMap: Map<string, string>,
  collector: ReturnType<typeof createImageCollector>,
  fallbackContext?: string
): Promise<string[]> {
  const markers: string[] = [];
  for (const ref of refs) {
    const entryPath = relsMap.get(ref.rId);
    if (!entryPath || !archive.entryNames.includes(entryPath)) continue;
    try {
      const bytes = await archive.readBinaryEntry(entryPath, MAX_EXTRACTED_IMAGE_BYTES);
      if (!bytes) continue;
      const hint = ref.hint || fallbackContext;
      const registered = collector.register(entryPath, bytes, hint);
      if (registered) {
        markers.push(formatEmbeddedImageMarker(registered));
      }
    } catch {
      // Ignore oversized/unreadable individual media items
    }
  }
  return markers;
}

async function parseDocxParagraph(
  pItem: unknown,
  archive: SafeZipArchive,
  relsMap: Map<string, string>,
  collector: ReturnType<typeof createImageCollector>
): Promise<{
  text: string;
  headingLevel: number | null;
  isListItem: boolean;
  imageMarkers: string[];
}> {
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

  const cleanText = text.replace(/\s+\n/g, '\n').trim();
  const refs = collectDrawingImageRefs(children);
  const imageMarkers =
    refs.length > 0
      ? await resolveDocxImageMarkers(refs, archive, relsMap, collector, cleanText.slice(0, 120))
      : [];

  return {
    text: cleanText,
    headingLevel,
    isListItem,
    imageMarkers,
  };
}

async function collectDocxCellParagraphs(
  nodes: unknown[],
  archive: SafeZipArchive,
  relsMap: Map<string, string>,
  collector: ReturnType<typeof createImageCollector>
): Promise<string[]> {
  const cellParagraphs: string[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    if ('w:p' in rec) {
      const p = await parseDocxParagraph(node, archive, relsMap, collector);
      const combined = [p.text, ...p.imageMarkers].filter(Boolean).join(' ');
      if (combined) cellParagraphs.push(combined);
    } else if ('w:sdt' in rec) {
      const sdtChildren = getElementChildren(node, 'w:sdt');
      for (const sChild of sdtChildren) {
        if (sChild && typeof sChild === 'object' && 'w:sdtContent' in (sChild as Record<string, unknown>)) {
          cellParagraphs.push(
            ...(await collectDocxCellParagraphs(
              getElementChildren(sChild, 'w:sdtContent'),
              archive,
              relsMap,
              collector
            ))
          );
        }
      }
    } else if ('w:tbl' in rec) {
      const nestedTable = await parseDocxTable(node, archive, relsMap, collector);
      if (nestedTable) cellParagraphs.push(nestedTable.replace(/\n/g, ' / '));
    }
  }
  return cellParagraphs;
}

async function parseDocxTable(
  tblItem: unknown,
  archive: SafeZipArchive,
  relsMap: Map<string, string>,
  collector: ReturnType<typeof createImageCollector>
): Promise<string> {
  const tblChildren = getElementChildren(tblItem, 'w:tbl');
  const rows: string[] = [];

  for (const child of tblChildren) {
    const trChildren = getElementChildren(child, 'w:tr');
    if (trChildren.length === 0) continue;

    const cells: string[] = [];
    for (const trChild of trChildren) {
      const tcChildren = getElementChildren(trChild, 'w:tc');
      if (tcChildren.length === 0) continue;

      const cellParagraphs = await collectDocxCellParagraphs(tcChildren, archive, relsMap, collector);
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

  const relsMap = await readOpenXmlRelsMap(archive, 'word/_rels/document.xml.rels', 'word');
  const collector = createImageCollector();

  const parsed = xmlParser.parse(documentXml) as unknown[];
  const docNode = parsed.find((n) => n && typeof n === 'object' && 'w:document' in n);
  const docChildren = getElementChildren(docNode, 'w:document');
  const bodyNode = docChildren.find((n) => n && typeof n === 'object' && 'w:body' in n);
  const bodyChildren = getElementChildren(bodyNode, 'w:body');

  const lines: string[] = [];
  let headings = 0;
  let tables = 0;
  let lists = 0;

  const walkBodyNodes = async (nodes: unknown[]) => {
    for (const child of nodes) {
      if (!child || typeof child !== 'object') continue;
      const rec = child as Record<string, unknown>;
      if ('w:p' in rec) {
        const p = await parseDocxParagraph(child, archive, relsMap, collector);
        if (!p.text && p.imageMarkers.length === 0) continue;
        if (p.headingLevel && p.text) {
          headings += 1;
          lines.push(`${'#'.repeat(p.headingLevel)} ${p.text}`);
        } else if (p.isListItem && p.text) {
          lists += 1;
          lines.push(`- ${p.text}`);
        } else if (p.text) {
          lines.push(p.text);
        }
        if (p.imageMarkers.length > 0) {
          lines.push(p.imageMarkers.join('\n'));
        }
      } else if ('w:tbl' in rec) {
        const tableMd = await parseDocxTable(child, archive, relsMap, collector);
        if (tableMd) {
          tables += 1;
          lines.push(tableMd);
        }
      } else if ('w:sdt' in rec) {
        for (const sdtChild of getElementChildren(child, 'w:sdt')) {
          if (sdtChild && typeof sdtChild === 'object' && 'w:sdtContent' in (sdtChild as Record<string, unknown>)) {
            await walkBodyNodes(getElementChildren(sdtChild, 'w:sdtContent'));
          }
        }
      }
    }
  };

  await walkBodyNodes(bodyChildren);

  // Pick up any unreferenced media files inside word/media/ (e.g., headers/footers/shapes)
  const wordMediaEntries = archive.entryNames.filter((n) => n.startsWith('word/media/'));
  const trailingMarkers: string[] = [];
  for (const mediaPath of wordMediaEntries) {
    if (collector.list().length >= MAX_EXTRACTED_IMAGES_PER_FILE) break;
    try {
      const bytes = await archive.readBinaryEntry(mediaPath, MAX_EXTRACTED_IMAGE_BYTES);
      if (!bytes) continue;
      const before = collector.list().length;
      const img = collector.register(mediaPath, bytes, path.posix.basename(mediaPath));
      if (img && collector.list().length > before) {
        trailingMarkers.push(formatEmbeddedImageMarker(img));
      }
    } catch {
      // Ignore individual unreadable media entries
    }
  }
  if (trailingMarkers.length > 0) {
    lines.push(trailingMarkers.join('\n'));
  }

  const text = truncateSafely(lines.join('\n\n'), warnings);
  if (!text) {
    warnings.push('No readable text content was found inside this DOCX file.');
  }

  const extractedImages = collector.list();

  return {
    extension: '.docx',
    detectedKind: 'zip_openxml',
    text,
    segments: text ? [{ label: 'Document Body', text }] : [],
    extractedImages,
    needsOcr: false,
    needsOcrPages: [],
    warnings,
    stats: {
      chars: text.length,
      pagesOrSlides: 1,
      headings,
      tables,
      lists,
      embeddedImageCount: Math.max(wordMediaEntries.length, extractedImages.length),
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

  const rawMediaCount = archive.entryNames.filter((name) =>
    /^ppt\/media\/.+\.(png|jpg|jpeg|gif|webp)$/i.test(name)
  ).length;

  const collector = createImageCollector();
  const segments: ParsedSegment[] = [];
  let headings = 0;

  for (const slide of slideEntries) {
    const xml = await archive.readTextEntry(slide.name);
    if (!xml) continue;
    const parsed = xmlParser.parse(xml) as unknown[];
    const paragraphs = extractPptxShapeParagraphs(parsed);

    const slideRelsPath = `ppt/slides/_rels/slide${slide.slideNumber}.xml.rels`;
    const slideRelsMap = await readOpenXmlRelsMap(archive, slideRelsPath, 'ppt/slides');
    const slideImageRefs = collectDrawingImageRefs(parsed);
    const slideMarkers: string[] = [];
    const slideContext = paragraphs[0]?.slice(0, 100) || `Slide ${slide.slideNumber}`;

    for (const ref of slideImageRefs) {
      const targetPath = slideRelsMap.get(ref.rId);
      if (!targetPath || !archive.entryNames.includes(targetPath)) continue;
      try {
        const bytes = await archive.readBinaryEntry(targetPath, MAX_EXTRACTED_IMAGE_BYTES);
        if (!bytes) continue;
        const img = collector.register(targetPath, bytes, ref.hint || slideContext);
        if (img) {
          slideMarkers.push(formatEmbeddedImageMarker(img));
        }
      } catch {
        // Ignore oversized/corrupted slide media
      }
    }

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
    if (slideMarkers.length > 0) {
      slideParts.push(...slideMarkers);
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

  const extractedImages = collector.list();
  const embeddedImageCount = Math.max(rawMediaCount, extractedImages.length);

  const combined = truncateSafely(
    segments.map((s) => s.text).join('\n\n'),
    warnings
  );

  if (embeddedImageCount > 0) {
    warnings.push(
      `Detected ${embeddedImageCount} embedded image${embeddedImageCount === 1 ? '' : 's'} in slides${extractedImages.length > 0 ? ` (${extractedImages.length} extracted for note embedding)` : '; best-effort browser OCR can scan embedded media'}.`
    );
  }

  return {
    extension: '.pptx',
    detectedKind: 'zip_openxml',
    text: combined,
    segments,
    extractedImages,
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

interface PdfDecodedImageObject {
  width?: number;
  height?: number;
  data?: Uint8Array | Uint8ClampedArray;
  kind?: number;
}

function resolvePdfPageObj(page: { objs: { get: (id: string, cb?: (obj: unknown) => void) => unknown } }, objId: string): Promise<PdfDecodedImageObject | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 250);

    try {
      const immediate = page.objs.get(objId, (obj) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve((obj as PdfDecodedImageObject) ?? null);
        }
      });
      if (immediate && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(immediate as PdfDecodedImageObject);
      }
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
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
    const collector = createImageCollector();
    let skippedOcrPages = 0;

    const ops = pdfjs.OPS as Record<string, number | undefined> | undefined;
    const paintImageOp = ops?.paintImageXObject ?? 85;
    const paintJpegOp = ops?.paintJpegXObject ?? 82;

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

      const pageImageMarkers: string[] = [];
      try {
        const opList = await page.getOperatorList();
        const seenPageObjIds = new Set<string>();
        for (let i = 0; i < opList.fnArray.length; i += 1) {
          if (collector.list().length >= MAX_EXTRACTED_IMAGES_PER_FILE) break;
          const fn = opList.fnArray[i];
          if (fn !== paintImageOp && fn !== paintJpegOp) continue;
          const args = opList.argsArray[i];
          const objId = Array.isArray(args) && typeof args[0] === 'string' ? args[0] : null;
          if (!objId || seenPageObjIds.has(objId)) continue;
          seenPageObjIds.add(objId);

          const decoded = await resolvePdfPageObj(page, objId);
          if (!decoded || !decoded.width || !decoded.height || !decoded.data) continue;
          const pixelCount = decoded.width * decoded.height;
          if (pixelCount <= 0) continue;

          const ratio = Math.round(decoded.data.length / pixelCount);
          const channels: 1 | 3 | 4 | null =
            ratio === 4 ? 4 : ratio === 3 ? 3 : ratio === 1 ? 1 : null;
          if (!channels) continue;

          const pngBytes = encodeRawPixelsToPng({
            width: decoded.width,
            height: decoded.height,
            channels,
            data: new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
          });
          if (!pngBytes) continue;

          const registered = collector.register(
            `pdf:${pageNum}:${objId}`,
            pngBytes,
            `Page ${pageNum}`
          );
          if (registered) {
            pageImageMarkers.push(formatEmbeddedImageMarker(registered));
          }
        }
      } catch {
        // Best-effort PDF embedded image extraction; continue with extracted text
      }

      const markerSuffix = pageImageMarkers.length > 0 ? `\n${pageImageMarkers.join('\n')}` : '';
      segments.push({
        label: `Page ${pageNum}`,
        pageNumber: pageNum,
        text: pageText
          ? `## Page ${pageNum}\n${pageText}${markerSuffix}`
          : `## Page ${pageNum}\n[Scanned or image-only page — awaiting browser OCR]${markerSuffix}`,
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

    const extractedImages = collector.list();

    return {
      extension: '.pdf',
      detectedKind: 'pdf',
      text,
      segments,
      extractedImages,
      needsOcr: needsOcrPages.length > 0,
      needsOcrPages,
      warnings,
      stats: {
        chars: text.length,
        pagesOrSlides: totalPages,
        headings: segments.length,
        tables: 0,
        lists: 0,
        embeddedImageCount: extractedImages.length,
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
    extractedImages: [],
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
      extractedImages: [],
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
