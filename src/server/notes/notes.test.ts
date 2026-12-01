import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import {
  collectAllSourceRefs,
  extractPlainTextFromTiptap,
  parseInlineMarkdownToTiptap,
  studyNoteToTiptapDoc,
} from '../../shared/noteFormat';
import type { StudyNote, TiptapDoc } from '../../shared/schemas';
import { isAllowedNoteImageUrl, sanitizeTiptapDoc } from '../../shared/tiptapSanitizer';
import { createApp } from '../app';
import {
  cleanModelName,
  getCandidateModels,
  GeminiUpstreamError,
  isTransientUpstreamError,
} from '../ai/geminiClient';
import {
  cleanWikimediaThumbnailUrl,
  MAX_TOPIC_IMAGES_PER_NOTE,
  selectBestWikipediaCandidate,
} from '../ai/imageResolver';
import {
  buildNotePromptForChunk,
  buildSystemInstruction,
  extractAndStripEmbeddedImageMarkers,
  generateStudyNoteWithGemini,
  normalizeChunkAndExtractHints,
  normalizeRawStudyNoteResponse,
} from '../ai/noteGenerator';
import { buildSourceChunks, DEFAULT_MAX_CHUNK_CHARS } from '../ai/sourceChunker';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevNotesRepository } from '../db/notesRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig } from '../env';
import { generateDocxBufferFromNote, sanitizeDocxFilename } from '../export/docxGenerator';
import {
  applyDefaultStudyNotesRules,
  DEFAULT_STUDY_NOTES_BOLD_KEYWORDS_RULE,
  DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE,
  DEFAULT_STUDY_NOTES_TABLES_STYLE,
  DEFAULT_STUDY_NOTES_TYPOGRAPHY_RULE,
} from '../formatting/builtinReferences';
import { parseDocumentBuffer } from '../parsers/documentParser';
import { encodeRawPixelsToPng } from '../parsers/embeddedImages';

const SAMPLE_STUDY_NOTE: StudyNote = {
  version: 1,
  title: 'Cellular Respiration Overview',
  subject: 'General Biology',
  sections: [
    {
      heading: 'Glycolysis',
      level: 1,
      blocks: [
        {
          type: 'definition',
          term: 'Glycolysis',
          explanation: 'Anaerobic breakdown of glucose into two pyruvate molecules in the cytosol.',
        },
        {
          type: 'bulletList',
          items: ['Net gain of 2 ATP', 'Produces 2 NADH'],
        },
        {
          type: 'table',
          headers: ['Stage', 'Location', 'Net ATP'],
          rows: [
            ['Glycolysis', 'Cytosol', '2'],
            ['Krebs Cycle', 'Mitochondrial matrix', '2'],
          ],
        },
      ],
      sourceRefs: [{ fileName: 'bio-slides.pptx', slide: 3 }],
    },
    {
      heading: 'Oxidative Phosphorylation',
      level: 2,
      blocks: [
        {
          type: 'numberedList',
          items: ['Electron transport chain creates proton gradient', 'ATP synthase drives ATP synthesis'],
        },
        {
          type: 'callout',
          label: 'Exam Tip',
          text: 'Oxygen acts as the final electron acceptor.',
        },
      ],
      sourceRefs: [{ fileName: 'bio-slides.pptx', slide: 7 }],
    },
  ],
  summary: 'Cellular respiration converts chemical energy from glucose into usable ATP.',
  reviewPoints: ['Remember where each pathway occurs.', 'Oxygen is required for the ETC.'],
};

test('buildSourceChunks splits large multi-segment material while preserving source identifiers', () => {
  const longPara = 'Photosynthesis converts light energy into chemical bonds. '.repeat(450); // ~26k chars
  const chunks = buildSourceChunks(
    [
      {
        fileName: 'lecture.pptx',
        text: longPara,
        segments: [
          { label: 'Slide 1', slideNumber: 1, text: longPara },
          { label: 'Slide 2', slideNumber: 2, text: longPara },
        ],
      },
    ],
    { maxCharsPerChunk: 30_000, maxTotalChars: 120_000 }
  );

  assert.equal(chunks.length, 2);
  assert.match(chunks[0].content, /\[Source: lecture\.pptx \| Slide 1\]/);
  assert.match(chunks[1].content, /\[Source: lecture\.pptx \| Slide 2\]/);

  assert.throws(
    () =>
      buildSourceChunks(
        [{ fileName: 'huge.txt', text: 'A'.repeat(20_000) }],
        { maxCharsPerChunk: 5_000, maxTotalChars: 10_000 }
      ),
    /exceeds the/i
  );
});

test('studyNoteToTiptapDoc and collectAllSourceRefs build valid ProseMirror JSON and deduplicated refs', () => {
  const doc = studyNoteToTiptapDoc(SAMPLE_STUDY_NOTE);
  assert.equal(doc.type, 'doc');
  assert.ok(doc.content.some((n) => n.type === 'heading' && n.attrs?.level === 1));
  assert.ok(doc.content.some((n) => n.type === 'table'));
  assert.ok(doc.content.some((n) => n.type === 'blockquote'));

  const plain = extractPlainTextFromTiptap(doc);
  assert.match(plain, /Cellular Respiration Overview/);
  assert.match(plain, /Glycolysis:/);
  assert.match(plain, /Mitochondrial matrix/);

  const refs = collectAllSourceRefs(SAMPLE_STUDY_NOTE);
  assert.equal(refs.length, 2);
  assert.equal(refs[0].slide, 3);
  assert.equal(refs[1].sectionHeading, 'Oxidative Phosphorylation');
});

test('normalizeRawStudyNoteResponse validates and normalizes mixed blocks', () => {
  const normalized = normalizeRawStudyNoteResponse(
    {
      title: 'Normalized Notes',
      sections: [
        {
          heading: 'Topic A',
          level: 2,
          blocks: [
            { type: 'paragraph', text: 'Core idea.' },
            { type: 'definition', term: 'Osmosis', explanation: 'Diffusion of water.' },
            { type: 'unknown_type', text: 'Fallback paragraph.' },
          ],
          sourceRefs: [{ fileName: 'handout.pdf', page: 4 }],
        },
      ],
    },
    'Fallback Title',
    new Set(['handout.pdf'])
  );

  assert.equal(normalized.sections[0].blocks.length, 3);
  assert.equal(normalized.sections[0].blocks[2].type, 'paragraph');
  assert.equal(normalized.sections[0].sourceRefs?.[0].page, 4);
});

test('generateDocxBufferFromNote creates a valid DOCX archive with document XML', async () => {
  const editorJson = studyNoteToTiptapDoc(SAMPLE_STUDY_NOTE);
  const buffer = await generateDocxBufferFromNote({
    title: SAMPLE_STUDY_NOTE.title,
    editorJson,
    studyNote: SAMPLE_STUDY_NOTE,
    groupName: 'Biology',
    formattingProfileName: 'Default Study Notes',
    sourceRefs: collectAllSourceRefs(SAMPLE_STUDY_NOTE),
    translatedToEnglish: true,
  });

  assert.ok(buffer.length > 500);
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);

  const zip = await JSZip.loadAsync(buffer);
  const docXml = await zip.file('word/document.xml')?.async('string');
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  assert.ok(docXml);
  assert.match(docXml, /Cellular Respiration Overview/);
  assert.match(docXml, /Glycolysis/);
  assert.match(docXml, /bio-slides\.pptx/);
  // Default Study Notes strict typography: Century Gothic + 14pt (28) headers + 12pt (24) terms + 11pt (22) descriptions
  assert.match(docXml, /Century Gothic/);
  assert.match(docXml, /w:sz w:val="28"/);
  assert.match(docXml, /w:sz w:val="24"/);
  assert.match(docXml, /w:sz w:val="22"/);
  if (stylesXml) {
    assert.match(stylesXml, /Century Gothic/);
  }
  assert.equal(sanitizeDocxFilename('Bio: Cell/Notes?'), 'Bio-Cell-Notes.docx');
});

