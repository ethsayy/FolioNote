import { useMemo } from 'react';

const BLOCKED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base',
]);

function isSafeHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  try {
    const parsed = new URL(trimmed, 'https://placeholder.invalid');
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function scrubSanitizedHtmlClientSide(rawHtml: string): string {
  if (!rawHtml.trim() || typeof DOMParser === 'undefined') {
    return rawHtml;
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  const elements = Array.from(doc.body.querySelectorAll('*'));
  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    if (BLOCKED_TAGS.has(tag)) {
      el.remove();
      continue;
    }

    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href') {
        if (!isSafeHref(attr.value)) {
          el.removeAttribute('href');
        } else {
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        }
      }
      if (name === 'src') {
        try {
          const parsed = new URL(attr.value.trim());
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            el.removeAttribute('src');
          }
        } catch {
          el.removeAttribute('src');
        }
      }
    }
  }

  return doc.body.innerHTML;
}

export function SanitizedHtmlViewer({
  html,
  emptyMessage = 'No formatted content provided.',
  className = '',
}: {
  html: string | null | undefined;
  emptyMessage?: string;
  className?: string;
}) {
  const safeHtml = useMemo(() => {
    if (!html || !html.trim()) return '';
    return scrubSanitizedHtmlClientSide(html);
  }, [html]);

  if (!safeHtml) {
    return <p className="text-sm text-[var(--text-secondary)]">{emptyMessage}</p>;
  }

  return (
    <div
      className={`school-html-content ${className}`}
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  );
}
