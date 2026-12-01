import { Fragment, useState, type RefObject } from 'react';
import type { TiptapDoc, TiptapNode } from '../shared/schemas';
import { isAllowedNoteImageUrl } from '../shared/tiptapSanitizer';

export type TypewriterCursorMode = 'none' | 'idle' | 'active' | 'paused' | 'complete';

interface TiptapJsonViewerProps {
  doc: TiptapDoc;
  cursorMode?: TypewriterCursorMode;
  cursorRef?: RefObject<HTMLSpanElement | null>;
  useDefaultFormatting?: boolean;
}

function SafeNoteImage({
  src,
  alt,
  caption,
}: {
  src: string;
  alt: string;
  caption?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (!isAllowedNoteImageUrl(src)) {
    return null;
  }

  if (failed) {
    return caption ? (
      <p className="mt-2.5 mb-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-3.5 py-2 text-xs italic text-[var(--text-secondary)]">
        Reference figure: {caption}
      </p>
    ) : null;
  }

  return (
    <figure className="mt-2.5 mb-2 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="mx-auto max-h-64 w-auto max-w-full rounded-lg object-contain"
      />
      {caption ? (
        <figcaption className="mt-1.5 text-center text-xs leading-relaxed text-[var(--text-secondary)]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

function TypewriterCaret({
  mode,
  cursorRef,
}: {
  mode: TypewriterCursorMode;
  cursorRef?: RefObject<HTMLSpanElement | null>;
}) {
  if (mode === 'none' || mode === 'complete') return null;
  const activeClass = mode === 'active' || mode === 'idle' ? 'typewriter-caret--active' : '';
  return (
    <span
      ref={cursorRef}
      aria-hidden="true"
      data-testid="typewriter-caret"
      className={`typewriter-caret ${activeClass}`}
    />
  );
}

function getTextAlignClass(rawAlign: unknown): string {
  switch (rawAlign) {
    case 'center':
      return 'text-center';
    case 'right':
      return 'text-right';
    case 'justify':
      return 'text-justify';
    default:
      return '';
  }
}

function renderInlineNodes(
  nodes: TiptapNode[] | undefined,
  keyPrefix: string,
  showCursorAtEnd = false,
  cursorMode: TypewriterCursorMode = 'none',
  cursorRef?: RefObject<HTMLSpanElement | null>,
  markLeadingTerm = false
) {
  const items = Array.isArray(nodes) ? nodes : [];
  if (items.length === 0) {
    return showCursorAtEnd ? <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} /> : null;
  }

  return (
    <>
      {items.map((node, idx) => {
        const key = `${keyPrefix}-${idx}`;
        const isLast = idx === items.length - 1;
        if (node.type === 'hardBreak') {
          return (
            <Fragment key={key}>
              <br />
              {showCursorAtEnd && isLast ? (
                <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} />
              ) : null}
            </Fragment>
          );
        }

        const text = typeof node.text === 'string' ? node.text : '';
        const marks = Array.isArray(node.marks) ? node.marks : [];
        const isBold = marks.some((m) => m.type === 'bold');
        const isItalic = marks.some((m) => m.type === 'italic');
        const isUnderline = marks.some((m) => m.type === 'underline');
        const isCode = marks.some((m) => m.type === 'code');

        const isLeadingTerm =
          markLeadingTerm &&
          idx === 0 &&
          isBold &&
          (text.trimEnd().endsWith(':') || items.length === 1);

        let el: React.ReactNode = text;
        if (isCode) {
          el = (
            <code className="box-decoration-clone rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[0.85em]">
              {el}
            </code>
          );
        }
        if (isBold) el = <strong className={isLeadingTerm ? 'note-term' : undefined}>{el}</strong>;
        if (isItalic) el = <em>{el}</em>;
        if (isUnderline) el = <span className="underline underline-offset-2">{el}</span>;

        return (
          <Fragment key={key}>
            {el}
            {showCursorAtEnd && isLast ? (
              <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} />
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}

function renderBlockNode(
  node: TiptapNode,
  idx: number,
  isLastRootBlock: boolean,
  cursorMode: TypewriterCursorMode,
  cursorRef?: RefObject<HTMLSpanElement | null>
): React.ReactNode {
  const key = `block-${idx}`;
  const alignClass = getTextAlignClass(node.attrs?.textAlign);

  switch (node.type) {
    case 'heading': {
      const level = Number(node.attrs?.level ?? 2);
      const inline = renderInlineNodes(
        node.content,
        key,
        isLastRootBlock,
        cursorMode,
        cursorRef
      );
      if (level === 1) {
        return (
          <h2
            key={key}
            className={`mt-2 font-[var(--font-display)] text-2xl font-bold tracking-tight text-[var(--text-primary)] first:mt-0 ${alignClass}`}
          >
            {inline}
          </h2>
        );
      }
      if (level === 3) {
        return (
          <h4
            key={key}
            className={`mt-5 font-[var(--font-display)] text-base font-semibold text-[var(--text-primary)] ${alignClass}`}
          >
            {inline}
          </h4>
        );
      }
      return (
        <h3
          key={key}
          className={`mt-7 border-b border-[var(--border-hairline)] pb-1.5 font-[var(--font-display)] text-lg font-semibold text-[var(--text-primary)] ${alignClass}`}
        >
          {inline}
        </h3>
      );
    }

    case 'paragraph':
      return (
        <p
          key={key}
          className={`mt-3 text-[15px] leading-relaxed text-[var(--text-primary)] ${alignClass}`}
        >
          {renderInlineNodes(node.content, key, isLastRootBlock, cursorMode, cursorRef, true)}
        </p>
      );

    case 'bulletList': {
      const items = Array.isArray(node.content) ? node.content : [];
      return (
        <ul
          key={key}
          className="mt-3 list-disc space-y-1.5 pl-6 text-[15px] leading-relaxed text-[var(--text-primary)]"
        >
          {items.map((item, itemIdx) => {
            const isLastItem = isLastRootBlock && itemIdx === items.length - 1;
            const children = Array.isArray(item.content) ? item.content : [];
            return (
              <li key={`${key}-li-${itemIdx}`}>
                {children.map((child, childIdx) => {
                  const isLastChild = isLastItem && childIdx === children.length - 1;
                  if (child.type === 'bulletList' || child.type === 'orderedList') {
                    return renderBlockNode(child, childIdx, isLastChild, cursorMode, cursorRef);
                  }
                  return (
                    <span key={`${key}-li-${itemIdx}-c-${childIdx}`} className={childIdx > 0 ? 'mt-1 block' : undefined}>
                      {renderInlineNodes(child.content, `${key}-li-${itemIdx}-c-${childIdx}`, isLastChild, cursorMode, cursorRef)}
                    </span>
                  );
                })}
              </li>
            );
          })}
        </ul>
      );
    }

    case 'orderedList': {
      const items = Array.isArray(node.content) ? node.content : [];
      const start = typeof node.attrs?.start === 'number' ? node.attrs.start : undefined;
      return (
        <ol
          key={key}
          start={start}
          className="mt-3 list-decimal space-y-1.5 pl-6 text-[15px] leading-relaxed text-[var(--text-primary)]"
        >
          {items.map((item, itemIdx) => {
            const isLastItem = isLastRootBlock && itemIdx === items.length - 1;
            const children = Array.isArray(item.content) ? item.content : [];
            return (
              <li key={`${key}-ol-${itemIdx}`}>
                {children.map((child, childIdx) => {
                  const isLastChild = isLastItem && childIdx === children.length - 1;
                  if (child.type === 'bulletList' || child.type === 'orderedList') {
                    return renderBlockNode(child, childIdx, isLastChild, cursorMode, cursorRef);
                  }
                  return (
                    <span key={`${key}-ol-${itemIdx}-c-${childIdx}`} className={childIdx > 0 ? 'mt-1 block' : undefined}>
                      {renderInlineNodes(child.content, `${key}-ol-${itemIdx}-c-${childIdx}`, isLastChild, cursorMode, cursorRef)}
                    </span>
                  );
                })}
              </li>
            );
          })}
        </ol>
      );
    }

    case 'blockquote': {
      const inner = Array.isArray(node.content) ? node.content : [];
      return (
        <blockquote
          key={key}
          className="mt-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/65 px-4 py-3 text-sm leading-relaxed text-[var(--text-primary)]"
        >
          {inner.map((child, cIdx) => {
            const isLastInner = isLastRootBlock && cIdx === inner.length - 1;
            if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'codeBlock') {
              return renderBlockNode(child, cIdx, isLastInner, cursorMode, cursorRef);
            }
            return (
              <p key={`${key}-q-${cIdx}`} className={cIdx > 0 ? 'mt-2' : ''}>
                {renderInlineNodes(child.content, `${key}-q-${cIdx}`, isLastInner, cursorMode, cursorRef)}
              </p>
            );
          })}
        </blockquote>
      );
    }

    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      return (
        <div
          key={key}
          className="mt-4 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]"
        >
          {lang ? (
            <div className="border-b border-[var(--border-hairline)] px-3.5 py-1.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
              {lang}
            </div>
          ) : null}
          <pre className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-relaxed text-[var(--text-primary)]">
            <code>
              {renderInlineNodes(node.content, `${key}-code`, isLastRootBlock, cursorMode, cursorRef)}
            </code>
          </pre>
        </div>
      );
    }

    case 'horizontalRule':
      return (
        <div key={key} className="my-5 flex items-center gap-2">
          <hr className="flex-1 border-t border-[var(--border-hairline)]" />
          {isLastRootBlock ? <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} /> : null}
        </div>
      );

    case 'table': {
      const rows = Array.isArray(node.content) ? node.content : [];
      const headerRow = rows[0];
      const bodyRows = rows.slice(1);

      const cellHasContent = (cell: TiptapNode) =>
        (cell.content ?? []).some((p) => (p.content ?? []).length > 0);

      let lastActiveRowIdx = -1;
      let lastActiveCellIdx = -1;
      if (isLastRootBlock && cursorMode !== 'none' && cursorMode !== 'complete') {
        rows.forEach((r, rI) => {
          (r.content ?? []).forEach((c, cI) => {
            if (cellHasContent(c)) {
              lastActiveRowIdx = rI;
              lastActiveCellIdx = cI;
            }
          });
        });
      }

      return (
        <div
          key={key}
          className="mt-4 overflow-x-auto rounded-xl border border-[var(--border-hairline)]"
        >
          <table className="w-full border-collapse text-left text-sm">
            {headerRow ? (
              <thead className="bg-[var(--bg-subtle)]">
                <tr>
                  {(headerRow.content ?? []).map((cell, cIdx) => {
                    const para = cell.content?.[0];
                    const showCaret = lastActiveRowIdx === 0 && lastActiveCellIdx === cIdx;
                    return (
                      <th
                        key={`${key}-th-${cIdx}`}
                        className="border-b border-[var(--border-hairline)] px-3.5 py-2.5 font-semibold text-[var(--text-primary)]"
                      >
                        {renderInlineNodes(para?.content, `${key}-th-${cIdx}`, showCaret, cursorMode, cursorRef)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {bodyRows.map((row, rIdx) => {
                const absRowIdx = rIdx + 1;
                return (
                  <tr
                    key={`${key}-tr-${rIdx}`}
                    className="border-b border-[var(--border-hairline)] last:border-b-0"
                  >
                    {(row.content ?? []).map((cell, cIdx) => {
                      const para = cell.content?.[0];
                      const showCaret =
                        lastActiveRowIdx === absRowIdx && lastActiveCellIdx === cIdx;
                      return (
                        <td
                          key={`${key}-td-${rIdx}-${cIdx}`}
                          className="px-3.5 py-2.5 align-top text-[var(--text-primary)]"
                        >
                          {renderInlineNodes(
                            para?.content,
                            `${key}-td-${rIdx}-${cIdx}`,
                            showCaret,
                            cursorMode,
                            cursorRef
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    case 'image': {
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : 'Topic reference image';
      const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption : undefined;
      return (
        <Fragment key={key}>
          <SafeNoteImage src={src} alt={alt} caption={caption} />
          {isLastRootBlock ? <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} /> : null}
        </Fragment>
      );
    }

    default:
      return null;
  }
}

export function TiptapJsonViewer({
  doc,
  cursorMode = 'none',
  cursorRef,
  useDefaultFormatting = true,
}: TiptapJsonViewerProps) {
  const nodes = Array.isArray(doc?.content) ? doc.content : [];
  const typographyClass = useDefaultFormatting ? 'note-default-typography' : '';

  if (nodes.length === 0) {
    if (cursorMode !== 'none' && cursorMode !== 'complete') {
      return (
        <div
          className={`min-h-[16rem] text-[15px] leading-relaxed text-[var(--text-secondary)] ${typographyClass}`}
        >
          <TypewriterCaret mode={cursorMode} cursorRef={cursorRef} />
          <span className="ml-2 text-sm">
            Press Play or Space to begin typing this study note…
          </span>
        </div>
      );
    }
    return (
      <p className={`text-sm text-[var(--text-secondary)] ${typographyClass}`}>
        This note has no body blocks yet.
      </p>
    );
  }

  return (
    <article className={`max-w-none ${typographyClass}`}>
      {nodes.map((node, idx) =>
        renderBlockNode(
          node,
          idx,
          idx === nodes.length - 1,
          cursorMode,
          cursorRef
        )
      )}
    </article>
  );
}
