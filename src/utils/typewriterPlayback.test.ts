import assert from 'node:assert/strict';
import test from 'node:test';
import type { TiptapDoc } from '../shared/schemas';
import {
  BASE_CHARS_PER_SECOND,
  countDocCharacters,
  formatPlaybackTimeRemaining,
  getCharacterAtOffset,
  sliceTiptapDoc,
  stepCharactersBySeconds,
} from './typewriterPlayback';

const SAMPLE_DOC: TiptapDoc = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Title' }], // 5 chars
    },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Alpha' }] }], // 5 chars
        },
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Beta' }] }], // 4 chars
        },
      ],
    },
    {
      type: 'blockquote',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Tip: ', marks: [{ type: 'bold' }] }, // 5 chars
            { type: 'text', text: 'Focus' }, // 5 chars
          ],
        },
      ],
    },
    {
      type: 'codeBlock',
      attrs: { language: 'ts' },
      content: [{ type: 'text', text: 'let x = 1;' }], // 10 chars
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }, // 1
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] }, // 1
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] }, // 1
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }] }, // 1
          ],
        },
      ],
    },
  ],
};

test('countDocCharacters counts headings, lists, callouts, code blocks, and tables accurately', () => {
  // 5 + 5 + 4 + 5 + 5 + 10 + 4 = 38
  assert.equal(countDocCharacters(SAMPLE_DOC), 38);
  assert.equal(countDocCharacters({ type: 'doc', content: [] }), 0);
});

test('sliceTiptapDoc returns empty content at 0 and full content at totalChars', () => {
  const start = sliceTiptapDoc(SAMPLE_DOC, 0);
  assert.equal(start.visibleChars, 0);
  assert.equal(start.progressPercent, 0);
  assert.equal(start.doc.content.length, 0);

  const end = sliceTiptapDoc(SAMPLE_DOC, 999);
  assert.equal(end.visibleChars, 38);
  assert.equal(end.progressPercent, 100);
  assert.equal(end.doc.content.length, 5);
});

test('sliceTiptapDoc reveals headings, bullet items, callouts, code blocks, and tables only when reached', () => {
  // 3 chars -> partial heading "Tit"
  const at3 = sliceTiptapDoc(SAMPLE_DOC, 3);
  assert.equal(at3.doc.content.length, 1);
  assert.equal(at3.doc.content[0].type, 'heading');
  assert.equal(at3.doc.content[0].content?.[0].text, 'Tit');
  assert.equal(at3.activeBlockType, 'heading');

  // 7 chars -> full heading (5) + first bullet item "Al" (2); second bullet item must NOT appear yet
  const at7 = sliceTiptapDoc(SAMPLE_DOC, 7);
  assert.equal(at7.doc.content.length, 2);
  assert.equal(at7.doc.content[1].type, 'bulletList');
  assert.equal(at7.doc.content[1].content?.length, 1);
  assert.equal(at7.doc.content[1].content?.[0].content?.[0].content?.[0].text, 'Al');

  // 16 chars -> heading (5) + bulletList (9) + blockquote "Ti" (2)
  const at16 = sliceTiptapDoc(SAMPLE_DOC, 16);
  assert.equal(at16.doc.content.length, 3);
  assert.equal(at16.doc.content[2].type, 'blockquote');
  assert.equal(at16.doc.content[2].content?.[0].content?.[0].text, 'Ti');
  assert.deepEqual(at16.doc.content[2].content?.[0].content?.[0].marks, [{ type: 'bold' }]);

  // 28 chars -> up to codeBlock "let " (4 chars into codeBlock)
  const at28 = sliceTiptapDoc(SAMPLE_DOC, 28);
  assert.equal(at28.doc.content.length, 4);
  assert.equal(at28.doc.content[3].type, 'codeBlock');
  assert.equal(at28.doc.content[3].attrs?.language, 'ts');
  assert.equal(at28.doc.content[3].content?.[0].text, 'let ');
  assert.equal(at28.activeBlockType, 'codeBlock');

  // 35 chars -> table started (1st row 1st cell 'A'), 2nd cell padded empty, 2nd row hidden
  const at35 = sliceTiptapDoc(SAMPLE_DOC, 35);
  assert.equal(at35.doc.content.length, 5);
  assert.equal(at35.doc.content[4].type, 'table');
  assert.equal(at35.doc.content[4].content?.length, 1);
  assert.equal(at35.doc.content[4].content?.[0].content?.length, 2);
});

test('stepCharactersBySeconds steps forward and backward by 3s scaled by speed and clamps cleanly', () => {
  const total = 1000;
  // 3s at 1x = 84 chars
  assert.equal(stepCharactersBySeconds(200, total, 3, 1), 200 + 3 * BASE_CHARS_PER_SECOND);
  // 3s at 2x = 168 chars
  assert.equal(stepCharactersBySeconds(200, total, 3, 2), 200 + 6 * BASE_CHARS_PER_SECOND);
  // Rewind clamps at 0
  assert.equal(stepCharactersBySeconds(20, total, -3, 1), 0);
  // Forward clamps at total
  assert.equal(stepCharactersBySeconds(980, total, 3, 1), 1000);
});

test('getCharacterAtOffset and formatPlaybackTimeRemaining return accurate metadata', () => {
  const ch = getCharacterAtOffset(SAMPLE_DOC, 24);
  assert.deepEqual(ch, { char: 'l', blockType: 'codeBlock' });
  assert.equal(formatPlaybackTimeRemaining(0, 1), '0:00');
  assert.equal(formatPlaybackTimeRemaining(56, 1), '0:02');
  assert.equal(formatPlaybackTimeRemaining(56, 2), '0:01');
});
