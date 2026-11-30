import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type {
  NoteSourceRefEntry,
  StudyNote,
  TiptapDoc,
  TiptapNode,
} from '../../shared/schemas';

export function sanitizeDocxFilename(title: string): string {
  const clean = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const base = clean || 'FolioNote Study Notes';
  return `${base.replace(/\s+/g, '-')}.docx`;
}

function mapTiptapAlignment(
  rawAlign: unknown
): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (rawAlign) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    case 'left':
      return AlignmentType.LEFT;
    default:
      return undefined;
  }
}

function tiptapInlineToRuns(nodes: TiptapNode[] | undefined): TextRun[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [new TextRun('')];
  }

  return nodes.map((node) => {
    if (node.type === 'hardBreak') {
      return new TextRun({ break: 1 });
    }
    const text = typeof node.text === 'string' ? node.text : '';
    const marks = Array.isArray(node.marks) ? node.marks : [];
    const bold = marks.some((m) => m.type === 'bold');
    const italic = marks.some((m) => m.type === 'italic');
    const underline = marks.some((m) => m.type === 'underline');
    return new TextRun({
      text,
      bold,
      italics: italic,
      underline: underline ? {} : undefined,
      size: 22,
    });
  });
}

function tiptapListToParagraphs(
  listNode: TiptapNode,
  ordered: boolean
): Paragraph[] {
  const items = Array.isArray(listNode.content) ? listNode.content : [];
  const paragraphs: Paragraph[] = [];

  items.forEach((item, idx) => {
    const itemChildren = Array.isArray(item.content) ? item.content : [];
    const itemParagraphs = itemChildren.filter((c) => c.type === 'paragraph');
    const targetParas = itemParagraphs.length > 0 ? itemParagraphs : [{ type: 'paragraph', content: [] }];

    targetParas.forEach((para, paraIdx) => {
      const runs = tiptapInlineToRuns(para.content);
      const alignment = mapTiptapAlignment(para.attrs?.textAlign);

      if (ordered) {
        paragraphs.push(
          new Paragraph({
            alignment,
            children:
              paraIdx === 0
                ? [new TextRun({ text: `${idx + 1}. `, bold: true, size: 22 }), ...runs]
                : runs,
            indent: { left: 360 },
            spacing: { after: 100 },
          })
        );
      } else {
        paragraphs.push(
          new Paragraph({
            alignment,
            children: runs,
            bullet: paraIdx === 0 ? { level: 0 } : undefined,
            indent: paraIdx === 0 ? undefined : { left: 360 },
            spacing: { after: 100 },
          })
        );
      }
    });
  });

  return paragraphs;
}

function tiptapTableToDocxTable(tableNode: TiptapNode): Table {
  const rowNodes = Array.isArray(tableNode.content) ? tableNode.content : [];
  const rows = rowNodes.map((rowNode, rowIdx) => {
    const cellNodes = Array.isArray(rowNode.content) ? rowNode.content : [];
    const cells = cellNodes.map((cellNode) => {
      const isHeader = cellNode.type === 'tableHeader' || rowIdx === 0;
      const cellParagraphs = (Array.isArray(cellNode.content) ? cellNode.content : []).map(
        (child) =>
          new Paragraph({
            alignment: mapTiptapAlignment(child.attrs?.textAlign),
            children: tiptapInlineToRuns(child.content),
            spacing: { before: 40, after: 40 },
          })
      );

      return new TableCell({
        children: cellParagraphs.length > 0 ? cellParagraphs : [new Paragraph('')],
        shading: isHeader
          ? { fill: 'F3EDE4', type: ShadingType.CLEAR, color: 'auto' }
          : undefined,
        margins: { top: 100, bottom: 100, left: 140, right: 140 },
      });
    });

    return new TableRow({
      tableHeader: rowIdx === 0,
      children: cells,
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'D6CFC4' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D6CFC4' },
      left: { style: BorderStyle.SINGLE, size: 4, color: 'D6CFC4' },
      right: { style: BorderStyle.SINGLE, size: 4, color: 'D6CFC4' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'E6DFD5' },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'E6DFD5' },
    },
    rows,
  });
}

