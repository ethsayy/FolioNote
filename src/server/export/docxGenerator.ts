import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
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
import { isAllowedNoteImageUrl } from '../../shared/tiptapSanitizer';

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

interface DocxTypographyOptions {
  fontFamily?: string;
  descriptionSize: number; // half-points (22 = 11pt)
  termSize: number; // half-points (24 = 12pt)
  headerSize: number; // half-points (28 = 14pt)
}

const DEFAULT_DOCX_TYPOGRAPHY: DocxTypographyOptions = {
  fontFamily: 'Century Gothic',
  descriptionSize: 22, // 11pt
  termSize: 24, // 12pt
  headerSize: 28, // 14pt
};

const CUSTOM_DOCX_TYPOGRAPHY: DocxTypographyOptions = {
  fontFamily: undefined,
  descriptionSize: 22,
  termSize: 22,
  headerSize: 28,
};

function tiptapInlineToRuns(
  nodes: TiptapNode[] | undefined,
  typography: DocxTypographyOptions,
  context: 'default' | 'heading' | 'tableHeader' = 'default'
): TextRun[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [
      new TextRun({
        text: '',
        font: typography.fontFamily,
        size:
          context === 'heading'
            ? typography.headerSize
            : context === 'tableHeader'
              ? typography.termSize
              : typography.descriptionSize,
      }),
    ];
  }

  return nodes.map((node, idx) => {
    if (node.type === 'hardBreak') {
      return new TextRun({ break: 1 });
    }
    const text = typeof node.text === 'string' ? node.text : '';
    const marks = Array.isArray(node.marks) ? node.marks : [];
    const bold = marks.some((m) => m.type === 'bold');
    const italic = marks.some((m) => m.type === 'italic');
    const underline = marks.some((m) => m.type === 'underline');
    const code = marks.some((m) => m.type === 'code');

    const isLeadingDefinitionTerm =
      context === 'default' &&
      idx === 0 &&
      bold &&
      (text.trimEnd().endsWith(':') || nodes.length === 1);

    const effectiveSize = code
      ? 20
      : context === 'heading'
        ? typography.headerSize
        : context === 'tableHeader' || isLeadingDefinitionTerm
          ? typography.termSize
          : typography.descriptionSize;

    return new TextRun({
      text,
      bold: context === 'heading' || context === 'tableHeader' ? true : bold,
      italics: italic,
      underline: underline ? {} : undefined,
      font: code ? 'Courier New' : typography.fontFamily,
      size: effectiveSize,
    });
  });
}

