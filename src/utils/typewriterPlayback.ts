import type { TiptapDoc, TiptapNode } from '../shared/schemas';

export const BASE_CHARS_PER_SECOND = 28;
export const PLAYBACK_SPEED_PRESETS = [0.5, 1, 2, 5, 10] as const;
export const STEP_SECONDS = 3;

export interface TypewriterSliceResult {
  doc: TiptapDoc;
  totalChars: number;
  visibleChars: number;
  progressPercent: number;
  activeBlockType: string | null;
}

export interface CharStepInfo {
  char: string;
  blockType: string;
}

function isAtomicUnitNode(node: TiptapNode): boolean {
  return node.type === 'hardBreak' || node.type === 'horizontalRule' || node.type === 'image';
}

export function countNodeCharacters(node: TiptapNode): number {
  if (node.type === 'text') {
    return typeof node.text === 'string' ? node.text.length : 0;
  }
  if (isAtomicUnitNode(node)) {
    return 1;
  }
  if (!Array.isArray(node.content) || node.content.length === 0) {
    return 0;
  }
  let total = 0;
  for (const child of node.content) {
    total += countNodeCharacters(child);
  }
  return total;
}

export function countDocCharacters(doc: TiptapDoc | null | undefined): number {
  if (!doc || !Array.isArray(doc.content)) {
    return 0;
  }
  let total = 0;
  for (const node of doc.content) {
    total += countNodeCharacters(node);
  }
  return total;
}

function findCharAtOffsetInNodes(
  nodes: TiptapNode[],
  targetOffset: number,
  currentBlockType: string,
  cursor: { offset: number }
): CharStepInfo | null {
  for (const node of nodes) {
    if (node.type === 'text') {
      const text = typeof node.text === 'string' ? node.text : '';
      if (targetOffset < cursor.offset + text.length) {
        const localIdx = targetOffset - cursor.offset;
        return {
          char: text[localIdx] ?? '',
          blockType: currentBlockType,
        };
      }
      cursor.offset += text.length;
      continue;
    }

    if (isAtomicUnitNode(node)) {
      if (targetOffset === cursor.offset) {
        return {
          char: node.type === 'hardBreak' ? '\n' : ' ',
          blockType: node.type,
        };
      }
      cursor.offset += 1;
      continue;
    }

    if (Array.isArray(node.content) && node.content.length > 0) {
      const nextBlockType =
        node.type === 'heading' ||
        node.type === 'codeBlock' ||
        node.type === 'blockquote' ||
        node.type === 'paragraph' ||
        node.type === 'listItem'
          ? node.type
          : currentBlockType;
      const found = findCharAtOffsetInNodes(node.content, targetOffset, nextBlockType, cursor);
      if (found) return found;
    }
  }
  return null;
}

export function getCharacterAtOffset(
  doc: TiptapDoc | null | undefined,
  offset: number
): CharStepInfo | null {
  if (!doc || !Array.isArray(doc.content) || offset < 0) {
    return null;
  }
  return findCharAtOffsetInNodes(doc.content, offset, 'paragraph', { offset: 0 });
}

interface SliceState {
  remaining: number;
  activeBlockType: string | null;
}

function emptyCellClone(cell: TiptapNode): TiptapNode {
  return {
    type: cell.type,
    ...(cell.attrs ? { attrs: { ...cell.attrs } } : {}),
    content: [{ type: 'paragraph' }],
  };
}

function sliceTableNode(tableNode: TiptapNode, state: SliceState): TiptapNode | null {
  if (state.remaining <= 0) return null;
  const rows = Array.isArray(tableNode.content) ? tableNode.content : [];
  const slicedRows: TiptapNode[] = [];

  for (const row of rows) {
    if (state.remaining <= 0) break;
    const rowChars = countNodeCharacters(row);
    if (rowChars === 0) continue;

    const cells = Array.isArray(row.content) ? row.content : [];
    const slicedCells: TiptapNode[] = [];
    let rowStarted = false;

    for (const cell of cells) {
      if (state.remaining > 0) {
        const slicedCell = sliceNode(cell, state, 'table');
        if (slicedCell) {
          rowStarted = true;
          slicedCells.push(slicedCell);
        } else {
          slicedCells.push(emptyCellClone(cell));
        }
      } else {
        slicedCells.push(emptyCellClone(cell));
      }
    }

    if (rowStarted && slicedCells.length > 0) {
      slicedRows.push({
        ...row,
        content: slicedCells,
      });
    }
  }

  if (slicedRows.length === 0) return null;
  return {
    ...tableNode,
    content: slicedRows,
  };
}