function tiptapDocToDocxChildren(doc: TiptapDoc): Array<Paragraph | Table> {
  const children: Array<Paragraph | Table> = [];
  const nodes = Array.isArray(doc.content) ? doc.content : [];

  for (const node of nodes) {
    switch (node.type) {
      case 'heading': {
        const level = Number(node.attrs?.level ?? 2);
        const headingLevel =
          level === 1
            ? HeadingLevel.HEADING_1
            : level === 3
              ? HeadingLevel.HEADING_3
              : HeadingLevel.HEADING_2;
        children.push(
          new Paragraph({
            heading: headingLevel,
            alignment: mapTiptapAlignment(node.attrs?.textAlign),
            children: tiptapInlineToRuns(node.content),
            spacing: { before: level === 1 ? 120 : 240, after: 120 },
          })
        );
        break;
      }

      case 'paragraph':
        children.push(
          new Paragraph({
            alignment: mapTiptapAlignment(node.attrs?.textAlign),
            children: tiptapInlineToRuns(node.content),
            spacing: { after: 140 },
          })
        );
        break;

      case 'bulletList':
        children.push(...tiptapListToParagraphs(node, false));
        break;

      case 'orderedList':
        children.push(...tiptapListToParagraphs(node, true));
        break;

      case 'blockquote': {
        const inner = Array.isArray(node.content) ? node.content : [];
        for (const p of inner) {
          children.push(
            new Paragraph({
              alignment: mapTiptapAlignment(p.attrs?.textAlign),
              children: tiptapInlineToRuns(p.content),
              indent: { left: 360 },
              shading: { fill: 'FAF7F2', type: ShadingType.CLEAR, color: 'auto' },
              spacing: { before: 80, after: 140 },
            })
          );
        }
        break;
      }

      case 'horizontalRule':
        children.push(
          new Paragraph({
            text: '',
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D6CFC4' },
            },
            spacing: { before: 120, after: 160 },
          })
        );
        break;

      case 'table':
        children.push(tiptapTableToDocxTable(node));
        children.push(new Paragraph({ text: '', spacing: { after: 120 } }));
        break;

      default:
        break;
    }
  }

  return children;
}

export async function generateDocxBufferFromNote(input: {
  title: string;
  editorJson: TiptapDoc;
  studyNote?: StudyNote | null;
  groupName?: string | null;
  formattingProfileName?: string;
  sourceRefs?: NoteSourceRefEntry[];
  translatedToEnglish?: boolean;
}): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];

  const metaParts = [
    input.groupName ? `Group: ${input.groupName}` : null,
    input.formattingProfileName ? `Style: ${input.formattingProfileName}` : null,
    input.translatedToEnglish ? 'Translated to English (original terms in parentheses)' : null,
  ].filter(Boolean);

  if (metaParts.length > 0) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.LEFT,
        children: [
          new TextRun({
            text: metaParts.join('  ·  '),
            color: '5C554E',
            size: 18,
            italics: true,
          }),
        ],
        spacing: { after: 180 },
      })
    );
  }

  children.push(...tiptapDocToDocxChildren(input.editorJson));

  const refs = input.sourceRefs ?? [];
  if (refs.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: 'Source References', bold: true })],
        spacing: { before: 260, after: 100 },
      })
    );

    for (const ref of refs) {
      const loc =
        ref.slide !== undefined
          ? `Slide ${ref.slide}`
          : ref.page !== undefined
            ? `Page ${ref.page}`
            : null;
      const line = [ref.fileName, loc, ref.sectionHeading ? `(${ref.sectionHeading})` : null]
        .filter(Boolean)
        .join(' — ');
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line, size: 20, color: '5C554E' })],
          bullet: { level: 0 },
          spacing: { after: 60 },
        })
      );
    }
  }

  const doc = new Document({
    creator: 'FolioNote',
    title: input.title,
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
