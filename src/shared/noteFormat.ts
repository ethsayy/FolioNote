import type {
  NoteSourceRefEntry,
  StudyNote,
  StudyNoteBlock,
  TiptapDoc,
  TiptapNode,
} from './schemas';
import { isAllowedNoteImageUrl } from './tiptapSanitizer';

function textNode(text: string, marks?: TiptapNode['marks']): TiptapNode {
  return marks && marks.length > 0 ? { type: 'text', text, marks } : { type: 'text', text };
}

export function stripInlineMarkdownMarkers(raw: string): string {
  return raw
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .trim();
}

export function parseInlineMarkdownToTiptap(rawText: string): TiptapNode[] {
  const input = rawText ?? '';
  if (!input) {
    return [];
  }

  const nodes: TiptapNode[] = [];
  let plainBuffer = '';

  const flushPlain = () => {
    if (!plainBuffer) return;
    const prev = nodes[nodes.length - 1];
    if (prev && (!prev.marks || prev.marks.length === 0) && typeof prev.text === 'string') {
      prev.text += plainBuffer;
    } else {
      nodes.push(textNode(plainBuffer));
    }
    plainBuffer = '';
  };

  let i = 0;
  while (i < input.length) {
    // 1. Bold + italic ***...***
    if (input.startsWith('***', i)) {
      const closeIdx = input.indexOf('***', i + 3);
      if (closeIdx > i + 3) {
        const inner = input.slice(i + 3, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\n\n')) {
          flushPlain();
          nodes.push(textNode(inner, [{ type: 'bold' }, { type: 'italic' }]));
          i = closeIdx + 3;
          continue;
        }
      }
    }

    // 2. Bold **...**
    if (input.startsWith('**', i)) {
      const closeIdx = input.indexOf('**', i + 2);
      if (closeIdx > i + 2) {
        const inner = input.slice(i + 2, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\n\n')) {
          flushPlain();
          nodes.push(textNode(inner, [{ type: 'bold' }]));
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3. Inline code `...`
    if (input[i] === '`') {
      const closeIdx = input.indexOf('`', i + 1);
      if (closeIdx > i + 1) {
        const inner = input.slice(i + 1, closeIdx);
        if (inner.trim().length > 0 && !inner.includes('\n')) {
          flushPlain();
          nodes.push(textNode(inner, [{ type: 'code' }]));
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // 4. Italic *...* (avoid math like "2 * 3" by requiring non-whitespace edge characters)
    if (
      input[i] === '*' &&
      input[i + 1] !== '*' &&
      i + 1 < input.length &&
      !/\s/.test(input[i + 1])
    ) {
      let closeIdx = input.indexOf('*', i + 1);
      while (closeIdx !== -1) {
        const nextChar = input[closeIdx + 1];
        const prevChar = input[closeIdx - 1];
        const span = input.slice(i + 1, closeIdx);
        if (span.includes('\n')) {
          closeIdx = -1;
          break;
        }
        if (nextChar !== '*' && prevChar && !/\s/.test(prevChar) && span.trim().length > 0) {
          break;
        }
        closeIdx = input.indexOf('*', closeIdx + 1);
      }
      if (closeIdx > i + 1) {
        const inner = input.slice(i + 1, closeIdx);
        flushPlain();
        nodes.push(textNode(inner, [{ type: 'italic' }]));
        i = closeIdx + 1;
        continue;
      }
    }

    plainBuffer += input[i];
    i += 1;
  }

  flushPlain();
  return nodes;
}

function paragraphNode(content: TiptapNode[]): TiptapNode {
  return {
    type: 'paragraph',
    content: content.length > 0 ? content : [textNode(' ')],
  };
}

function headingNode(level: 1 | 2 | 3, text: string): TiptapNode {
  const clean = stripInlineMarkdownMarkers(text) || text;
  return {
    type: 'heading',
    attrs: { level },
    content: [textNode(clean)],
  };
}

function listItemNode(text: string): TiptapNode {
  return {
    type: 'listItem',
    content: [paragraphNode(parseInlineMarkdownToTiptap(text))],
  };
}

function blockToTiptapNodes(block: StudyNoteBlock): TiptapNode[] {
  switch (block.type) {
    case 'paragraph':
      return [paragraphNode(parseInlineMarkdownToTiptap(block.text))];

    case 'bulletList':
      return [
        {
          type: 'bulletList',
          content: block.items.map((item) => listItemNode(item)),
        },
      ];

    case 'numberedList':
      return [
        {
          type: 'orderedList',
          content: block.items.map((item) => listItemNode(item)),
        },
      ];

    case 'definition': {
      const cleanTerm = stripInlineMarkdownMarkers(block.term) || block.term.trim();
      return [
        paragraphNode([
          textNode(`${cleanTerm}: `, [{ type: 'bold' }]),
          ...parseInlineMarkdownToTiptap(block.explanation),
        ]),
      ];
    }

    case 'callout': {
      const cleanLabel = stripInlineMarkdownMarkers(block.label) || block.label.trim();
      return [
        {
          type: 'blockquote',
          content: [
            paragraphNode([
              textNode(`${cleanLabel}: `, [{ type: 'bold' }]),
              ...parseInlineMarkdownToTiptap(block.text),
            ]),
          ],
        },
      ];
    }

    case 'table': {
      const colCount = Math.max(1, block.headers.length);
      const headerRow: TiptapNode = {
        type: 'tableRow',
        content: block.headers.slice(0, colCount).map((header) => ({
          type: 'tableHeader',
          content: [
            paragraphNode([
              textNode(stripInlineMarkdownMarkers(header) || header, [{ type: 'bold' }]),
            ]),
          ],
        })),
      };

      const bodyRows: TiptapNode[] = block.rows.map((row) => {
        const padded = Array.from({ length: colCount }, (_, idx) => row[idx] ?? '');
        return {
          type: 'tableRow',
          content: padded.map((cell) => ({
            type: 'tableCell',
            content: [
              paragraphNode(cell.trim() ? parseInlineMarkdownToTiptap(cell) : [textNode('—')]),
            ],
          })),
        };
      });

      return [
        {
          type: 'table',
          content: [headerRow, ...bodyRows],
        },
      ];
    }

    case 'image':
      if (!isAllowedNoteImageUrl(block.src)) {
        return [];
      }
      return [
        {
          type: 'image',
          attrs: {
            src: block.src,
            alt: block.alt,
            ...(block.caption ? { caption: block.caption } : {}),
          },
        },
      ];
  }
}

export function studyNoteToTiptapDoc(note: StudyNote): TiptapDoc {
  const content: TiptapNode[] = [headingNode(1, note.title)];

  if (note.subject) {
    content.push(paragraphNode([textNode(note.subject, [{ type: 'italic' }])]));
  }

  for (const section of note.sections) {
    const level: 1 | 2 | 3 = section.level === 1 ? 2 : section.level === 2 ? 2 : 3;
    content.push(headingNode(level, section.heading));
    for (const block of section.blocks) {
      content.push(...blockToTiptapNodes(block));
    }
  }

  if (note.summary) {
    content.push(headingNode(2, 'Summary'));
    content.push(paragraphNode(parseInlineMarkdownToTiptap(note.summary)));
  }

  if (note.reviewPoints && note.reviewPoints.length > 0) {
    content.push(headingNode(2, 'Key Review Points'));
    content.push({
      type: 'bulletList',
      content: note.reviewPoints.map((point) => listItemNode(point)),
    });
  }

  return {
    type: 'doc',
    content,
  };
}

export function collectAllSourceRefs(note: StudyNote): NoteSourceRefEntry[] {
  const seen = new Set<string>();
  const collected: NoteSourceRefEntry[] = [];

  for (const section of note.sections) {
    for (const ref of section.sourceRefs ?? []) {
      const key = `${ref.fileName.toLowerCase()}::p${ref.page ?? ''}::s${ref.slide ?? ''}::${section.heading}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push({
        fileName: ref.fileName,
        ...(ref.page !== undefined ? { page: ref.page } : {}),
        ...(ref.slide !== undefined ? { slide: ref.slide } : {}),
        sectionHeading: section.heading,
      });
    }
  }

  return collected;
}

function collectNodePlainText(node: TiptapNode): string {
  if (node.type === 'image') {
    return '';
  }
  if (typeof node.text === 'string') {
    return node.text;
  }
  if (!Array.isArray(node.content)) {
    return '';
  }
  const childTexts = node.content.map((child) => collectNodePlainText(child)).filter(Boolean);
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem' || node.type === 'blockquote') {
    return childTexts.join('');
  }
  if (node.type === 'tableRow') {
    return childTexts.join(' | ');
  }
  return childTexts.join('\n');
}

export function extractPlainTextFromTiptap(doc: TiptapDoc): string {
  if (!doc || !Array.isArray(doc.content)) return '';
  return doc.content
    .map((node) => collectNodePlainText(node).trim())
    .filter(Boolean)
    .join('\n\n');
}

export function buildNoteExcerpt(doc: TiptapDoc, maxChars = 190): string {
  if (!doc || !Array.isArray(doc.content)) return '';
  const bodyLines = doc.content
    .filter((node) => node.type !== 'heading')
    .map((node) => collectNodePlainText(node).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const joined = bodyLines.join(' ').trim();
  if (!joined) return '';
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1).trimEnd()}…` : joined;
}