function sliceNode(
  node: TiptapNode,
  state: SliceState,
  enclosingBlockType: string
): TiptapNode | null {
  if (state.remaining <= 0) {
    return null;
  }

  if (node.type === 'text') {
    const text = typeof node.text === 'string' ? node.text : '';
    if (text.length === 0) return null;

    if (state.remaining >= text.length) {
      state.remaining -= text.length;
      state.activeBlockType = enclosingBlockType;
      return node.marks ? { ...node, marks: [...node.marks] } : { ...node };
    }

    const partial = text.slice(0, state.remaining);
    state.remaining = 0;
    state.activeBlockType = enclosingBlockType;
    return {
      ...node,
      text: partial,
      ...(node.marks ? { marks: [...node.marks] } : {}),
    };
  }

  if (isAtomicUnitNode(node)) {
    state.remaining -= 1;
    state.activeBlockType = node.type;
    return {
      ...node,
      ...(node.attrs ? { attrs: { ...node.attrs } } : {}),
    };
  }

  if (node.type === 'table') {
    return sliceTableNode(node, state);
  }

  const children = Array.isArray(node.content) ? node.content : [];
  if (children.length === 0) {
    return null;
  }

  const nextBlockType =
    node.type === 'heading' ||
    node.type === 'codeBlock' ||
    node.type === 'blockquote' ||
    node.type === 'paragraph' ||
    node.type === 'listItem'
      ? node.type
      : enclosingBlockType;

  const slicedChildren: TiptapNode[] = [];
  for (const child of children) {
    if (state.remaining <= 0) break;
    const slicedChild = sliceNode(child, state, nextBlockType);
    if (slicedChild) {
      slicedChildren.push(slicedChild);
    }
  }

  if (slicedChildren.length === 0) {
    return null;
  }

  return {
    ...node,
    ...(node.attrs ? { attrs: { ...node.attrs } } : {}),
    content: slicedChildren,
  };
}

export function sliceTiptapDoc(
  doc: TiptapDoc | null | undefined,
  requestedVisibleChars: number
): TypewriterSliceResult {
  const safeDoc: TiptapDoc =
    doc && doc.type === 'doc' && Array.isArray(doc.content)
      ? doc
      : { type: 'doc', content: [] };

  const totalChars = countDocCharacters(safeDoc);
  const clamped = Math.max(0, Math.min(totalChars, Math.floor(requestedVisibleChars)));
  const progressPercent =
    totalChars === 0 ? 100 : Math.min(100, Math.max(0, Math.round((clamped / totalChars) * 100)));

  if (clamped === 0) {
    return {
      doc: { type: 'doc', content: [] },
      totalChars,
      visibleChars: 0,
      progressPercent: totalChars === 0 ? 100 : 0,
      activeBlockType: null,
    };
  }

  if (clamped >= totalChars) {
    return {
      doc: safeDoc,
      totalChars,
      visibleChars: totalChars,
      progressPercent: 100,
      activeBlockType: null,
    };
  }

  const state: SliceState = {
    remaining: clamped,
    activeBlockType: null,
  };

  const slicedContent: TiptapNode[] = [];
  for (const block of safeDoc.content) {
    if (state.remaining <= 0) break;
    const sliced = sliceNode(block, state, block.type);
    if (sliced) {
      slicedContent.push(sliced);
    }
  }

  return {
    doc: {
      type: 'doc',
      content: slicedContent,
    },
    totalChars,
    visibleChars: clamped,
    progressPercent,
    activeBlockType: state.activeBlockType,
  };
}

export function stepCharactersBySeconds(
  currentChars: number,
  totalChars: number,
  deltaSeconds: number,
  speedMultiplier: number,
  baseCps = BASE_CHARS_PER_SECOND
): number {
  const safeTotal = Math.max(0, Math.floor(totalChars));
  const safeCurrent = Math.max(0, Math.min(safeTotal, Math.floor(currentChars)));
  const safeSpeed = Math.max(0.1, speedMultiplier);
  const deltaChars = Math.round(deltaSeconds * baseCps * safeSpeed);
  return Math.max(0, Math.min(safeTotal, safeCurrent + deltaChars));
}

export function formatPlaybackTimeRemaining(
  remainingChars: number,
  speedMultiplier: number,
  baseCps = BASE_CHARS_PER_SECOND
): string {
  const safeRemaining = Math.max(0, remainingChars);
  if (safeRemaining === 0) return '0:00';
  const cps = Math.max(1, baseCps * Math.max(0.1, speedMultiplier));
  const seconds = Math.ceil(safeRemaining / cps);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