function tiptapListToParagraphs(
  listNode: TiptapNode,
  ordered: boolean,
  typography: DocxTypographyOptions
): Paragraph[] {
  const items = Array.isArray(listNode.content) ? listNode.content : [];
  const paragraphs: Paragraph[] = [];

  items.forEach((item, idx) => {
    const itemChildren = Array.isArray(item.content) ? item.content : [];
    const itemParagraphs = itemChildren.filter((c) => c.type === 'paragraph');
    const targetParas = itemParagraphs.length > 0 ? itemParagraphs : [{ type: 'paragraph', content: [] }];

    targetParas.forEach((para, paraIdx) => {
      const runs = tiptapInlineToRuns(para.content, typography, 'default');
      const alignment = mapTiptapAlignment(para.attrs?.textAlign);

      if (ordered) {
        paragraphs.push(
          new Paragraph({
            alignment,
            children:
              paraIdx === 0
                ? [
                    new TextRun({
                      text: `${idx + 1}. `,
                      bold: true,
                      font: typography.fontFamily,
                      size: typography.descriptionSize,
                    }),
                    ...runs,
                  ]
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

function tiptapTableToDocxTable(
  tableNode: TiptapNode,
  typography: DocxTypographyOptions
): Table {
  const rowNodes = Array.isArray(tableNode.content) ? tableNode.content : [];
  const rows = rowNodes.map((rowNode, rowIdx) => {
    const cellNodes = Array.isArray(rowNode.content) ? rowNode.content : [];
    const cells = cellNodes.map((cellNode) => {
      const isHeader = cellNode.type === 'tableHeader' || rowIdx === 0;
      const cellParagraphs = (Array.isArray(cellNode.content) ? cellNode.content : []).map(
        (child) =>
          new Paragraph({
            alignment: mapTiptapAlignment(child.attrs?.textAlign),
            children: tiptapInlineToRuns(
              child.content,
              typography,
              isHeader ? 'tableHeader' : 'default'
            ),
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

const MAX_DOCX_IMAGE_BYTES = 4 * 1024 * 1024;

function inspectRasterImage(
  buffer: Buffer
): { type: 'png' | 'jpg' | 'gif'; width: number; height: number } | null {
  if (buffer.length < 16) return null;

  // PNG signature + IHDR dimensions
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width > 0 && height > 0) {
      return { type: 'png', width, height };
    }
  }

  // GIF87a / GIF89a
  if (
    buffer.length >= 10 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46
  ) {
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    if (width > 0 && height > 0) {
      return { type: 'gif', width, height };
    }
  }

  // JPEG SOF0 / SOF1 / SOF2 markers
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (offset + 3 >= buffer.length) break;
      const segLength = buffer.readUInt16BE(offset + 2);
      if (segLength < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 8 < buffer.length) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        if (width > 0 && height > 0) {
          return { type: 'jpg', width, height };
        }
      }
      offset += 2 + segLength;
    }
  }

  return null;
}

function fitDimensions(width: number, height: number, maxW = 380, maxH = 260) {
  const scale = Math.min(1, maxW / Math.max(1, width), maxH / Math.max(1, height));
  return {
    width: Math.max(40, Math.round(width * scale)),
    height: Math.max(40, Math.round(height * scale)),
  };
}

async function buildImageParagraphs(
  node: TiptapNode,
  resolveImageBytes?: (src: string) => Promise<Buffer | null>
): Promise<Paragraph[]> {
  const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : 'Topic reference image';
  const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption.trim() : '';

  const fallbackParagraph = () =>
    caption || alt
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({
                text: `[Reference figure: ${caption || alt}]`,
                italics: true,
                color: '5C554E',
                size: 18,
              }),
            ],
            spacing: { before: 80, after: 140 },
          }),
        ]
      : [];

  if (!isAllowedNoteImageUrl(src)) {
    return [];
  }

  try {
    let buf: Buffer | null = null;
    if (src.startsWith('/api/')) {
      if (!resolveImageBytes) {
        return fallbackParagraph();
      }
      buf = await resolveImageBytes(src);
      if (!buf || buf.length === 0 || buf.length > MAX_DOCX_IMAGE_BYTES) {
        return fallbackParagraph();
      }
    } else {
      const res = await fetch(src, {
        method: 'GET',
        signal: AbortSignal.timeout(5_000),
        headers: {
          'User-Agent': 'FolioNote/1.0 (educational-study-notes)',
        },
      });
      if (!res.ok) return fallbackParagraph();

      const lenHeader = Number(res.headers.get('content-length') ?? 0);
      if (lenHeader > MAX_DOCX_IMAGE_BYTES) return fallbackParagraph();

      buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0 || buf.length > MAX_DOCX_IMAGE_BYTES) return fallbackParagraph();
    }

    const meta = inspectRasterImage(buf);
    if (!meta) return fallbackParagraph();

    const dims = fitDimensions(meta.width, meta.height);
    const out: Paragraph[] = [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new ImageRun({
            type: meta.type,
            data: buf,
            transformation: dims,
          }),
        ],
        spacing: { before: 120, after: caption ? 60 : 160 },
      }),
    ];

    if (caption) {
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new TextRun({
              text: caption,
              italics: true,
              color: '5C554E',
              size: 18,
            }),
          ],
          spacing: { after: 160 },
        })
      );
    }

    return out;
  } catch {
    return fallbackParagraph();
  }
}