test('Phase 4 end-to-end: generation, DOCX export, idempotent replay, 6/day atomic quota, race, and two-user isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-phase4-'));
  let generateCallCount = 0;
  let failNextGeneration = false;

  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    DAILY_NOTE_QUOTA: '6',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) => {
        generateCallCount += 1;
        if (failNextGeneration) {
          failNextGeneration = false;
          throw new GeminiUpstreamError('Simulated upstream failure.', 502);
        }
        return {
          ...SAMPLE_STUDY_NOTE,
          title: input.title,
          summary: input.translateToEnglish
            ? 'Translated summary preserving term: good (galing).'
            : SAMPLE_STUDY_NOTE.summary,
        };
      },
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function registerAndGetCookie(username: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username,
        password: 'StudyPassword1!',
        confirmPassword: 'StudyPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(res.status, 201);
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookie);
    return cookie;
  }

  async function uploadTextFile(cookie: string, fileName: string, content: string): Promise<string> {
    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookie,
      },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName,
        mimeType: 'text/plain',
        sizeBytes: Buffer.byteLength(content),
      }),
    });
    assert.equal(intentRes.status, 201);
    const intentData = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };

    const putRes = await fetch(`${baseUrl}${intentData.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain',
        'X-Requested-With': 'FolioNote',
        Cookie: cookie,
      },
      body: content,
    });
    assert.equal(putRes.status, 200);
    return intentData.upload.id;
  }

  try {
    const cookieA = await registerAndGetCookie('student_alpha');
    const cookieB = await registerAndGetCookie('student_beta');
    const uploadA = await uploadTextFile(
      cookieA,
      'biology-ch1.txt',
      'Glycolysis splits glucose into pyruvate in the cytosol.'
    );

    // 1. Failed generation releases quota slot
    failNextGeneration = true;
    const failRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Failed Attempt',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        idempotencyKey: 'key_fail_attempt_1',
        sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'Glycolysis text' }],
      }),
    });
    assert.equal(failRes.status, 502);

    const dashAfterFail = await (
      await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookieA } })
    ).json() as { quota: { usedToday: number } };
    assert.equal(dashAfterFail.quota.usedToday, 0);

    // 2. First successful generation with new group + bilingual translation
    const gen1Res = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Bio Lecture 1',
        formattingProfileId: 'default-study-notes',
        newGroupName: 'Biology',
        translateToEnglish: true,
        idempotencyKey: 'key_success_001',
        sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'Glycolysis text' }],
      }),
    });
    assert.equal(gen1Res.status, 201);
    const gen1Data = (await gen1Res.json()) as {
      note: { id: string; groupName: string; docxExportStatus: string; translatedToEnglish: boolean };
      quota: { usedToday: number; remaining: number };
      replayed: boolean;
    };
    assert.equal(gen1Data.replayed, false);
    assert.equal(gen1Data.note.groupName, 'Biology');
    assert.equal(gen1Data.note.docxExportStatus, 'ready');
    assert.equal(gen1Data.note.translatedToEnglish, true);
    assert.equal(gen1Data.quota.usedToday, 1);
    assert.equal(gen1Data.quota.remaining, 5);

    const callsBeforeReplay = generateCallCount;

    // 3. Idempotent retry must replay existing note without consuming quota or calling Gemini
    const replayRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Bio Lecture 1',
        formattingProfileId: 'default-study-notes',
        newGroupName: 'Biology',
        translateToEnglish: true,
        idempotencyKey: 'key_success_001',
        sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'Glycolysis text' }],
      }),
    });
    assert.equal(replayRes.status, 200);
    const replayData = (await replayRes.json()) as { note: { id: string }; replayed: boolean; quota: { usedToday: number } };
    assert.equal(replayData.replayed, true);
    assert.equal(replayData.note.id, gen1Data.note.id);
    assert.equal(replayData.quota.usedToday, 1);
    assert.equal(generateCallCount, callsBeforeReplay);

    // 4. Download DOCX works for owner
    const docxRes = await fetch(`${baseUrl}/api/notes/${gen1Data.note.id}/docx`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(docxRes.status, 200);
    assert.match(docxRes.headers.get('content-disposition') ?? '', /Bio-Lecture-1\.docx/);
    const docxBuf = Buffer.from(await docxRes.arrayBuffer());
    assert.equal(docxBuf[0], 0x50);
    assert.equal(docxBuf[1], 0x4b);

    // 5. Two-user isolation: User B blocked from reading, downloading, exporting, or reusing User A's upload
    assert.equal(
      (await fetch(`${baseUrl}/api/notes/${gen1Data.note.id}`, { headers: { Cookie: cookieB } })).status,
      404
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/notes/${gen1Data.note.id}/docx`, { headers: { Cookie: cookieB } })).status,
      404
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/notes/${gen1Data.note.id}/export-docx`, {
          method: 'POST',
          headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieB },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/notes/generate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'FolioNote',
            Cookie: cookieB,
          },
          body: JSON.stringify({
            title: 'Stolen Upload',
            formattingProfileId: 'default-study-notes',
            translateToEnglish: false,
            idempotencyKey: 'key_user_b_steal',
            sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'stolen' }],
          }),
        })
      ).status,
      403
    );

    // 6. Generate 4 more notes (bringing total to 5 / 6), then race 2 concurrent requests for the 6th slot
    for (let i = 2; i <= 5; i += 1) {
      const r = await fetch(`${baseUrl}/api/notes/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FolioNote',
          Cookie: cookieA,
        },
        body: JSON.stringify({
          title: `Bio Lecture ${i}`,
          formattingProfileId: 'default-study-notes',
          translateToEnglish: false,
          idempotencyKey: `key_success_00${i}`,
          sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: `Content ${i}` }],
        }),
      });
      assert.equal(r.status, 201);
    }

    const [race1, race2] = await Promise.all([
      fetch(`${baseUrl}/api/notes/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FolioNote',
          Cookie: cookieA,
        },
        body: JSON.stringify({
          title: 'Bio Lecture 6A',
          formattingProfileId: 'default-study-notes',
          translateToEnglish: false,
          idempotencyKey: 'key_race_6a',
          sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'Content 6A' }],
        }),
      }),
      fetch(`${baseUrl}/api/notes/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FolioNote',
          Cookie: cookieA,
        },
        body: JSON.stringify({
          title: 'Bio Lecture 6B',
          formattingProfileId: 'default-study-notes',
          translateToEnglish: false,
          idempotencyKey: 'key_race_6b',
          sources: [{ uploadId: uploadA, fileName: 'biology-ch1.txt', text: 'Content 6B' }],
        }),
      }),
    ]);

    const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [201, 429]);

    const finalDash = (await (
      await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookieA } })
    ).json()) as {
      quota: { usedToday: number; remaining: number };
      totalNotes: number;
      recentNotes: unknown[];
      topGroups: Array<{ name: string; noteCount: number }>;
    };

    assert.equal(finalDash.quota.usedToday, 6);
    assert.equal(finalDash.quota.remaining, 0);
    assert.equal(finalDash.totalNotes, 6);
    assert.equal(finalDash.recentNotes.length, 3);
    assert.equal(finalDash.topGroups[0].name, 'Biology');
    assert.equal(finalDash.topGroups[0].noteCount, 1);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizeTiptapDoc strips disallowed nodes, marks, and attributes while preserving valid study structures', () => {
  const dirty = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 5, textAlign: 'center', onclick: 'alert(1)' },
        content: [
          {
            type: 'text',
            text: 'Aligned Heading',
            marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'javascript:alert(1)' } }],
          },
        ],
      },
      { type: 'script', content: [{ type: 'text', text: 'malicious()' }] },
      { type: 'image', attrs: { src: 'https://evil.example/x.png' } },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', style: 'color:red' },
        content: [
          { type: 'text', text: 'Kept paragraph', marks: [{ type: 'underline' }, { type: 'italic' }] },
        ],
      },
      { type: 'horizontalRule' },
    ],
  };

  const clean = sanitizeTiptapDoc(dirty);
  assert.equal(clean.content.length, 3);
  assert.equal(clean.content[0].type, 'heading');
  assert.deepEqual(clean.content[0].attrs, { level: 2, textAlign: 'center' });
  assert.deepEqual(clean.content[0].content?.[0].marks, [{ type: 'bold' }]);
  assert.equal(clean.content[1].type, 'paragraph');
  assert.deepEqual(clean.content[1].attrs, { textAlign: 'justify' });
  assert.equal(clean.content[2].type, 'horizontalRule');
});

