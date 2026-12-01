import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { noteCreationOptionsSchema } from '../../shared/schemas';
import { createApp } from '../app';
import { LocalDevAuthRepository } from '../db/localDevRepo';
import { LocalDevWorkspaceRepository } from '../db/workspaceRepo';
import { loadServerConfig } from '../env';
import {
  BUILTIN_FORMATTING_REFERENCES,
  buildBuiltinExportUrl,
  isAllowedGoogleDocsHost,
} from '../formatting/builtinReferences';
import { parseDocumentBuffer } from './documentParser';
import { inspectZipSafely, verifyFileSignature } from './security';

async function buildMinimalDocxBuffer(documentXmlBody: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${documentXmlBody}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function buildMinimalPptxBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    'ppt/slides/slide2.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second Slide Summary</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  );
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Photosynthesis Basics</a:t></a:r></a:p><a:p><a:r><a:t>Chloroplasts convert light energy.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  );
  zip.file('ppt/media/image1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('verifyFileSignature enforces magic bytes and blocks spoofed or macro formats', () => {
  const txtCheck = verifyFileSignature(Buffer.from('Hello study notes', 'utf8'), '.txt', 'text/plain');
  assert.equal(txtCheck.valid, true);

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  assert.equal(verifyFileSignature(pngBytes, '.png', 'image/png').valid, true);

  // Spoofed PNG bytes renamed as .docx must fail
  assert.equal(verifyFileSignature(pngBytes, '.docx').valid, false);

  // Spoofed binary MZ header renamed as .txt must fail
  const nulBinary = Buffer.from([0x4d, 0x5a, 0x00, 0x00]);
  assert.equal(verifyFileSignature(nulBinary, '.txt').valid, false);

  // Macro-enabled .docm rejected
  assert.equal(verifyFileSignature(Buffer.from('PK\x03\x04test'), '.docm').valid, false);

  // PDF signature check
  assert.equal(verifyFileSignature(Buffer.from('%PDF-1.7\n%test'), '.pdf', 'application/pdf').valid, true);
  assert.equal(verifyFileSignature(Buffer.from('Not a PDF'), '.pdf').valid, false);
});

