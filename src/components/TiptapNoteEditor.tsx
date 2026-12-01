import { useEffect } from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type ReactNodeViewProps,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Table } from '@tiptap/extension-table';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableRow } from '@tiptap/extension-table-row';
import { TextAlign } from '@tiptap/extension-text-align';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  SquareCode,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import type { TiptapDoc } from '../shared/schemas';
import { isAllowedNoteImageUrl, sanitizeTiptapDoc } from '../shared/tiptapSanitizer';

function StudyImageNodeView({ node, deleteNode, editor }: ReactNodeViewProps) {
  const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : 'Topic reference image';
  const caption = typeof node.attrs.caption === 'string' ? node.attrs.caption : '';

  if (!isAllowedNoteImageUrl(src)) {
    return <NodeViewWrapper className="hidden" />;
  }

  return (
    <NodeViewWrapper className="my-2.5">
      <figure className="relative overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
        {editor.isEditable ? (
          <button
            type="button"
            onClick={deleteNode}
            aria-label="Remove image"
            title="Remove image"
            className="absolute top-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 text-[var(--text-secondary)] shadow-xs hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          className="mx-auto max-h-64 w-auto max-w-full rounded-lg object-contain"
        />
        {caption ? (
          <figcaption className="mt-1.5 text-center text-xs leading-relaxed text-[var(--text-secondary)]">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    </NodeViewWrapper>
  );
}

const StudyImageExtension = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      src: { default: null },
      alt: { default: 'Topic reference image' },
      caption: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(StudyImageNodeView);
  },
});

interface TiptapNoteEditorProps {
  initialDoc: TiptapDoc;
  syncVersion: number;
  onChange: (doc: TiptapDoc) => void;
  disabled?: boolean;
  useDefaultFormatting?: boolean;
}

interface ToolbarButtonProps {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}

function ToolbarButton({
  active = false,
  disabled = false,
  label,
  onClick,
  children,
}: ToolbarButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-primary)] disabled:pointer-events-none disabled:opacity-40 cursor-pointer ${
        active
          ? 'bg-[var(--accent-soft)] text-[var(--accent-soft-text)] font-semibold'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
      }`}
    >
      {children}
    </button>
  );
}

export function TiptapNoteEditor({
  initialDoc,
  syncVersion,
  onChange,
  disabled = false,
  useDefaultFormatting = true,
}: TiptapNoteEditorProps) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        strike: false,
      }),
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      Table.configure({
        resizable: false,
      }),
      TableRow,
      TableHeader,
      TableCell,
      StudyImageExtension,
    ],
    content: initialDoc,
    editable: !disabled,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Study note rich text editor',
      },
    },
    onUpdate: ({ editor: instance }) => {
      try {
        const sanitized = sanitizeTiptapDoc(instance.getJSON());
        onChange(sanitized);
      } catch {
        // Ignore transient invalid intermediate tree states
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    if (syncVersion === 0) return;
    editor.commands.setContent(initialDoc, { emitUpdate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, syncVersion]);

  if (!editor) {
    return (
      <div className="min-h-[26rem] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-sm text-[var(--text-secondary)]">
        Loading editor…
      </div>
    );
  }

  const inTable = editor.isActive('table');

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
      {/* Formatting Toolbar */}
      <div
        role="toolbar"
        aria-label="Note formatting toolbar"
        className="flex flex-wrap items-center gap-1 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 px-3 py-2"
      >
        {/* Text Hierarchy */}
        <ToolbarButton
          label="Paragraph"
          active={editor.isActive('paragraph')}
          disabled={disabled}
          onClick={() => editor.chain().focus().setParagraph().run()}
        >
          <Pilcrow className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Heading 1"
          active={editor.isActive('heading', { level: 1 })}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        >
          <Heading1 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Heading 2"
          active={editor.isActive('heading', { level: 2 })}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Heading 3"
          active={editor.isActive('heading', { level: 3 })}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          <Heading3 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>

        <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden="true" />

        {/* Inline Marks */}
        <ToolbarButton
          label="Bold"
          active={editor.isActive('bold')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Italic"
          active={editor.isActive('italic')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Underline"
          active={editor.isActive('underline')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Inline code"
          active={editor.isActive('code')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          <Code className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>

        <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden="true" />

        {/* Lists & Blocks */}
        <ToolbarButton
          label="Bulleted list"
          active={editor.isActive('bulletList')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Numbered list"
          active={editor.isActive('orderedList')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Callout / Quote"
          active={editor.isActive('blockquote')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Code block"
          active={editor.isActive('codeBlock')}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        >
          <SquareCode className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Divider line"
          disabled={disabled}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>

        <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden="true" />

        {/* Alignment */}
        <ToolbarButton
          label="Align left"
          active={editor.isActive({ textAlign: 'left' })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign('left').run()}
        >
          <AlignLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Align center"
          active={editor.isActive({ textAlign: 'center' })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign('center').run()}
        >
          <AlignCenter className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Align right"
          active={editor.isActive({ textAlign: 'right' })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign('right').run()}
        >
          <AlignRight className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Justify text"
          active={editor.isActive({ textAlign: 'justify' })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign('justify').run()}
        >
          <AlignJustify className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>

        <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden="true" />

        {/* Tables */}
        <ToolbarButton
          label="Insert 3x3 table"
          active={inTable}
          disabled={disabled}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
        >
          <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Table</span>
        </ToolbarButton>

        {inTable ? (
          <>
            <ToolbarButton
              label="Add row below"
              disabled={disabled}
              onClick={() => editor.chain().focus().addRowAfter().run()}
            >
              <span>+Row</span>
            </ToolbarButton>
            <ToolbarButton
              label="Remove row"
              disabled={disabled}
              onClick={() => editor.chain().focus().deleteRow().run()}
            >
              <span>-Row</span>
            </ToolbarButton>
            <ToolbarButton
              label="Add column after"
              disabled={disabled}
              onClick={() => editor.chain().focus().addColumnAfter().run()}
            >
              <span>+Col</span>
            </ToolbarButton>
            <ToolbarButton
              label="Remove column"
              disabled={disabled}
              onClick={() => editor.chain().focus().deleteColumn().run()}
            >
              <span>-Col</span>
            </ToolbarButton>
            <ToolbarButton
              label="Delete table"
              disabled={disabled}
              onClick={() => editor.chain().focus().deleteTable().run()}
            >
              <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
            </ToolbarButton>
          </>
        ) : null}

        <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden="true" />

        {/* Undo / Redo */}
        <ToolbarButton
          label="Undo"
          disabled={disabled || !editor.can().undo()}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
        <ToolbarButton
          label="Redo"
          disabled={disabled || !editor.can().redo()}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </ToolbarButton>
      </div>

      {/* Editable Canvas */}
      <div
        className={`tiptap-editor px-5 py-6 sm:px-8 ${
          useDefaultFormatting ? 'note-default-typography' : ''
        }`}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
