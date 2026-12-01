import type { TiptapDoc, TiptapMark, TiptapNode } from './schemas';

const ALLOWED_NOTE_IMAGE_HOSTS = new Set([
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
]);

const ALLOWED_IMAGE_EXTENSIONS = /\.(png|jpg|jpeg|gif|webp)$/i;
const PRIVATE_NOTE_ASSET_URL_REGEX =
  /^\/api\/(?:uploads|notes)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/assets\/img_[a-zA-Z0-9_-]{1,56}\.(?:png|jpg|jpeg|gif|webp)$/i;

export function isAllowedNoteImageUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2_048) return false;

  if (PRIVATE_NOTE_ASSET_URL_REGEX.test(trimmed)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  if (!ALLOWED_NOTE_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return false;
  if (!ALLOWED_IMAGE_EXTENSIONS.test(parsed.pathname)) return false;
  return true;
}

const ALLOWED_NODE_TYPES = new Set([
  'doc',
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'blockquote',
  'codeBlock',
  'hardBreak',
  'horizontalRule',
  'image',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'text',
]);

const ALLOWED_MARK_TYPES = new Set<TiptapMark['type']>(['bold', 'italic', 'underline', 'code']);
const ALLOWED_ALIGNMENTS = new Set(['left', 'center', 'right', 'justify']);

const MAX_TREE_DEPTH = 14;
const MAX_NODE_COUNT = 8_000;

interface SanitizeState {
  nodeCount: number;
}

function sanitizeMarks(rawMarks: unknown): TiptapMark[] | undefined {
  if (!Array.isArray(rawMarks) || rawMarks.length === 0) return undefined;
  const seen = new Set<TiptapMark['type']>();
  const clean: TiptapMark[] = [];

  for (const item of rawMarks) {
    if (!item || typeof item !== 'object') continue;
    const type = (item as { type?: unknown }).type;
    if (typeof type === 'string' && ALLOWED_MARK_TYPES.has(type as TiptapMark['type'])) {
      const typed = type as TiptapMark['type'];
      if (!seen.has(typed)) {
        seen.add(typed);
        clean.push({ type: typed });
      }
    }
  }

  return clean.length > 0 ? clean : undefined;
}

function sanitizeAttrs(
  nodeType: string,
  rawAttrs: unknown
): Record<string, string | number | boolean | null> | undefined {
  if (!rawAttrs || typeof rawAttrs !== 'object') return undefined;
  const attrs = rawAttrs as Record<string, unknown>;
  const clean: Record<string, string | number | boolean | null> = {};

  if (nodeType === 'heading') {
    const rawLevel = Number(attrs.level);
    clean.level = rawLevel === 1 || rawLevel === 3 ? rawLevel : 2;
    if (typeof attrs.textAlign === 'string' && ALLOWED_ALIGNMENTS.has(attrs.textAlign)) {
      clean.textAlign = attrs.textAlign;
    }
  } else if (nodeType === 'paragraph') {
    if (typeof attrs.textAlign === 'string' && ALLOWED_ALIGNMENTS.has(attrs.textAlign)) {
      clean.textAlign = attrs.textAlign;
    }
  } else if (nodeType === 'orderedList') {
    const start = Number(attrs.start);
    if (Number.isInteger(start) && start >= 1 && start <= 9999) {
      clean.start = start;
    }
  } else if (nodeType === 'codeBlock') {
    if (typeof attrs.language === 'string') {
      const lang = attrs.language.trim().toLowerCase().replace(/[^a-z0-9_+-]/g, '').slice(0, 32);
      if (lang) {
        clean.language = lang;
      }
    }
  } else if (nodeType === 'image') {
    if (isAllowedNoteImageUrl(attrs.src)) {
      clean.src = String(attrs.src).trim();
    }
    const rawAlt = typeof attrs.alt === 'string' ? attrs.alt.trim().slice(0, 300) : '';
    clean.alt = rawAlt || 'Topic reference image';
    if (typeof attrs.caption === 'string' && attrs.caption.trim()) {
      clean.caption = attrs.caption.trim().slice(0, 300);
    }
  } else if (nodeType === 'tableCell' || nodeType === 'tableHeader') {
    const colspan = Number(attrs.colspan);
    if (Number.isInteger(colspan) && colspan >= 1 && colspan <= 20) {
      clean.colspan = colspan;
    }
    const rowspan = Number(attrs.rowspan);
    if (Number.isInteger(rowspan) && rowspan >= 1 && rowspan <= 20) {
      clean.rowspan = rowspan;
    }
  }

  return Object.keys(clean).length > 0 ? clean : undefined;
}

function sanitizeNode(
  raw: unknown,
  depth: number,
  state: SanitizeState
): TiptapNode | null {
  if (!raw || typeof raw !== 'object' || depth > MAX_TREE_DEPTH) {
    return null;
  }

  state.nodeCount += 1;
  if (state.nodeCount > MAX_NODE_COUNT) {
    throw new Error('Note content exceeds the maximum supported block count.');
  }

  const candidate = raw as Record<string, unknown>;
  const rawType = typeof candidate.type === 'string' ? candidate.type : '';
  if (!ALLOWED_NODE_TYPES.has(rawType) || rawType === 'doc') {
    return null;
  }

  if (rawType === 'text') {
    const text = typeof candidate.text === 'string' ? candidate.text : '';
    if (!text) return null;
    const marks = sanitizeMarks(candidate.marks);
    return marks ? { type: 'text', text, marks } : { type: 'text', text };
  }

  const node: TiptapNode = { type: rawType };
  const attrs = sanitizeAttrs(rawType, candidate.attrs);
  if (rawType === 'image') {
    if (!attrs || typeof attrs.src !== 'string') {
      return null;
    }
    node.attrs = attrs;
    return node;
  }
  if (attrs) {
    node.attrs = attrs;
  }

  if (Array.isArray(candidate.content)) {
    const cleanChildren: TiptapNode[] = [];
    for (const child of candidate.content) {
      const cleanChild = sanitizeNode(child, depth + 1, state);
      if (cleanChild) {
        cleanChildren.push(cleanChild);
      }
    }
    if (cleanChildren.length > 0) {
      node.content = cleanChildren;
    }
  }

  return node;
}

export function sanitizeTiptapDoc(raw: unknown): TiptapDoc {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid editor document payload.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type !== 'doc' || !Array.isArray(obj.content)) {
    throw new Error('Editor document must have type "doc" and a content array.');
  }

  const state: SanitizeState = { nodeCount: 0 };
  const cleanContent: TiptapNode[] = [];
  for (const child of obj.content) {
    const sanitized = sanitizeNode(child, 1, state);
    if (sanitized) {
      cleanContent.push(sanitized);
    }
  }

  if (cleanContent.length === 0) {
    cleanContent.push({ type: 'paragraph' });
  }

  return {
    type: 'doc',
    content: cleanContent,
  };
}
