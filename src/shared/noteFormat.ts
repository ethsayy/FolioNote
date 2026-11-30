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

function paragraphNode(content: TiptapNode[]): TiptapNode {
  return {
    type: 'paragraph',
    content: content.length > 0 ? content : [textNode(' ')],
  };
}

function headingNode(level: 1 | 2 | 3, text: string): TiptapNode {
  return {
    type: 'heading',
    attrs: { level },
    content: [textNode(text)],
  };
}

function listItemNode(text: string): TiptapNode {
  return {
    type: 'listItem',
    content: [paragraphNode([textNode(text)])],
  };
}

function blockToTiptapNodes(block: StudyNoteBlock): TiptapNode[] {
  switch (block.type) {
    case 'paragraph':
      return [paragraphNode([textNode(block.text)])];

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

    case 'definition':
      return [
        paragraphNode([
          textNode(`${block.term}: `, [{ type: 'bold' }]),
          textNode(block.explanation),
        ]),
      ];

    case 'callout':
      return [
        {
          type: 'blockquote',
          content: [
            paragraphNode([
              textNode(`${block.label}: `, [{ type: 'bold' }]),
              textNode(block.text),
            ]),
          ],
        },
      ];

    case 'table': {
      const colCount = Math.max(1, block.headers.length);
      const headerRow: TiptapNode = {
        type: 'tableRow',
        content: block.headers.slice(0, colCount).map((header) => ({
          type: 'tableHeader',
          content: [paragraphNode([textNode(header, [{ type: 'bold' }])])],
        })),
      };

      const bodyRows: TiptapNode[] = block.rows.map((row) => {
        const padded = Array.from({ length: colCount }, (_, idx) => row[idx] ?? '');
        return {
          type: 'tableRow',
          content: padded.map((cell) => ({
            type: 'tableCell',
            content: [paragraphNode([textNode(cell || '—')])],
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
    content.push(paragraphNode([textNode(note.summary)]));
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
