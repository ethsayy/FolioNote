import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveNoteTitleFromFilename,
  formatFileSize,
  FORMATTING_ALLOWED_EXTENSIONS,
  MAX_FORMATTING_FILES_PER_PROFILE,
  MAX_SOURCE_BATCH_BYTES,
  MAX_SOURCE_FILE_BYTES,
  MAX_SOURCE_FILES_PER_JOB,
  SOURCE_ALLOWED_EXTENSIONS,
  validateFileBatch,
  validateQuizConfig,
} from './fileValidation';

test('validateFileBatch accepts supported source files and rejects macro/unsupported formats', () => {
  const result = validateFileBatch(
    [],
    [
      { name: 'biology_unit_1.pptx', size: 1024 * 500 },
      { name: 'lecture_notes.docx', size: 1024 * 120 },
      { name: 'macro_risk.docm', size: 1024 * 50 },
      { name: 'script.html', size: 1024 * 10 },
      { name: 'scan_page.png', size: 1024 * 300 },
    ],
    {
      allowedExtensions: SOURCE_ALLOWED_EXTENSIONS,
      maxFiles: MAX_SOURCE_FILES_PER_JOB,
      maxFileBytes: MAX_SOURCE_FILE_BYTES,
      maxTotalBytes: MAX_SOURCE_BATCH_BYTES,
    }
  );

  assert.equal(result.accepted.length, 3);
  assert.deepEqual(
    result.accepted.map((f) => f.name),
    ['biology_unit_1.pptx', 'lecture_notes.docx', 'scan_page.png']
  );
  assert.equal(result.rejected.length, 2);
  assert.match(result.rejected[0].reason, /Unsupported file type/);
});

test('validateFileBatch enforces 10-file limit on custom formatting datasets', () => {
  const existing = Array.from({ length: 10 }, (_, idx) => ({
    name: `ref_${idx + 1}.docx`,
    size: 5000,
  }));

  const result = validateFileBatch(
    existing,
    [{ name: 'ref_11.docx', size: 5000 }],
    {
      allowedExtensions: FORMATTING_ALLOWED_EXTENSIONS,
      maxFiles: MAX_FORMATTING_FILES_PER_PROFILE,
      maxFileBytes: MAX_SOURCE_FILE_BYTES,
    }
  );

  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /Maximum of 10 files allowed/);
});

test('validateFileBatch enforces 30 MB per-file size and 60 MB batch size caps', () => {
  assert.equal(MAX_SOURCE_FILE_BYTES, 30 * 1024 * 1024);
  const twentyFiveMb = validateFileBatch(
    [],
    [{ name: 'large_deck.pdf', size: 25 * 1024 * 1024 }],
    {
      allowedExtensions: SOURCE_ALLOWED_EXTENSIONS,
      maxFiles: MAX_SOURCE_FILES_PER_JOB,
      maxFileBytes: MAX_SOURCE_FILE_BYTES,
      maxTotalBytes: MAX_SOURCE_BATCH_BYTES,
    }
  );
  assert.equal(twentyFiveMb.accepted.length, 1);
  assert.equal(twentyFiveMb.rejected.length, 0);

  const oversized = validateFileBatch(
    [],
    [{ name: 'huge.pdf', size: MAX_SOURCE_FILE_BYTES + 1 }],
    {
      allowedExtensions: SOURCE_ALLOWED_EXTENSIONS,
      maxFiles: MAX_SOURCE_FILES_PER_JOB,
      maxFileBytes: MAX_SOURCE_FILE_BYTES,
      maxTotalBytes: MAX_SOURCE_BATCH_BYTES,
    }
  );
  assert.equal(oversized.accepted.length, 0);
  assert.match(oversized.rejected[0].reason, /Exceeds per-file limit of 30\.00 MB/);
});

test('deriveNoteTitleFromFilename formats readable titles', () => {
  assert.equal(deriveNoteTitleFromFilename('cell_biology-chapter_2.pptx'), 'Cell biology chapter 2');
  assert.equal(deriveNoteTitleFromFilename('___.txt'), 'Untitled Study Notes');
  assert.equal(deriveNoteTitleFromFilename('.hidden'), 'Hidden');
});

test('formatFileSize formats bytes, KB, and MB cleanly', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');
});

test('validateQuizConfig enforces 5-50 range and at least one question type', () => {
  assert.equal(
    validateQuizConfig({ questionCount: 10, selectedTypes: ['multiple_choice'] }).valid,
    true
  );
  assert.equal(
    validateQuizConfig({ questionCount: 4, selectedTypes: ['multiple_choice'] }).valid,
    false
  );
  assert.equal(
    validateQuizConfig({ questionCount: 51, selectedTypes: ['multiple_choice'] }).valid,
    false
  );
  assert.equal(
    validateQuizConfig({ questionCount: 10, selectedTypes: [] }).valid,
    false
  );
});