test('DOCX parser extracts headings, lists, and tables while ignoring XXE entities', async () => {
  const docxBuf = await buildMinimalDocxBuffer(`
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Cell Biology</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Mitochondria produce ATP</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>Organelle</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Role</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Nucleus</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Genetic control</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  `);

  const parsed = await parseDocumentBuffer({ buffer: docxBuf, fileName: 'biology.docx' });
  assert.equal(parsed.extension, '.docx');
  assert.equal(parsed.stats.headings, 1);
  assert.equal(parsed.stats.lists, 1);
  assert.equal(parsed.stats.tables, 1);
  assert.match(parsed.text, /# Cell Biology/);
  assert.match(parsed.text, /- Mitochondria produce ATP/);
  assert.match(parsed.text, /\| Organelle \| Role \|/);

  // XXE test: <!ENTITY> declaration must be rejected cleanly without resolving local files
  const xxeZip = new JSZip();
  xxeZip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>&xxe;SafeText</w:t></w:r></w:p></w:body>
    </w:document>`
  );
  const xxeBuf = await xxeZip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(
    () => parseDocumentBuffer({ buffer: xxeBuf, fileName: 'xxe.docx' }),
    /External entities are not supported/i
  );
});

test('PPTX parser sorts slides numerically and detects embedded media count', async () => {
  const pptxBuf = await buildMinimalPptxBuffer();
  const parsed = await parseDocumentBuffer({ buffer: pptxBuf, fileName: 'lecture.pptx' });
  assert.equal(parsed.stats.pagesOrSlides, 2);
  assert.equal(parsed.stats.embeddedImageCount, 1);
  assert.equal(parsed.needsOcr, true);
  assert.ok(
    parsed.text.indexOf('Photosynthesis Basics') < parsed.text.indexOf('Second Slide Summary')
  );
});

function buildMinimalPdfBuffer(lineText: string): Buffer {
  const escaped = lineText.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamContent = `BT\n/F1 18 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

test('PDF parser preloads worker on globalThis and extracts selectable PDF text', async () => {
  const pdfBuf = buildMinimalPdfBuffer('Cellular respiration converts glucose into ATP.');
  const parsed = await parseDocumentBuffer({
    buffer: pdfBuf,
    fileName: 'respiration.pdf',
    mimeType: 'application/pdf',
  });
  assert.equal(parsed.extension, '.pdf');
  assert.equal(parsed.needsOcr, false);
  assert.match(parsed.text, /Cellular respiration converts glucose into ATP/);
  assert.ok(
    Boolean((globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } }).pdfjsWorker?.WorkerMessageHandler)
  );
});

test('inspectZipSafely rejects path traversal, embedded macros, and ZIP size/entry bombs', async () => {
  const traversalZip = new JSZip();
  traversalZip.file('../escape.txt', 'bad');
  traversalZip.file('word/document.xml', '<w:document/>');
  const traversalBuf = await traversalZip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(() => inspectZipSafely(traversalBuf), /unsafe path/i);

  const macroZip = new JSZip();
  macroZip.file('word/document.xml', '<w:document/>');
  macroZip.file('word/vbaProject.bin', Buffer.from([1, 2, 3, 4]));
  const macroBuf = await macroZip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(() => inspectZipSafely(macroBuf), /macros, active content/i);

  const largeEntryZip = new JSZip();
  largeEntryZip.file('word/document.xml', 'A'.repeat(20_000));
  const largeEntryBuf = await largeEntryZip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(
    () => inspectZipSafely(largeEntryBuf, { maxTotalBytes: 4096 }),
    /decompressed size limit/i
  );
});

test('Google Docs allowlist blocks SSRF hosts and validates all 10 built-in references', () => {
  assert.equal(BUILTIN_FORMATTING_REFERENCES.length, 10);
  for (const ref of BUILTIN_FORMATTING_REFERENCES) {
    const url = buildBuiltinExportUrl(ref.docId);
    assert.equal(isAllowedGoogleDocsHost(url), true);
  }
  assert.equal(isAllowedGoogleDocsHost('https://doc-0k-12-docs.googleusercontent.com/export/abc'), true);
  assert.equal(isAllowedGoogleDocsHost('http://127.0.0.1:3000/api/health'), false);
  assert.equal(isAllowedGoogleDocsHost('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedGoogleDocsHost('https://evil.example.com/export?format=docx'), false);
  assert.throws(() => buildBuiltinExportUrl('not-an-allowlisted-doc-id'));
});

test('Translation toggle schema validates bilingual parenthetical option', () => {
  const defaultOpts = noteCreationOptionsSchema.parse({
    title: 'Filipino History',
    formattingProfileId: 'default-study-notes',
  });
  assert.equal(defaultOpts.translateToEnglish, false);

  const enabledOpts = noteCreationOptionsSchema.parse({
    title: 'Filipino History',
    formattingProfileId: 'default-study-notes',
    translateToEnglish: true,
  });
  assert.equal(enabledOpts.translateToEnglish, true);
});

test('Two-user isolation: upload parse, custom profile CRUD, and 11-file cap enforcement', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folionote-p3-'));
  const authRepo = new LocalDevAuthRepository(path.join(tmpDir, 'auth.json'));
  const workspaceRepo = new LocalDevWorkspaceRepository(tmpDir);
  const config = loadServerConfig({
    NODE_ENV: 'test',
    APP_URL: 'http://127.0.0.1:3000',
    ALLOW_LOCAL_DEV_STORE: 'true',
  });

  const app = createApp({ repo: authRepo, workspaceRepo, config });
  const server = app.listen(0);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const registerUser = async (username: string) => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FolioNote' },
        body: JSON.stringify({
          username,
          password: 'Password123!',
          confirmPassword: 'Password123!',
          theme: 'light',
        }),
      });
      assert.equal(res.status, 201);
      const setCookie = res.headers.get('set-cookie') ?? '';
      return setCookie.split(';')[0];
    };

    const cookieA = await registerUser('alice_p3');
    const cookieB = await registerUser('bob_p3');

    // User A requests signed upload intent and uploads a valid DOCX
    const docxBytes = await buildMinimalDocxBuffer(
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Unit 1</w:t></w:r></w:p><w:p><w:r><w:t>Key concept summary</w:t></w:r></w:p>'
    );

    const intentRes = await fetch(`${baseUrl}/api/uploads/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        purpose: 'formatting_reference',
        fileName: 'sample-style.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: docxBytes.length,
      }),
    });
    assert.equal(intentRes.status, 201);
    const intentBody = (await intentRes.json()) as {
      upload: { id: string };
      uploadTarget: { uploadUrl: string };
    };

    const putRes = await fetch(`${baseUrl}${intentBody.uploadTarget.uploadUrl}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: new Uint8Array(docxBytes),
    });
    assert.equal(putRes.status, 200);

    // User B cannot parse or delete User A's upload
    const bobParseRes = await fetch(`${baseUrl}/api/uploads/${intentBody.upload.id}/parse`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieB },
    });
    assert.equal(bobParseRes.status, 404);

    // User A parses upload cleanly
    const parseRes = await fetch(`${baseUrl}/api/uploads/${intentBody.upload.id}/parse`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieA },
    });
    assert.equal(parseRes.status, 200);
    const parsedJson = (await parseRes.json()) as { parsed: { text: string } };
    assert.match(parsedJson.parsed.text, /# Unit 1/);

    // 11-file limit rejected cleanly on custom profile creation
    const elevenIds = Array.from({ length: 11 }, () => intentBody.upload.id);
    const tooManyRes = await fetch(`${baseUrl}/api/formatting/profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        name: 'Too Many',
        uploadIds: elevenIds,
        profileJson: {
          name: 'Too Many',
          headingHierarchy: ['Title'],
          organization: 'topic',
          definitions: 'term: def',
          lists: ['bulleted'],
          examples: true,
          tables: 'comparison',
          summarySection: true,
          tone: 'clear',
          formattingRules: ['keep concise'],
        },
      }),
    });
    assert.equal(tooManyRes.status, 400);

    // Create valid custom profile for User A
    const createProfileRes = await fetch(`${baseUrl}/api/formatting/profiles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FolioNote',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        name: 'Cornell Biology',
        uploadIds: [intentBody.upload.id],
        profileJson: {
          name: 'Cornell Biology',
          headingHierarchy: ['Title', 'Topic'],
          organization: 'cornell-style',
          definitions: 'term: short def',
          lists: ['bulleted'],
          examples: true,
          tables: 'when useful',
          summarySection: true,
          tone: 'academic',
          formattingRules: ['preserve key terms'],
        },
      }),
    });
    assert.equal(createProfileRes.status, 201);
    const createdProfileBody = (await createProfileRes.json()) as {
      profile: { id: string; name: string };
    };

    // User B cannot rename or delete User A's profile
    const bobPatchRes = await fetch(
      `${baseUrl}/api/formatting/profiles/${createdProfileBody.profile.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FolioNote',
          Cookie: cookieB,
        },
        body: JSON.stringify({ name: 'Hacked Name' }),
      }
    );
    assert.equal(bobPatchRes.status, 404);

    const bobDeleteRes = await fetch(
      `${baseUrl}/api/formatting/profiles/${createdProfileBody.profile.id}`,
      {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieB },
      }
    );
    assert.equal(bobDeleteRes.status, 404);

    // User A deletes own profile cleanly
    const aliceDeleteRes = await fetch(
      `${baseUrl}/api/formatting/profiles/${createdProfileBody.profile.id}`,
      {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'FolioNote', Cookie: cookieA },
      }
    );
    assert.equal(aliceDeleteRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DOCX and PPTX parsers extract >=4 embedded raster images inline at document order', async () => {
  const { encodeRawPixelsToPng, validateAssetFileName } = await import('./embeddedImages');

  assert.equal(validateAssetFileName('img_1.png'), 'img_1.png');
  assert.equal(validateAssetFileName('img_src1_4.jpg'), 'img_src1_4.jpg');
  assert.equal(validateAssetFileName('../img_1.png'), null);
  assert.equal(validateAssetFileName('sub/img_1.png'), null);
  assert.equal(validateAssetFileName('evil.svg'), null);

  const makePng = (r: number, g: number, b: number) => {
    const width = 24;
    const height = 24;
    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i += 1) {
      data[i * 3] = r;
      data[i * 3 + 1] = g;
      data[i * 3 + 2] = b;
    }
    const buf = encodeRawPixelsToPng({ width, height, channels: 3, data });
    assert.ok(buf);
    return buf;
  };

  const docxZip = new JSZip();
  docxZip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
  );
  docxZip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>
      <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image3.png"/>
      <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image4.png"/>
    </Relationships>`
  );
  docxZip.file('word/media/image1.png', makePng(220, 40, 40));
  docxZip.file('word/media/image2.png', makePng(40, 220, 40));
  docxZip.file('word/media/image3.png', makePng(40, 40, 220));
  docxZip.file('word/media/image4.png', makePng(220, 220, 40));
  docxZip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
      <w:body>
        <w:p><w:r><w:t>Term 1: Servo Motor</w:t></w:r><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Servo Diagram"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
        <w:p><w:r><w:t>Term 2: Ultrasonic Sensor</w:t></w:r><w:r><w:drawing><wp:inline><wp:docPr id="2" name="Ultrasonic Pinout"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Term 3: LiDAR</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:drawing><wp:inline><wp:docPr id="3" name="LiDAR Scanner"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId3"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Term 4: IMU</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:drawing><wp:inline><wp:docPr id="4" name="IMU Axes"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId4"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`
  );

  const docxBuf = await docxZip.generateAsync({ type: 'nodebuffer' });
  const parsedDocx = await parseDocumentBuffer({ buffer: docxBuf, fileName: 'robotics.docx' });
  assert.equal(parsedDocx.extractedImages.length, 4);
  assert.equal(parsedDocx.stats.embeddedImageCount, 4);
  assert.match(parsedDocx.text, /\[Embedded Image: img_1\.png/);
  assert.match(parsedDocx.text, /\[Embedded Image: img_3\.png/);
  assert.match(parsedDocx.text, /\[Embedded Image: img_4\.png/);
  assert.ok(
    parsedDocx.text.indexOf('Term 1: Servo Motor') < parsedDocx.text.indexOf('img_1.png') &&
      parsedDocx.text.indexOf('img_1.png') < parsedDocx.text.indexOf('Term 2: Ultrasonic Sensor')
  );

  // PPTX multi-slide embedded images
  const pptxZip = new JSZip();
  pptxZip.file('ppt/media/image1.png', makePng(10, 100, 200));
  pptxZip.file('ppt/media/image2.png', makePng(200, 100, 10));
  pptxZip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>`
  );
  pptxZip.file(
    'ppt/slides/_rels/slide2.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.png"/></Relationships>`
  );
  pptxZip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Actuators</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="2" name="Motor Photo"/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`
  );
  pptxZip.file(
    'ppt/slides/slide2.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Controllers</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="3" name="PID Loop"/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`
  );
  const pptxBuf = await pptxZip.generateAsync({ type: 'nodebuffer' });
  const parsedPptx = await parseDocumentBuffer({ buffer: pptxBuf, fileName: 'robotics-slides.pptx' });
  assert.equal(parsedPptx.extractedImages.length, 2);
  assert.match(parsedPptx.text, /\[Embedded Image: img_1\.png \(Motor Photo\)\]/);
  assert.match(parsedPptx.text, /\[Embedded Image: img_2\.png \(PID Loop\)\]/);
});