test('generateDocxBufferFromNote renders aligned paragraphs, horizontal rules, and edited tables', async () => {
  const editedDoc: TiptapDoc = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, textAlign: 'center' },
        content: [{ type: 'text', text: 'Edited Study Sheet' }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'right' },
        content: [{ type: 'text', text: 'Right-aligned summary note', marks: [{ type: 'underline' }] }],
      },
      { type: 'horizontalRule' },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Concept' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Meaning' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ATP' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cellular energy currency' }] }] },
            ],
          },
        ],
      },
    ],
  };

  const buf = await generateDocxBufferFromNote({
    title: 'Edited Study Sheet',
    editorJson: editedDoc,
    formattingProfileName: 'Default Study Notes',
  });
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file('word/document.xml')?.async('string');
  assert.ok(docXml);
  assert.match(docXml, /Edited Study Sheet/);
  assert.match(docXml, /Right-aligned summary note/);
  assert.match(docXml, /Cellular energy currency/);
  assert.match(docXml, /w:jc w:val="center"/);
  assert.match(docXml, /w:jc w:val="right"/);
});

test('Phase 5 end-to-end: editor save + DOCX sync, 409 conflict, group rename/delete, bulk move/delete, and user isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-phase5-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'workspace'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    DAILY_NOTE_QUOTA: '6',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) => ({
        ...SAMPLE_STUDY_NOTE,
        title: input.title,
      }),
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function registerAndGetCookie(username: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username,
        password: 'StudyPassword1!',
        confirmPassword: 'StudyPassword1!',
        theme: 'light',
      }),
    });
    assert.equal(res.status, 201);
    return res.headers.get('set-cookie')?.split(';')[0] ?? '';
  }

  async function uploadTextFile(cookie: string, fileName: string, content: string): Promise<string> {
    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookie,
      },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName,
        mimeType: 'text/plain',
        sizeBytes: Buffer.byteLength(content),
      }),
    });
    assert.equal(intentRes.status, 201);
    const intentData = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };
    const putRes = await fetch(`${baseUrl}${intentData.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain',
        'X-Requested-With': 'FolioNote',
        Cookie: cookie,
      },
      body: content,
    });
    assert.equal(putRes.status, 200);
    return intentData.upload.id;
  }

  try {
    const cookieA = await registerAndGetCookie('editor_alpha');
    const cookieB = await registerAndGetCookie('editor_beta');
    const uploadA = await uploadTextFile(cookieA, 'chem.txt', 'Covalent bonds share electron pairs.');

    // Create two notes for User A (one in Science, one Ungrouped)
    const note1Res = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Chemistry Notes 1',
        formattingProfileId: 'default-study-notes',
        newGroupName: 'Science',
        translateToEnglish: false,
        idempotencyKey: 'p5_note_1',
        sources: [{ uploadId: uploadA, fileName: 'chem.txt', text: 'Covalent bonds share electron pairs.' }],
      }),
    });
    assert.equal(note1Res.status, 201);
    const note1 = ((await note1Res.json()) as { note: { id: string; groupId: string; revision: number; docxStoragePath: string } }).note;
    assert.equal(note1.revision, 1);
    const rev1StorageFile = path.join(tmpDir, 'notes', 'storage', 'note-exports', note1.docxStoragePath);
    assert.ok(fs.existsSync(rev1StorageFile));

    const note2Res = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Chemistry Notes 2',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        idempotencyKey: 'p5_note_2',
        sources: [{ uploadId: uploadA, fileName: 'chem.txt', text: 'Ionic bonds transfer electrons.' }],
      }),
    });
    assert.equal(note2Res.status, 201);
    const note2 = ((await note2Res.json()) as { note: { id: string } }).note;

    // 1. Edit note1 cleanly (revision 1 -> 2), verify DOCX regenerates and stale rev-1 file is deleted
    const updatedDoc: TiptapDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Updated Chem Heading' }] },
        {
          type: 'paragraph',
          attrs: { textAlign: 'center' },
          content: [{ type: 'text', text: 'Edited body phrase in rev 2', marks: [{ type: 'bold' }] }],
        },
      ],
    };

    const patchRes = await fetch(`${baseUrl}/api/notes/${note1.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Chemistry Notes 1 Revised',
        editorJson: updatedDoc,
        expectedRevision: 1,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchedNote = ((await patchRes.json()) as {
      note: { id: string; title: string; revision: number; docxStoragePath: string; docxExportStatus: string };
    }).note;
    assert.equal(patchedNote.revision, 2);
    assert.equal(patchedNote.title, 'Chemistry Notes 1 Revised');
    assert.equal(patchedNote.docxExportStatus, 'ready');
    assert.match(patchedNote.docxStoragePath, /rev-2\.docx$/);
    assert.equal(fs.existsSync(rev1StorageFile), false);

    // Downloaded DOCX must contain the newly saved edited content
    const docxRes = await fetch(`${baseUrl}/api/notes/${note1.id}/docx?rev=2`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(docxRes.status, 200);
    const zip = await JSZip.loadAsync(Buffer.from(await docxRes.arrayBuffer()));
    const docXml = await zip.file('word/document.xml')?.async('string');
    assert.ok(docXml);
    assert.match(docXml, /Edited body phrase in rev 2/);

    // 2. Stale expectedRevision returns 409 Conflict with currentNote without overwriting rev 2
    const conflictRes = await fetch(`${baseUrl}/api/notes/${note1.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        title: 'Stale Overwrite Attempt',
        expectedRevision: 1,
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictData = (await conflictRes.json()) as { currentNote: { revision: number; title: string } };
    assert.equal(conflictData.currentNote.revision, 2);
    assert.equal(conflictData.currentNote.title, 'Chemistry Notes 1 Revised');

    // 3. Group rename, duplicate name 409, and delete keeping notes intact as Ungrouped
    const groupBRes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({ name: 'Physics' }),
    });
    assert.equal(groupBRes.status, 201);
    const groupBId = ((await groupBRes.json()) as { group: { id: string } }).group.id;

    // Duplicate conflict on rename
    const dupRenameRes = await fetch(`${baseUrl}/api/groups/${note1.groupId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({ name: 'physics' }),
    });
    assert.equal(dupRenameRes.status, 409);

    // Valid rename
    const renameRes = await fetch(`${baseUrl}/api/groups/${note1.groupId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({ name: 'Organic Chemistry' }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal(((await renameRes.json()) as { group: { name: string } }).group.name, 'Organic Chemistry');

    // Bulk move both notes into Physics
    const bulkMoveRes = await fetch(`${baseUrl}/api/notes/bulk-move`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({ noteIds: [note1.id, note2.id], groupId: groupBId }),
    });
    assert.equal(bulkMoveRes.status, 200);
    assert.equal(((await bulkMoveRes.json()) as { updatedCount: number }).updatedCount, 2);

    // Delete Physics group -> notes must remain intact and become Ungrouped (groupId === null)
    const deleteGroupRes = await fetch(`${baseUrl}/api/groups/${groupBId}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieA },
    });
    assert.equal(deleteGroupRes.status, 200);

    const note1AfterGroupDel = (await (
      await fetch(`${baseUrl}/api/notes/${note1.id}`, { headers: { Cookie: cookieA } })
    ).json()) as { note: { groupId: string | null; groupName: string | null } };
    assert.equal(note1AfterGroupDel.note.groupId, null);
    assert.equal(note1AfterGroupDel.note.groupName, null);

    // 4. Two-user isolation: User B cannot patch, delete, rename group, or bulk-delete User A's notes
    assert.equal(
      (
        await fetch(`${baseUrl}/api/notes/${note1.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'FolioNote',
            Cookie: cookieB,
          },
          body: JSON.stringify({ title: 'Hacked', expectedRevision: 2 }),
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/notes/${note1.id}`, {
          method: 'DELETE',
          headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieB },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/groups/${note1.groupId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'FolioNote',
            Cookie: cookieB,
          },
          body: JSON.stringify({ name: 'Hijacked' }),
        })
      ).status,
      404
    );
    const bulkDelByB = await fetch(`${baseUrl}/api/notes/bulk-delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieB,
      },
      body: JSON.stringify({ noteIds: [note1.id, note2.id] }),
    });
    assert.equal(bulkDelByB.status, 200);
    assert.equal(((await bulkDelByB.json()) as { deletedCount: number }).deletedCount, 0);

    // 5. User A deletes note2 via single DELETE and note1 via bulk-delete
    const singleDelRes = await fetch(`${baseUrl}/api/notes/${note2.id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieA },
    });
    assert.equal(singleDelRes.status, 200);

    const bulkDelRes = await fetch(`${baseUrl}/api/notes/bulk-delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({ noteIds: [note1.id] }),
    });
    assert.equal(bulkDelRes.status, 200);
    assert.equal(((await bulkDelRes.json()) as { deletedCount: number }).deletedCount, 1);

    const rev2StorageFile = path.join(tmpDir, 'notes', 'storage', 'note-exports', patchedNote.docxStoragePath);
    assert.equal(fs.existsSync(rev2StorageFile), false);
    assert.equal(
      (await fetch(`${baseUrl}/api/notes/${note1.id}`, { headers: { Cookie: cookieA } })).status,
      404
    );
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('imageResolver and sanitizer strictly enforce Wikimedia allowlist and topic relevance', () => {
  assert.equal(
    isAllowedNoteImageUrl(
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/78/250_mL_Erlenmeyer_flask.jpg/960px-250_mL_Erlenmeyer_flask.jpg'
    ),
    true
  );
  assert.equal(isAllowedNoteImageUrl('http://upload.wikimedia.org/a.png'), false);
  assert.equal(isAllowedNoteImageUrl('https://evil.example.com/photo.jpg'), false);
  assert.equal(isAllowedNoteImageUrl('javascript:alert(1)'), false);

  const cleaned = cleanWikimediaThumbnailUrl(
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3b/Animal_mitochondrion_diagram_en.svg/960px-Animal_mitochondrion_diagram_en.svg.png?utm_source=en.wikipedia.org&utm_campaign=api'
  );
  assert.equal(
    cleaned,
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3b/Animal_mitochondrion_diagram_en.svg/960px-Animal_mitochondrion_diagram_en.svg.png'
  );

  // Ranks exact item above X-Files episode and inventor portrait
  const selected = selectBestWikipediaCandidate('Erlenmeyer flask', [
    {
      index: 3,
      title: 'Emil Erlenmeyer',
      description: 'German chemist (1825–1909)',
      pageimage: 'Richard_August_Carl_Emil_Erlenmeyer-1.jpeg',
      thumbnail: {
        source: 'https://upload.wikimedia.org/wikipedia/commons/0/09/Richard_August_Carl_Emil_Erlenmeyer-1.jpeg',
        width: 398,
        height: 529,
      },
    },
    {
      index: 2,
      title: 'The Erlenmeyer Flask',
      description: '24th episode of the 1st season of The X-Files',
      pageimage: 'X_files.jpg',
      thumbnail: {
        source: 'https://upload.wikimedia.org/wikipedia/commons/1/11/X_files.jpg',
        width: 500,
        height: 400,
      },
    },
    {
      index: 1,
      title: 'Erlenmeyer flask',
      description: 'Laboratory flask with a flat bottom',
      pageimage: '250_mL_Erlenmeyer_flask.jpg',
      thumbnail: {
        source:
          'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/78/250_mL_Erlenmeyer_flask.jpg/960px-250_mL_Erlenmeyer_flask.jpg?utm_source=en.wikipedia.org',
        width: 800,
        height: 1187,
      },
    },
  ]);
  assert.ok(selected);
  assert.equal(selected.title, 'Erlenmeyer flask');
  assert.equal(
    selected.imageUrl,
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/78/250_mL_Erlenmeyer_flask.jpg/960px-250_mL_Erlenmeyer_flask.jpg'
  );

  // Sanitizer keeps allowlisted image node and strips untrusted hosts
  const sanitized = sanitizeTiptapDoc({
    type: 'doc',
    content: [
      {
        type: 'image',
        attrs: {
          src: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/78/250_mL_Erlenmeyer_flask.jpg/960px-250_mL_Erlenmeyer_flask.jpg',
          alt: 'Erlenmeyer flask',
          caption: 'Conical laboratory flask with flat base',
        },
      },
      {
        type: 'image',
        attrs: {
          src: 'https://untrusted.example.com/tracker.png',
          alt: 'Untrusted',
        },
      },
    ],
  });
  assert.equal(sanitized.content.length, 1);
  assert.equal(sanitized.content[0].type, 'image');
  assert.equal(sanitized.content[0].attrs?.alt, 'Erlenmeyer flask');
});

test('POST /api/notes/generate forwards includeImages toggle and persists allowlisted image nodes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-img-toggle-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  let seenIncludeImages: boolean | undefined;
  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) => {
        seenIncludeImages = input.includeImages;
        return {
          version: 1,
          title: input.title,
          subject: 'Chemistry Lab',
          sections: [
            {
              heading: 'Glassware',
              level: 1,
              blocks: [
                { type: 'paragraph', text: 'An Erlenmeyer flask is used for swirling solutions.' },
                ...(input.includeImages
                  ? [
                      {
                        type: 'image' as const,
                        src: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/78/250_mL_Erlenmeyer_flask.jpg/960px-250_mL_Erlenmeyer_flask.jpg',
                        alt: 'Erlenmeyer flask',
                        caption: '250 mL Erlenmeyer flask',
                      },
                    ]
                  : []),
              ],
            },
          ],
        };
      },
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'img_tester',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        theme: 'light',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') ?? '').split(';')[0];

    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName: 'lab.txt',
        mimeType: 'text/plain',
        sizeBytes: 32,
      }),
    });
    const intent = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };
    await fetch(`${baseUrl}${intent.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: 'Erlenmeyer flask titration lab.',
    });

    const genRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        title: 'Lab Glassware',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        includeImages: true,
        idempotencyKey: 'img_toggle_key_1',
        sources: [{ uploadId: intent.upload.id, fileName: 'lab.txt', text: 'Erlenmeyer flask titration lab.' }],
      }),
    });
    assert.equal(genRes.status, 201);
    assert.equal(seenIncludeImages, true);
    const data = (await genRes.json()) as { note: { editorJson: TiptapDoc } };
    assert.ok(data.note.editorJson.content.some((node) => node.type === 'image'));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseInlineMarkdownToTiptap and studyNoteToTiptapDoc convert **bold** memorization keywords safely', () => {
  const inline = parseInlineMarkdownToTiptap(
    'Anaerobic **breakdown** of **glucose** yields 2 * 1 = 2 **pyruvate** (unclosed **safe'
  );
  const boldTexts = inline
    .filter((n) => n.marks?.some((m) => m.type === 'bold'))
    .map((n) => n.text);
  assert.deepEqual(boldTexts, ['breakdown', 'glucose', 'pyruvate']);
  assert.ok(inline.some((n) => !n.marks && n.text?.includes('2 * 1 = 2')));
  assert.ok(inline.some((n) => !n.marks && n.text?.includes('**safe')));

  const noteWithKeywords: StudyNote = {
    version: 1,
    title: 'Cell Energetics',
    subject: 'Biology',
    sections: [
      {
        heading: '**Core Pathways**',
        level: 1,
        blocks: [
          {
            type: 'definition',
            term: '**ATP Synthase**',
            explanation:
              'Enzyme complex that uses a **proton gradient** across the **inner mitochondrial membrane** to synthesize **ATP**.',
          },
          {
            type: 'bulletList',
            items: ['Requires **oxygen** as the **final electron acceptor**'],
          },
        ],
      },
    ],
    summary: 'Cellular energy relies on **chemiosmosis**.',
    reviewPoints: ['Memorize **ATP Synthase** location'],
  };

  const doc = studyNoteToTiptapDoc(noteWithKeywords);
  const sectionHeading = doc.content.find((n) => n.type === 'heading' && n.attrs?.level === 2);
  assert.equal(sectionHeading?.content?.[0]?.text, 'Core Pathways');

  const defPara = doc.content.find(
    (n) => n.type === 'paragraph' && n.content?.[0]?.text === 'ATP Synthase: '
  );
  assert.ok(defPara);
  assert.deepEqual(defPara.content?.[0]?.marks, [{ type: 'bold' }]);
  const defBoldKeywords = (defPara.content ?? [])
    .slice(1)
    .filter((n) => n.marks?.some((m) => m.type === 'bold'))
    .map((n) => n.text);
  assert.deepEqual(defBoldKeywords, [
    'proton gradient',
    'inner mitochondrial membrane',
    'ATP',
  ]);
  assert.equal(extractPlainTextFromTiptap(doc).includes('**'), false);
});

