import { Fragment, useState } from 'react';
import type { TiptapDoc, TiptapNode } from '../shared/schemas';
import { isAllowedNoteImageUrl } from '../shared/tiptapSanitizer';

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
      <p className="mt-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-4 py-2.5 text-xs italic text-[var(--text-secondary)]">
        Reference figure: {caption}
      </p>
    ) : null;
  }

  return (
    <figure className="mt-4 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="mx-auto max-h-80 w-auto max-w-full rounded-lg object-contain"
      />
      {caption ? (
        <figcaption className="mt-2 text-center text-xs leading-relaxed text-[var(--text-secondary)]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

function renderInlineNodes(nodes: TiptapNode[] | undefined, keyPrefix: string) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;

  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (node.type === 'hardBreak') {
      return <br key={key} />;
    }

    const text = typeof node.text === 'string' ? node.text : '';
    const marks = Array.isArray(node.marks) ? node.marks : [];
    const isBold = marks.some((m) => m.type === 'bold');
    const isItalic = marks.some((m) => m.type === 'italic');
    const isUnderline = marks.some((m) => m.type === 'underline');

    let el: React.ReactNode = text;
    if (isBold) el = <strong>{el}</strong>;
    if (isItalic) el = <em>{el}</em>;
    if (isUnderline) el = <span className="underline underline-offset-2">{el}</span>;

    return <Fragment key={key}>{el}</Fragment>;
  });
}

function renderBlockNode(node: TiptapNode, idx: number) {
  const key = `block-${idx}`;

  switch (node.type) {
    case 'heading': {
      const level = Number(node.attrs?.level ?? 2);
      if (level === 1) {
        return (
          <h2
            key={key}
            className="mt-2 text-2xl font-bold tracking-tight text-[var(--text-primary)] first:mt-0"
          >
            {renderInlineNodes(node.content, key)}
          </h2>
        );
      }
      if (level === 3) {
        return (
          <h4
            key={key}
            className="mt-5 text-base font-semibold text-[var(--text-primary)]"
          >
            {renderInlineNodes(node.content, key)}
          </h4>
        );
      }
      return (
        <h3
          key={key}
          className="mt-7 border-b border-[var(--border-hairline)] pb-1.5 text-lg font-semibold text-[var(--text-primary)]"
        >
          {renderInlineNodes(node.content, key)}
        </h3>
      );
    }

    case 'paragraph':
      return (
        <p
          key={key}
          className="mt-3 text-[15px] leading-relaxed text-[var(--text-primary)]"
        >
          {renderInlineNodes(node.content, key)}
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
            const para = Array.isArray(item.content)
              ? item.content.find((c) => c.type === 'paragraph')
              : undefined;
            return (
              <li key={`${key}-li-${itemIdx}`}>
                {renderInlineNodes(para?.content, `${key}-li-${itemIdx}`)}
              </li>
            );
          })}
        </ul>
      );
    }

    case 'orderedList': {
      const items = Array.isArray(node.content) ? node.content : [];
      return (
        <ol
          key={key}
          className="mt-3 list-decimal space-y-1.5 pl-6 text-[15px] leading-relaxed text-[var(--text-primary)]"
        >
          {items.map((item, itemIdx) => {
            const para = Array.isArray(item.content)
              ? item.content.find((c) => c.type === 'paragraph')
              : undefined;
            return (
              <li key={`${key}-ol-${itemIdx}`}>
                {renderInlineNodes(para?.content, `${key}-ol-${itemIdx}`)}
              </li>
            );
          })}
        </ol>
      );
    }

    case 'blockquote': {
      const inner = Array.isArray(node.content) ? node.content : [];
      return (
        <div
          key={key}
          className="mt-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/65 px-4 py-3 text-sm leading-relaxed text-[var(--text-primary)]"
        >
          {inner.map((child, cIdx) => (
            <p key={`${key}-q-${cIdx}`} className={cIdx > 0 ? 'mt-2' : ''}>
              {renderInlineNodes(child.content, `${key}-q-${cIdx}`)}
            </p>
          ))}
        </div>
      );
    }

    case 'table': {
      const rows = Array.isArray(node.content) ? node.content : [];
      const headerRow = rows[0];
      const bodyRows = rows.slice(1);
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
                    return (
                      <th
                        key={`${key}-th-${cIdx}`}
                        className="border-b border-[var(--border-hairline)] px-3.5 py-2.5 font-semibold text-[var(--text-primary)]"
                      >
                        {renderInlineNodes(para?.content, `${key}-th-${cIdx}`)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {bodyRows.map((row, rIdx) => (
                <tr
                  key={`${key}-tr-${rIdx}`}
                  className="border-b border-[var(--border-hairline)] last:border-b-0"
                >
                  {(row.content ?? []).map((cell, cIdx) => {
                    const para = cell.content?.[0];
                    return (
                      <td
                        key={`${key}-td-${rIdx}-${cIdx}`}
                        className="px-3.5 py-2.5 align-top text-[var(--text-primary)]"
                      >
                        {renderInlineNodes(para?.content, `${key}-td-${rIdx}-${cIdx}`)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case 'image': {
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : 'Topic reference image';
      const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption : undefined;
      return <SafeNoteImage key={key} src={src} alt={alt} caption={caption} />;
    }

    default:
      return null;
  }
}

export function TiptapJsonViewer({ doc }: { doc: TiptapDoc }) {
  const nodes = Array.isArray(doc?.content) ? doc.content : [];
  if (nodes.length === 0) {
    return (
      <p className="text-sm text-[var(--text-secondary)]">
        This note has no body blocks yet.
      </p>
    );
  }

  return (
    <article className="max-w-none">
      {nodes.map((node, idx) => renderBlockNode(node, idx))}
    </article>
  );
}