async function tiptapDocToDocxChildren(
  doc: TiptapDoc,
  typography: DocxTypographyOptions,
  resolveImageBytes?: (src: string) => Promise<Buffer | null>
): Promise<Array<Paragraph | Table>> {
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
            children: tiptapInlineToRuns(node.content, typography, 'heading'),
            spacing: { before: level === 1 ? 120 : 240, after: 120 },
          })
        );
        break;
      }

      case 'paragraph':
        children.push(
          new Paragraph({
            alignment: mapTiptapAlignment(node.attrs?.textAlign),
            children: tiptapInlineToRuns(node.content, typography, 'default'),
            spacing: { after: 140 },
          })
        );
        break;

      case 'bulletList':
        children.push(...tiptapListToParagraphs(node, false, typography));
        break;

      case 'orderedList':
        children.push(...tiptapListToParagraphs(node, true, typography));
        break;

      case 'blockquote': {
        const inner = Array.isArray(node.content) ? node.content : [];
        for (const p of inner) {
          children.push(
            new Paragraph({
              alignment: mapTiptapAlignment(p.attrs?.textAlign),
              children: tiptapInlineToRuns(p.content, typography, 'default'),
              indent: { left: 360 },
              shading: { fill: 'FAF7F2', type: ShadingType.CLEAR, color: 'auto' },
              spacing: { before: 80, after: 140 },
            })
          );
        }
        break;
      }

      case 'codeBlock': {
        const rawText = (Array.isArray(node.content) ? node.content : [])
          .map((c) => (typeof c.text === 'string' ? c.text : ''))
          .join('');
        const lines = rawText.split(/\r?\n/);
        lines.forEach((line, lineIdx) => {
          children.push(
            new Paragraph({
              children: [
                new TextRun({
                  text: line || ' ',
                  font: 'Courier New',
                  size: 19,
                }),
              ],
              indent: { left: 240, right: 240 },
              shading: { fill: 'F3EDE4', type: ShadingType.CLEAR, color: 'auto' },
              spacing: {
                before: lineIdx === 0 ? 100 : 0,
                after: lineIdx === lines.length - 1 ? 140 : 20,
              },
            })
          );
        });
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

      case 'image':
        children.push(...(await buildImageParagraphs(node, resolveImageBytes)));
        break;

      case 'table':
        children.push(tiptapTableToDocxTable(node, typography));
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
  resolveImageBytes?: (src: string) => Promise<Buffer | null>;
}): Promise<Buffer> {
  const useDefaultStyle =
    !input.formattingProfileName || input.formattingProfileName === 'Default Study Notes';
  const typography = useDefaultStyle ? DEFAULT_DOCX_TYPOGRAPHY : CUSTOM_DOCX_TYPOGRAPHY;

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
            font: typography.fontFamily,
            size: typography.descriptionSize,
            italics: true,
          }),
        ],
        spacing: { after: 180 },
      })
    );
  }

  children.push(
    ...(await tiptapDocToDocxChildren(input.editorJson, typography, input.resolveImageBytes))
  );

  const refs = input.sourceRefs ?? [];
  if (refs.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [
          new TextRun({
            text: 'Source References',
            bold: true,
            font: typography.fontFamily,
            size: typography.headerSize,
          }),
        ],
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
          children: [
            new TextRun({
              text: line,
              font: typography.fontFamily,
              size: typography.descriptionSize,
              color: '5C554E',
            }),
          ],
          bullet: { level: 0 },
          spacing: { after: 60 },
        })
      );
    }
  }

  const doc = new Document({
    creator: 'FolioNote',
    title: input.title,
    styles: useDefaultStyle
      ? {
          default: {
            document: {
              run: {
                font: 'Century Gothic',
                size: 22,
              },
            },
            heading1: {
              run: { font: 'Century Gothic', size: 28, bold: true },
            },
            heading2: {
              run: { font: 'Century Gothic', size: 28, bold: true },
            },
            heading3: {
              run: { font: 'Century Gothic', size: 28, bold: true },
            },
          },
        }
      : undefined,
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