test('Default Study Notes enforces exhaustive terms, bold keywords, and 11pt bold DOCX keyword runs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-default-rules-'));
  try {
    const wsRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
    const builtin = await wsRepo.getBuiltinFormattingProfile();
    assert.ok(builtin.profileJson.formattingRules.includes(DEFAULT_STUDY_NOTES_TYPOGRAPHY_RULE));
    assert.ok(builtin.profileJson.formattingRules.includes(DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE));
    assert.ok(builtin.profileJson.formattingRules.includes(DEFAULT_STUDY_NOTES_BOLD_KEYWORDS_RULE));

    const sysDefault = buildSystemInstruction({
      formattingProfile: builtin.profileJson,
      translateToEnglish: false,
      includeImages: false,
    });
    assert.match(sysDefault, /EXHAUSTIVE TERM COVERAGE RULE/i);
    assert.match(sysDefault, /EVERY SINGLE term/i);
    assert.match(sysDefault, /STRICT BOLDED KEYWORDS RULE/i);
    assert.match(sysDefault, /\*\*double asterisks\*\*/i);

    const sysCustom = buildSystemInstruction({
      formattingProfile: { ...builtin.profileJson, name: 'Cornell Custom' },
      translateToEnglish: false,
      includeImages: false,
    });
    assert.doesNotMatch(sysCustom, /DEFAULT TYPOGRAPHY STRUCTURE RULE/);

    const boldKeywordNote: StudyNote = {
      version: 1,
      title: 'Membrane Transport',
      sections: [
        {
          heading: 'Passive Transport',
          level: 1,
          blocks: [
            {
              type: 'definition',
              term: 'Osmosis',
              explanation: 'Movement of **water molecules** across a **selectively permeable membrane**.',
            },
          ],
        },
      ],
    };

    const editorJson = studyNoteToTiptapDoc(boldKeywordNote);
    const docxBuffer = await generateDocxBufferFromNote({
      title: boldKeywordNote.title,
      editorJson,
      formattingProfileName: 'Default Study Notes',
    });

    const zip = await JSZip.loadAsync(docxBuffer);
    const docXml = await zip.file('word/document.xml')?.async('string');
    assert.ok(docXml);
    // Term "Osmosis: " stays 12pt (24 half-points) and bold; keyword "water molecules" is 11pt (22 half-points) and bold
    assert.match(docXml, /w:sz w:val="24"[^>]*\/>.*?Osmosis:/s);
    assert.match(docXml, /<w:b\/>.*?w:sz w:val="22".*?water molecules/s);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Lossless coverage rules, table normalization, DOCX w:sdt extraction, and chunking defaults', async () => {
  assert.ok(DEFAULT_MAX_CHUNK_CHARS <= 14_000);

  // applyDefaultStudyNotesRules ensures "Not used" / "Unverified" never instructs Gemini to drop tables
  const patchedProfile = applyDefaultStudyNotesRules({
    name: 'Some Imported Profile',
    headingHierarchy: ['H1', 'H2'],
    organization: 'Compact outline',
    definitions: 'Short terms only',
    lists: ['bulleted'],
    examples: false,
    tables: 'Not used',
    summarySection: true,
    tone: 'Academic',
    formattingRules: ['Keep lists brief'],
  });
  assert.equal(patchedProfile.examples, true);
  assert.equal(patchedProfile.tables, DEFAULT_STUDY_NOTES_TABLES_STYLE);

  const sysPrompt = buildSystemInstruction({
    formattingProfile: patchedProfile,
    translateToEnglish: false,
    includeImages: false,
    customInstructions: 'Keep SWOT matrix intact and add a mnemonic.',
  });
  assert.match(sysPrompt, /MANDATORY LOSSLESS COVERAGE RULE/i);
  assert.match(sysPrompt, /TABLE & LIST RETENTION RULE/i);
  assert.match(sysPrompt, /NEVER output a bare list of term or category names/i);
  assert.match(sysPrompt, /CUSTOM USER INSTRUCTIONS RULE/i);

  const chunkPrompt = buildNotePromptForChunk({
    title: 'Lesson 8: Factors Towards Career Planning',
    formattingProfile: patchedProfile,
    customInstructions: 'Include all tables IV and V verbatim with bold key terms.',
    chunk: {
      chunkIndex: 1,
      totalChunks: 2,
      content: 'IV. Available Opportunities and Possible Challenges\n| Opportunity | Challenge |\n| --- | --- |\n| Scholarships | Tuition |',
    },
  });
  assert.match(chunkPrompt, /<custom_instructions>/);
  assert.match(chunkPrompt, /Include all tables IV and V verbatim/);
  assert.match(chunkPrompt, /Cover 100% of every section, subsection, table, row, list, example/i);

  // normalizeRawStudyNoteResponse handles definition text fallback and bolded table cells
  const normalized = normalizeRawStudyNoteResponse(
    {
      title: 'Lesson 8',
      sections: [
        {
          heading: 'II. Factors That Influence Career Planning',
          level: 1,
          blocks: [
            {
              type: 'definition',
              term: 'Interests',
              text: 'Activities or subjects you **enjoy** (e.g. music, science, sports).',
            },
          ],
        },
        {
          heading: 'IV. Available Opportunities and Possible Challenges',
          level: 1,
          blocks: [
            {
              type: 'table',
              headers: ['Opportunities', 'Possible Challenges'],
              rows: [
                ['**Scholarships** and financial grants', '**Limited financial resources** for tuition'],
              ],
            },
          ],
        },
      ],
    },
    'Lesson 8',
    new Set(['handout.docx'])
  );
  assert.equal(normalized.sections.length, 2);
  assert.equal(normalized.sections[0].blocks[0].type, 'definition');
  if (normalized.sections[0].blocks[0].type === 'definition') {
    assert.match(normalized.sections[0].blocks[0].explanation, /\*\*enjoy\*\*/);
  }
  assert.equal(normalized.sections[1].blocks[0].type, 'table');

  // DOCX parser extracts paragraphs and tables nested inside w:sdt content controls
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>I. What is Career Planning?</w:t></w:r></w:p>
        <w:sdt>
          <w:sdtContent>
            <w:p><w:r><w:t>IV. Available Opportunities and Possible Challenges</w:t></w:r></w:p>
            <w:tbl>
              <w:tr>
                <w:tc><w:p><w:r><w:t>Opportunities</w:t></w:r></w:p></w:tc>
                <w:tc><w:p><w:r><w:t>Challenges</w:t></w:r></w:p></w:tc>
              </w:tr>
              <w:tr>
                <w:tc><w:p><w:r><w:t>Scholarships</w:t></w:r></w:p></w:tc>
                <w:tc><w:p><w:r><w:t>Tuition cost</w:t></w:r></w:p></w:tc>
              </w:tr>
            </w:tbl>
          </w:sdtContent>
        </w:sdt>
      </w:body>
    </w:document>`
  );
  const docxBuf = await zip.generateAsync({ type: 'nodebuffer' });
  const parsedDocx = await parseDocumentBuffer({ buffer: docxBuf, fileName: 'handout.docx' });
  assert.match(parsedDocx.text, /I\. What is Career Planning\?/);
  assert.match(parsedDocx.text, /IV\. Available Opportunities and Possible Challenges/);
  assert.match(parsedDocx.text, /\| Scholarships \| Tuition cost \|/);
  assert.equal(parsedDocx.stats.tables, 1);
});

test('POST /api/notes/generate validates and forwards customInstructions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-custom-instr-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const capturedInstructions: Array<string | undefined> = [];
  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) => {
        capturedInstructions.push(input.customInstructions);
        return {
          ...SAMPLE_STUDY_NOTE,
          title: input.title,
        };
      },
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'custom_instr_user',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        theme: 'light',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') ?? '').split(';')[0];

    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName: 'career.txt',
        mimeType: 'text/plain',
        sizeBytes: 32,
      }),
    });
    const intent = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };
    await fetch(`${baseUrl}${intent.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: 'Career planning handout content.',
    });

    // 1. Valid customInstructions is trimmed and forwarded
    const okRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        title: 'Career Notes',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        customInstructions: '  Keep tables IV and V complete and add memory tips.  ',
        idempotencyKey: 'custom_instr_key_1',
        sources: [{ uploadId: intent.upload.id, fileName: 'career.txt', text: 'Career planning handout content.' }],
      }),
    });
    assert.equal(okRes.status, 201);
    assert.equal(capturedInstructions[0], 'Keep tables IV and V complete and add memory tips.');

    // 2. Whitespace-only customInstructions normalizes to undefined
    const blankRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        title: 'Career Notes 2',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        customInstructions: '    ',
        idempotencyKey: 'custom_instr_key_2',
        sources: [{ uploadId: intent.upload.id, fileName: 'career.txt', text: 'Career planning handout content.' }],
      }),
    });
    assert.equal(blankRes.status, 201);
    assert.equal(capturedInstructions[1], undefined);

    // 3. Over-limit customInstructions (>1500 chars) returns 400
    const tooLongRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        title: 'Career Notes 3',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        customInstructions: 'x'.repeat(1501),
        idempotencyKey: 'custom_instr_key_3',
        sources: [{ uploadId: intent.upload.id, fileName: 'career.txt', text: 'Career planning handout content.' }],
      }),
    });
    assert.equal(tooLongRes.status, 400);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Uncapped per-term image hints, embedded image prompts, and block hint extraction support >3 terms', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-perterm-hints-'));
  try {
    assert.equal(MAX_TOPIC_IMAGES_PER_NOTE, 0);
    const wsRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
    const builtin = await wsRepo.getBuiltinFormattingProfile();

    const sysPrompt = buildSystemInstruction({
      formattingProfile: builtin.profileJson,
      translateToEnglish: false,
      includeImages: true,
      hasEmbeddedImages: true,
    });
    assert.match(sysPrompt, /EMBEDDED DOCUMENT IMAGES RULE/i);
    assert.match(sysPrompt, /without any cap/i);
    assert.match(sysPrompt, /no fixed cap/i);

    const chunkPrompt = buildNotePromptForChunk({
      title: 'Robotics Components',
      formattingProfile: builtin.profileJson,
      embeddedImages: [
        { promptId: 'img_1.png', fileName: 'img_1.png', sourceFileName: 'robotics.docx', contextHint: 'Servo motor figure' },
        { promptId: 'img_2.png', fileName: 'img_2.png', sourceFileName: 'robotics.docx', contextHint: 'LiDAR sensor' },
      ],
      chunk: {
        chunkIndex: 1,
        totalChunks: 1,
        content: '1. Servo motor [Embedded Image: img_1.png (Servo motor figure)]',
      },
    });
    assert.match(chunkPrompt, /<embedded_document_images>/);
    assert.match(chunkPrompt, /img_1\.png/);
    assert.match(chunkPrompt, /img_2\.png/);

    const { note, hints } = normalizeChunkAndExtractHints(
      {
        title: 'Robotics Sensors & Actuators',
        subject: 'Robotics',
        sections: [
          {
            heading: 'Hardware Terms',
            level: 1,
            blocks: [
              {
                type: 'definition',
                term: 'Servo Motor',
                explanation: 'Closed-loop **rotary actuator** with **position feedback**.',
                documentImageId: 'img_1.png',
                imageCaption: 'SG90 servo motor assembly',
              },
              {
                type: 'definition',
                term: 'LiDAR Sensor',
                explanation: '**Time-of-flight laser scanner** for 2D/3D mapping.',
                documentImageId: 'img_2.png',
                imageCaption: 'Spinning LiDAR puck',
              },
              {
                type: 'definition',
                term: 'Ultrasonic Rangefinder',
                explanation: 'Measures distance via **40 kHz acoustic pulses**.',
                imageQuery: 'Ultrasonic transducer',
                imageCaption: 'HC-SR04 ultrasonic module',
              },
              {
                type: 'definition',
                term: 'Stepper Motor',
                explanation: 'Brushless DC motor dividing rotation into **discrete steps**.',
                imageQuery: 'Stepper motor',
              },
              {
                type: 'definition',
                term: 'IMU',
                explanation: 'Combines **accelerometer** and **gyroscope** orientation measurements.',
                imageQuery: 'Inertial measurement unit',
              },
            ],
          },
        ],
      },
      'Fallback',
      new Set(['robotics.docx'])
    );

    assert.equal(note.sections[0].blocks.length, 5);
    assert.equal(hints.length, 1);
    assert.equal(hints[0].blockHints.length, 5);
    assert.equal(hints[0].blockHints[0].documentImageId, 'img_1.png');
    assert.equal(hints[0].blockHints[1].documentImageId, 'img_2.png');
    assert.equal(hints[0].blockHints[4].imageQuery, 'Inertial measurement unit');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function buildDocxWithFourPngsBuffer(colorSeed = 0): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
  <Relationship Id="rImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>
  <Relationship Id="rImg3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image3.png"/>
  <Relationship Id="rImg4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image4.png"/>
</Relationships>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Term 1 Servo Motor: closed-loop actuator.</w:t><w:drawing><a:blip r:embed="rImg1"/></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>Term 2 Stepper Motor: discrete step rotation.</w:t><w:drawing><a:blip r:embed="rImg2"/></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>Term 3 LiDAR Sensor: laser distance scanning.</w:t><w:drawing><a:blip r:embed="rImg3"/></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>Term 4 Rotary Encoder: tracks shaft angle.</w:t><w:drawing><a:blip r:embed="rImg4"/></w:drawing></w:r></w:p>
  </w:body>
</w:document>`
  );

  for (let i = 1; i <= 4; i += 1) {
    const width = 24;
    const height = 24;
    const rgba = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p += 1) {
      rgba[p * 4] = (i * 40 + colorSeed * 17) % 255;
      rgba[p * 4 + 1] = (20 + i * 35 + colorSeed * 29) % 255;
      rgba[p * 4 + 2] = (200 + colorSeed * 37) % 255;
      rgba[p * 4 + 3] = 255;
    }
    const pngBuf = encodeRawPixelsToPng({ width, height, channels: 4, data: rgba });
    assert.ok(pngBuf);
    zip.file(`word/media/image${i}.png`, pngBuf);
  }

  return zip.generateAsync({ type: 'nodebuffer' });
}

test('Embedded DOCX images (4+), upload->note asset promotion, user isolation, DOCX export, ?include=groups, and delete cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-e2e-assets-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  let seenEmbeddedCount = 0;
  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) => {
        const imgs = input.sources[0]?.embeddedImages ?? [];
        seenEmbeddedCount = imgs.length;
        return {
          version: 1,
          title: input.title,
          subject: 'Robotics',
          sections: [
            {
              heading: 'Actuators and Sensors',
              level: 1,
              blocks: [
                { type: 'definition', term: 'Servo Motor', explanation: 'Closed-loop **actuator**.' },
                { type: 'image', src: imgs[0]!.url, alt: 'Servo Motor', caption: 'Embedded servo figure' },
                { type: 'definition', term: 'Stepper Motor', explanation: 'Discrete **step rotation**.' },
                { type: 'image', src: imgs[1]!.url, alt: 'Stepper Motor', caption: 'Embedded stepper figure' },
                { type: 'definition', term: 'LiDAR Sensor', explanation: 'Laser **scanning**.' },
                { type: 'image', src: imgs[2]!.url, alt: 'LiDAR Sensor', caption: 'Embedded LiDAR figure' },
                { type: 'definition', term: 'Rotary Encoder', explanation: 'Shaft **angle feedback**.' },
                { type: 'image', src: imgs[3]!.url, alt: 'Rotary Encoder', caption: 'Embedded encoder figure' },
                { type: 'definition', term: 'Raspberry Pi', explanation: 'Single-board **computer**.' },
                {
                  type: 'image',
                  src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3b/Raspberry_Pi_4_Model_B_-_Side.jpg/640px-Raspberry_Pi_4_Model_B_-_Side.jpg',
                  alt: 'Raspberry Pi',
                  caption: 'External allowlisted Wikimedia figure beyond 4 embedded images',
                },
              ],
            },
          ],
        };
      },
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Register User A & User B
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'robotics_owner',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        theme: 'light',
      }),
    });
    assert.equal(regA.status, 201);
    const cookieA = (regA.headers.get('set-cookie') ?? '').split(';')[0];

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'robotics_other',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        theme: 'light',
      }),
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get('set-cookie') ?? '').split(';')[0];

    // Upload & parse 4-image DOCX as User A
    const docxBytes = await buildDocxWithFourPngsBuffer();
    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookieA },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName: 'robotics-lab.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: docxBytes.length,
      }),
    });
    assert.equal(intentRes.status, 201);
    const intent = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };

    const putRes = await fetch(`${baseUrl}${intent.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: new Uint8Array(docxBytes),
    });
    assert.equal(putRes.status, 200);

    const parseRes = await fetch(`${baseUrl}/api/uploads/${intent.upload.id}/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookieA },
    });
    assert.equal(parseRes.status, 200);
    const parsedData = (await parseRes.json()) as {
      parsed: {
        text: string;
        embeddedImages?: Array<{ id: string; fileName: string; url: string; mimeType: string }>;
      };
    };

    const embeddedImages = parsedData.parsed.embeddedImages ?? [];
    assert.equal(embeddedImages.length, 4);
    assert.match(parsedData.parsed.text, /\[Embedded Image: img_1\.png/);
    assert.match(parsedData.parsed.text, /\[Embedded Image: img_4\.png/);

    // Verify upload asset access & isolation + traversal protection
    const ownerUploadImg = await fetch(`${baseUrl}${embeddedImages[0]!.url}`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(ownerUploadImg.status, 200);
    assert.equal(ownerUploadImg.headers.get('content-type'), 'image/png');
    assert.equal(ownerUploadImg.headers.get('x-content-type-options'), 'nosniff');

    const otherUploadImg = await fetch(`${baseUrl}${embeddedImages[0]!.url}`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(otherUploadImg.status, 404);

    const invalidAssetNameRes = await fetch(`${baseUrl}/api/uploads/${intent.upload.id}/assets/not_an_asset.png`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(invalidAssetNameRes.status, 400);

    // Create a group so we can test ?include=groups too
    const grpRes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookieA },
      body: JSON.stringify({ name: 'Robotics Unit' }),
    });
    assert.equal(grpRes.status, 201);
    const grpData = (await grpRes.json()) as { group: { id: string; name: string } };

    // Generate study notes with 4 embedded images + 1 Wikimedia image (5 total, uncapped)
    const genRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookieA },
      body: JSON.stringify({
        title: 'Robotics Components Study Guide',
        formattingProfileId: 'default-study-notes',
        groupId: grpData.group.id,
        translateToEnglish: false,
        includeImages: true,
        idempotencyKey: 'robotics_assets_promo_1',
        sources: [
          {
            uploadId: intent.upload.id,
            fileName: 'robotics-lab.docx',
            text: parsedData.parsed.text,
            embeddedImages,
          },
        ],
      }),
    });
    assert.equal(genRes.status, 201);
    assert.equal(seenEmbeddedCount, 4);
    const genData = (await genRes.json()) as {
      note: { id: string; editorJson: TiptapDoc };
    };
    const noteId = genData.note.id;

    // Verify all 5 images survived (4 promoted to /api/notes/:noteId/assets/... + 1 Wikimedia)
    const imgNodes = genData.note.editorJson.content.filter((n) => n.type === 'image');
    assert.equal(imgNodes.length, 5);
    const noteAssetSrcs = imgNodes
      .slice(0, 4)
      .map((n) => String(n.attrs?.src ?? ''));
    for (let i = 1; i <= 4; i += 1) {
      assert.equal(noteAssetSrcs[i - 1], `/api/notes/${noteId}/assets/img_${i}.png`);
    }
    assert.match(String(imgNodes[4]?.attrs?.src ?? ''), /^https:\/\/upload\.wikimedia\.org\//);

    // Owner vs User B isolation on promoted note assets
    const ownerNoteImg = await fetch(`${baseUrl}${noteAssetSrcs[0]}`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(ownerNoteImg.status, 200);
    assert.equal(ownerNoteImg.headers.get('content-type'), 'image/png');
    assert.equal(ownerNoteImg.headers.get('x-content-type-options'), 'nosniff');

    const otherNoteImg = await fetch(`${baseUrl}${noteAssetSrcs[0]}`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(otherNoteImg.status, 404);

    // DOCX export embeds all 4 promoted local note assets cleanly into word/media/
    const docxRes = await fetch(`${baseUrl}/api/notes/${noteId}/docx`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(docxRes.status, 200);
    const exportedBuf = Buffer.from(await docxRes.arrayBuffer());
    const exportedZip = await JSZip.loadAsync(exportedBuf);
    const mediaEntries = Object.keys(exportedZip.files).filter((k) => k.startsWith('word/media/'));
    assert.equal(mediaEntries.length, 4);

    // Single-roundtrip GET /api/notes?include=groups returns slim notes and groups
    const libRes = await fetch(`${baseUrl}/api/notes?include=groups`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(libRes.status, 200);
    const libData = (await libRes.json()) as {
      notes: Array<{ id: string; groupId: string | null }>;
      groups: Array<{ id: string; name: string }>;
    };
    assert.equal(libData.notes.length, 1);
    assert.equal(libData.notes[0]!.groupId, grpData.group.id);
    assert.ok(libData.groups.some((g) => g.id === grpData.group.id && g.name === 'Robotics Unit'));

    // Deleting the note removes promoted note assets from storage
    const delRes = await fetch(`${baseUrl}/api/notes/${noteId}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieA },
    });
    assert.equal(delRes.status, 200);

    const afterDeleteImg = await fetch(`${baseUrl}${noteAssetSrcs[0]}`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(afterDeleteImg.status, 404);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cleanModelName, getCandidateModels, and isTransientUpstreamError handle 503 spikes with model failover', () => {
  // 1. Deprecated models are cleanly mapped to active models
  assert.equal(cleanModelName('models/gemini-2.5-flash'), 'gemini-4-hydrogen');
  assert.equal(cleanModelName('gemini-2.0-flash'), 'gemini-4-hydrogen');
  assert.equal(cleanModelName('gemini-4-hydrogen'), 'gemini-4-hydrogen');
  assert.equal(cleanModelName('gemini-3.1-flash-lite'), 'gemini-3.1-flash-lite');

  // 2. Candidate failover tiers: hydrogen falls back to flash-lite, and flash-lite falls back to hydrogen
  const hydrogenCandidates = getCandidateModels('gemini-4-hydrogen');
  assert.deepEqual(hydrogenCandidates, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

  const liteCandidates = getCandidateModels('gemini-3.1-flash-lite');
  assert.deepEqual(liteCandidates, ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']);

  // Custom model tries custom first, then high-availability tiers
  const customCandidates = getCandidateModels('my-fine-tuned-model');
  assert.equal(customCandidates[0], 'my-fine-tuned-model');
  assert.ok(customCandidates.includes('gemini-3.1-flash-lite'));
  assert.ok(customCandidates.includes('gemini-4-hydrogen'));

  // 3. Transient error detection detects 503, 429, and upstream capacity spikes
  assert.equal(isTransientUpstreamError(new GeminiUpstreamError('Service down', 503)), true);
  assert.equal(isTransientUpstreamError(new GeminiUpstreamError('Rate limited', 429)), true);
  assert.equal(isTransientUpstreamError(new GeminiUpstreamError('Invalid prompt', 400)), false);
  assert.equal(
    isTransientUpstreamError(
      new Error('This model is currently experiencing high demand. Spikes in demand are usually temporary.')
    ),
    true
  );
  assert.equal(isTransientUpstreamError(new Error('Syntax error in JSON')), false);
});

test('extractAndStripEmbeddedImageMarkers and multi-source generateStudyNoteWithGemini convert literal [Embedded Image: ...] markers into real app & DOCX images', async () => {
  // 1. Direct marker extraction & stripping unit checks
  const inline = extractAndStripEmbeddedImageMarkers(
    'Closed-loop **actuator** with feedback. [Embedded Image: s1_img_4.png (Page 3)]'
  );
  assert.equal(inline.text, 'Closed-loop **actuator** with feedback.');
  assert.deepEqual(inline.refs, [{ id: 's1_img_4.png', caption: 'Page 3' }]);

  const shorthand = extractAndStripEmbeddedImageMarkers(
    'Optical sensor measuring shaft position. [Image: s1_img_2.png - Optical encoder showing disc rotation.]\n-> This is s1_img_1.png'
  );
  assert.equal(shorthand.text, 'Optical sensor measuring shaft position.');
  assert.deepEqual(shorthand.refs, [
    { id: 's1_img_2.png', caption: 'Optical encoder showing disc rotation.' },
  ]);

  const standalone = extractAndStripEmbeddedImageMarkers('[Embedded Image: s2_img_1.png (Slide 2)]');
  assert.equal(standalone.text, '');
  assert.deepEqual(standalone.refs, [{ id: 's2_img_1.png', caption: 'Slide 2' }]);

  const sysInst = buildSystemInstruction({
    formattingProfile: applyDefaultStudyNotesRules({
      name: 'Default Study Notes',
      headingHierarchy: ['H1', 'H2'],
      organization: 'Sectioned',
      definitions: 'Bold terms',
      lists: ['bulleted'],
      examples: true,
      tables: DEFAULT_STUDY_NOTES_TABLES_STYLE,
      summarySection: true,
      tone: 'Academic',
      formattingRules: [DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE],
    }),
    translateToEnglish: false,
    includeImages: false,
    hasEmbeddedImages: true,
  });
  assert.match(sysInst, /NEVER output "\[Embedded Image:/i);

  // 2. Full multi-source pipeline via HTTP POST /api/notes/generate -> Tiptap -> DOCX
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-marker-fix-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(path.join(tmpDir, 'ws'));
  const notesRepo = new LocalDevNotesRepository(path.join(tmpDir, 'notes'));
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const app = createApp({
    repo: authRepo,
    workspaceRepo,
    notesRepo,
    config,
    notesDeps: {
      generateStudyNote: async (input) =>
        generateStudyNoteWithGemini({
          ...input,
          generateContentOverride: async () => ({
            text: JSON.stringify({
              title: input.title,
              subject: 'Robotics',
              sections: [
                {
                  heading: 'Actuators & Sensors',
                  level: 1,
                  sourceRefs: [{ fileName: 'robotics-a.docx' }, { fileName: 'robotics-b.docx' }],
                  blocks: [
                    // Inline marker inside definition WITHOUT setting documentImageId
                    {
                      type: 'definition',
                      term: 'Rotary Encoder',
                      explanation:
                        'Tracks **shaft angle** cleanly. [Embedded Image: s1_img_4.png (Page 3)]',
                    },
                    // Standalone placeholder paragraph containing ONLY the marker
                    {
                      type: 'paragraph',
                      text: '[Embedded Image: s2_img_1.png (Slide 1)]',
                    },
                    // Multiple markers in a single bulletList + noisy documentImageId format
                    {
                      type: 'bulletList',
                      items: [
                        'Uses **PWM** control [Embedded Image: s1_img_1.png (Page 1)]',
                        'Pairs with **stepper drivers** [Embedded Image: s1_img_2.png (Page 2)]',
                      ],
                      documentImageId: 's1_img_3.png (Page 2)',
                    },
                  ],
                },
              ],
              summary: 'Review diagrams [Embedded Image: s2_img_2.png (Slide 2)].',
              reviewPoints: ['Remember encoder feedback [Embedded Image: s1_img_4.png (Page 3)].'],
            }),
          }),
        }),
    },
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function uploadAndParseDocx(cookie: string, fileName: string, docxBytes: Buffer) {
    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        purpose: 'source_material',
        fileName,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: docxBytes.length,
      }),
    });
    assert.equal(intentRes.status, 201);
    const intent = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };
    const putRes = await fetch(`${baseUrl}${intent.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'X-Requested-With': 'FolioNote',
        Cookie: cookie,
      },
      body: new Uint8Array(docxBytes),
    });
    assert.equal(putRes.status, 200);
    const parseRes = await fetch(`${baseUrl}/api/uploads/${intent.upload.id}/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
    });
    assert.equal(parseRes.status, 200);
    const parsedData = (await parseRes.json()) as {
      parsed: {
        text: string;
        embeddedImages?: Array<{
          id: string;
          fileName: string;
          mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
          width: number;
          height: number;
          contextHint?: string;
          url: string;
        }>;
      };
    };
    return {
      uploadId: intent.upload.id,
      fileName,
      text: parsedData.parsed.text,
      embeddedImages: parsedData.parsed.embeddedImages ?? [],
    };
  }

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
      body: JSON.stringify({
        username: 'marker_tester',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        theme: 'light',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') ?? '').split(';')[0];

    const docxA = await buildDocxWithFourPngsBuffer(0);
    const docxB = await buildDocxWithFourPngsBuffer(1);
    const srcA = await uploadAndParseDocx(cookie, 'robotics-a.docx', docxA);
    const srcB = await uploadAndParseDocx(cookie, 'robotics-b.docx', docxB);

    const genRes = await fetch(`${baseUrl}/api/notes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote', Cookie: cookie },
      body: JSON.stringify({
        title: 'Robotics Embedded Marker Test',
        formattingProfileId: 'default-study-notes',
        translateToEnglish: false,
        includeImages: false,
        idempotencyKey: 'marker_strip_resolve_1',
        sources: [srcA, srcB],
      }),
    });
    assert.equal(genRes.status, 201);
    const genData = (await genRes.json()) as {
      note: { id: string; editorJson: TiptapDoc; studyNoteJson: StudyNote };
    };

    // 1) Zero literal "[Embedded Image:" strings anywhere in editor text or studyNoteJson
    const plain = extractPlainTextFromTiptap(genData.note.editorJson);
    assert.doesNotMatch(plain, /\[Embedded\s+Image/i);
    assert.doesNotMatch(JSON.stringify(genData.note.studyNoteJson), /\[Embedded\s+Image/i);
    assert.match(plain, /Tracks shaft angle cleanly\./);

    // 2) All 6 distinct referenced embedded images (s1 img_1..4 + s2 img_1..2) resolved into image nodes
    const imgNodes = genData.note.editorJson.content.filter((n) => n.type === 'image');
    assert.equal(imgNodes.length, 6);
    for (const imgNode of imgNodes) {
      const src = String(imgNode.attrs?.src ?? '');
      assert.match(src, new RegExp(`^/api/notes/${genData.note.id}/assets/img_`));
      const assetRes = await fetch(`${baseUrl}${src}`, { headers: { Cookie: cookie } });
      assert.equal(assetRes.status, 200);
      assert.equal(assetRes.headers.get('content-type'), 'image/png');
    }

    // 3) DOCX export embeds all 6 PNGs cleanly and contains zero "[Embedded Image" text
    const docxRes = await fetch(`${baseUrl}/api/notes/${genData.note.id}/docx`, {
      headers: { Cookie: cookie },
    });
    assert.equal(docxRes.status, 200);
    const exportedZip = await JSZip.loadAsync(Buffer.from(await docxRes.arrayBuffer()));
    const docXml = await exportedZip.file('word/document.xml')?.async('string');
    assert.ok(docXml);
    assert.doesNotMatch(docXml, /Embedded\s+Image/i);
    assert.equal((docXml.match(/<a:blip /g) ?? []).length, 6);
    const mediaEntries = Object.keys(exportedZip.files).filter((k) => k.startsWith('word/media/'));
    assert.equal(mediaEntries.length, 6);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
