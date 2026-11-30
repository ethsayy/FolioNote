export const SOURCE_ALLOWED_EXTENSIONS = [
  '.pptx',
  '.docx',
  '.pdf',
  '.txt',
  '.md',
  '.png',
  '.jpg',
  '.jpeg',
] as const;

export const FORMATTING_ALLOWED_EXTENSIONS = [
  '.pptx',
  '.docx',
  '.pdf',
  '.txt',
  '.md',
] as const;

export const MAX_SOURCE_FILE_BYTES = 30 * 1024 * 1024; // 30 MB per file
export const MAX_SOURCE_BATCH_BYTES = 60 * 1024 * 1024; // 60 MB combined batch
export const MAX_SOURCE_FILES_PER_JOB = 10;
export const MAX_FORMATTING_FILES_PER_PROFILE = 10;

export const QUIZ_QUESTION_TYPES = [
  { id: 'multiple_choice', label: 'Multiple choice', description: 'One correct option and plausible distractors' },
  { id: 'fill_in_blank', label: 'Fill in the blanks', description: 'Unambiguous missing term or phrase' },
  { id: 'enumeration', label: 'Enumeration', description: 'List expected items with clear partial-credit rules' },
  { id: 'identification', label: 'Identification', description: 'Direct concept or term recall with answer key' },
] as const;

export type QuizQuestionTypeId = (typeof QUIZ_QUESTION_TYPES)[number]['id'];

export interface FileCandidate {
  name: string;
  size: number;
  type?: string;
}

export interface RejectedFileInfo {
  fileName: string;
  reason: string;
}

export interface FileBatchValidationResult<T extends FileCandidate> {
  accepted: T[];
  rejected: RejectedFileInfo[];
}

export function getFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return '';
  }
  return trimmed.slice(lastDot);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function deriveNoteTitleFromFilename(fileName: string): string {
  const ext = getFileExtension(fileName);
  const base = ext ? fileName.slice(0, fileName.length - ext.length) : fileName;
  const cleaned = base
    .replace(/^\.+/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Untitled Study Notes';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function validateFileBatch<T extends FileCandidate>(
  existing: readonly T[],
  incoming: readonly T[],
  options: {
    allowedExtensions: readonly string[];
    maxFiles: number;
    maxFileBytes: number;
    maxTotalBytes?: number;
  }
): FileBatchValidationResult<T> {
  const accepted: T[] = [];
  const rejected: RejectedFileInfo[] = [];

  const seenNames = new Set(existing.map((f) => `${f.name.toLowerCase()}::${f.size}`));
  let runningCount = existing.length;
  let runningBytes = existing.reduce((sum, f) => sum + f.size, 0);

  for (const file of incoming) {
    const ext = getFileExtension(file.name);

    if (!ext || !options.allowedExtensions.includes(ext)) {
      rejected.push({
        fileName: file.name,
        reason: `Unsupported file type (${ext || 'unknown'}). Allowed: ${options.allowedExtensions.join(', ')}.`,
      });
      continue;
    }

    if (file.size <= 0) {
      rejected.push({
        fileName: file.name,
        reason: 'File appears to be empty (0 bytes).',
      });
      continue;
    }

    if (file.size > options.maxFileBytes) {
      rejected.push({
        fileName: file.name,
        reason: `Exceeds per-file limit of ${formatFileSize(options.maxFileBytes)}.`,
      });
      continue;
    }

    const dedupeKey = `${file.name.toLowerCase()}::${file.size}`;
    if (seenNames.has(dedupeKey)) {
      rejected.push({
        fileName: file.name,
        reason: 'This file is already selected.',
      });
      continue;
    }

    if (runningCount >= options.maxFiles) {
      rejected.push({
        fileName: file.name,
        reason: `Maximum of ${options.maxFiles} files allowed.`,
      });
      continue;
    }

    if (
      options.maxTotalBytes !== undefined &&
      runningBytes + file.size > options.maxTotalBytes
    ) {
      rejected.push({
        fileName: file.name,
        reason: `Exceeds combined batch limit of ${formatFileSize(options.maxTotalBytes)}.`,
      });
      continue;
    }

    seenNames.add(dedupeKey);
    runningCount += 1;
    runningBytes += file.size;
    accepted.push(file);
  }

  return { accepted, rejected };
}

export function validateQuizConfig(input: {
  questionCount: number;
  selectedTypes: readonly QuizQuestionTypeId[];
}): { valid: boolean; error: string | null } {
  if (!Number.isInteger(input.questionCount) || input.questionCount < 5 || input.questionCount > 50) {
    return { valid: false, error: 'Question count must be between 5 and 50.' };
  }
  if (input.selectedTypes.length === 0) {
    return { valid: false, error: 'Select at least one question type.' };
  }
  return { valid: true, error: null };
}

export function formatUtcResetTime(now: Date = new Date()): string {
  const nextMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)
  );
  const diffMs = Math.max(0, nextMidnight.getTime() - now.getTime());
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  return `${hours}h ${minutes}m (00:00 UTC)`;
}
