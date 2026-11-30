import sanitizeHtml from 'sanitize-html';
import { sanitizeExternalHttpUrl } from './canvasUrlValidator.ts';

const MAX_RAW_HTML_LENGTH = 400_000;

const NON_TEXT_TAGS = [
  'style',
  'script',
  'textarea',
  'option',
  'noscript',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
];

const ALLOWED_LMS_TAGS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'a',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'div',
  'span',
];

function isSafeMailtoHref(href: string): boolean {
  const trimmed = href.trim();
  if (!/^mailto:/i.test(trimmed) || trimmed.length > 320) return false;
  if (/[\u0000-\u001f\u007f\s<>"]/.test(trimmed)) return false;
  const address = trimmed.slice('mailto:'.length).split('?')[0] ?? '';
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address);
}

function sanitizeLinkHref(rawHref: string | undefined, baseOrigin?: string): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && baseOrigin) {
    return sanitizeExternalHttpUrl(`${baseOrigin}${trimmed}`);
  }

  if (/^mailto:/i.test(trimmed)) {
    return isSafeMailtoHref(trimmed) ? trimmed : null;
  }

  return sanitizeExternalHttpUrl(trimmed);
}

/**
 * Strictly sanitizes teacher-provided LMS HTML (syllabus, pages, announcements, descriptions)
 * using an explicit tag/attribute allowlist and safe URL validation.
 */
export function sanitizeLmsHtml(
  rawHtml: string | null | undefined,
  options: { baseOrigin?: string } = {}
): string | null {
  if (typeof rawHtml !== 'string') return null;
  const bounded =
    rawHtml.length > MAX_RAW_HTML_LENGTH ? rawHtml.slice(0, MAX_RAW_HTML_LENGTH) : rawHtml;
  if (!bounded.trim()) return null;

  const clean = sanitizeHtml(bounded, {
    allowedTags: ALLOWED_LMS_TAGS,
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel'],
      th: ['colspan', 'rowspan', 'scope'],
      td: ['colspan', 'rowspan'],
      ol: ['start'],
      code: ['class'],
    },
    allowedClasses: {
      code: [/^language-[a-z0-9_-]{1,24}$/i],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesAppliedToAttributes: ['href'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: NON_TEXT_TAGS,
    transformTags: {
      a: (_tagName, attribs) => {
        const safeHref = sanitizeLinkHref(attribs.href, options.baseOrigin);
        if (!safeHref) {
          return {
            tagName: 'span',
            attribs: {},
          };
        }
        const cleanAttribs: Record<string, string> = {
          href: safeHref,
          target: '_blank',
          rel: 'noopener noreferrer',
        };
        if (typeof attribs.title === 'string' && attribs.title.trim()) {
          cleanAttribs.title = attribs.title.trim().slice(0, 200);
        }
        return {
          tagName: 'a',
          attribs: cleanAttribs,
        };
      },
    },
  });

  const normalized = clean.trim();
  return normalized.length > 0 ? normalized : null;
}

function decodeCommonEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

/**
 * Extracts a short, single-line plain-text excerpt from HTML or sanitized HTML.
 */
export function extractPlainTextExcerpt(
  htmlOrText: string | null | undefined,
  maxLength = 240
): string | null {
  if (typeof htmlOrText !== 'string' || !htmlOrText.trim()) return null;

  // Run through sanitize-html with zero tags allowed so script/style blocks are completely discarded
  const stripped = sanitizeHtml(htmlOrText.slice(0, MAX_RAW_HTML_LENGTH), {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: 'discard',
    nonTextTags: NON_TEXT_TAGS,
  });

  const plain = decodeCommonEntities(stripped)
    .replace(/\s+/g, ' ')
    .trim();

  if (!plain) return null;
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

export interface ExtractedSafeLink {
  title: string;
  destinationUrl: string;
}

/**
 * Extracts external HTTP/HTTPS anchor links from already-sanitized (or raw, after sanitizing) HTML,
 * excluding links whose origin matches the Canvas institution itself.
 */
export function extractExternalLinksFromHtml(
  rawOrSanitizedHtml: string | null | undefined,
  institutionOrigin: string
): ExtractedSafeLink[] {
  const sanitized = sanitizeLmsHtml(rawOrSanitizedHtml, { baseOrigin: institutionOrigin });
  if (!sanitized) return [];

  const anchorPattern = /<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const seen = new Set<string>();
  const links: ExtractedSafeLink[] = [];

  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(sanitized)) !== null) {
    const rawHref = decodeCommonEntities(match[1] ?? '');
    const safeUrl = sanitizeExternalHttpUrl(rawHref);
    if (!safeUrl) continue;

    let parsed: URL;
    try {
      parsed = new URL(safeUrl);
    } catch {
      continue;
    }

    // Internal Canvas course links are not "external links"
    if (parsed.origin === institutionOrigin) continue;

    if (seen.has(safeUrl)) continue;
    seen.add(safeUrl);

    const rawTitle = extractPlainTextExcerpt(match[2] ?? '', 160);
    links.push({
      title: rawTitle || parsed.hostname,
      destinationUrl: safeUrl,
    });
  }

  return links;
}
