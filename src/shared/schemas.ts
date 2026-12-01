import { z } from 'zod';

export type ThemeMode = 'light' | 'dark';

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeRecoveryKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const themeSchema = z.enum(['light', 'dark']);

export const usernameSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => v.length >= 3, 'Username must be at least 3 characters.')
  .refine((v) => v.length <= 32, 'Username must be 32 characters or fewer.')
  .refine((v) => !v.includes('@'), 'Use a username only, not an email address.')
  .refine(
    (v) => /^[a-zA-Z0-9_.-]+$/.test(v),
    'Username may only contain letters, numbers, underscores, hyphens, and periods.'
  )
  .transform((v) => normalizeUsername(v));

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be 128 characters or fewer.')
  .refine(
    (v) => /[a-zA-Z]/.test(v) && /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(v),
    'Password must include at least one letter and one number or symbol.'
  );

export const registerSchema = z
  .object({
    username: usernameSchema,
    password: passwordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your password.'),
    theme: themeSchema.optional().default('light'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export const loginSchema = z.object({
  username: z
    .string()
    .transform((v) => normalizeUsername(v))
    .refine((v) => v.length >= 1, 'Username is required.'),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const recoverPasswordSchema = z
  .object({
    username: z
      .string()
      .transform((v) => normalizeUsername(v))
      .refine((v) => v.length >= 1, 'Username is required.'),
    recoveryKey: z
      .string()
      .transform((v) => normalizeRecoveryKey(v))
      .refine((v) => v.length >= 16, 'Enter your full recovery key.'),
    newPassword: passwordSchema,
    confirmNewPassword: z.string().min(1, 'Please confirm your new password.'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'New passwords do not match.',
    path: ['confirmNewPassword'],
  });

export const updateThemeSchema = z.object({
  theme: themeSchema,
});

export const rotateRecoveryKeySchema = z.object({
  password: z.string().min(1, 'Current password is required.').max(128),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Current password is required.').max(128),
  usernameConfirmation: z
    .string()
    .transform((v) => normalizeUsername(v))
    .refine((v) => v.length >= 1, 'Type your username to confirm deletion.'),
  confirmPermanentDeletion: z
    .boolean()
    .refine((v) => v === true, 'Confirm that you understand account deletion is permanent.'),
});

export interface PublicUser {
  id: string;
  username: string;
  createdAt: string;
}

export interface UserProfile {
  userId: string;
  theme: ThemeMode;
  updatedAt: string;
}

export const BILINGUAL_TRANSLATION_RULE =
  'Translate non-English source material into English study notes while preserving key original terms in parentheses after their English translation, for example: good (galing).';

export const formattingProfileJsonSchema = z.object({
  name: z.string().trim().min(1, 'Profile name is required.').max(80, 'Profile name must be 80 characters or fewer.'),
  headingHierarchy: z.array(z.string().trim().min(1).max(60)).min(1).max(8),
  organization: z.string().trim().min(1).max(160),
  definitions: z.string().trim().min(1).max(200),
  lists: z.array(z.string().trim().min(1).max(40)).min(1).max(6),
  examples: z.boolean(),
  tables: z.string().trim().min(1).max(200),
  summarySection: z.boolean(),
  tone: z.string().trim().min(1).max(160),
  formattingRules: z.array(z.string().trim().min(1).max(180)).min(1).max(15),
});

export type FormattingProfileJson = z.infer<typeof formattingProfileJsonSchema>;

export const builtinReferenceStatusSchema = z.object({
  index: z.number().int().min(1).max(10),
  docId: z.string().min(1),
  label: z.string().min(1),
  url: z.string().url(),
  status: z.enum(['imported', 'inaccessible', 'failed to parse']),
  detail: z.string().max(300).optional(),
  charCount: z.number().int().min(0).optional(),
  headingCount: z.number().int().min(0).optional(),
});

export type BuiltinReferenceStatus = z.infer<typeof builtinReferenceStatusSchema>;

export interface FormattingFileSummary {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface FormattingProfileRecord {
  id: string;
  userId: string | null;
  name: string;
  isBuiltin: boolean;
  profileJson: FormattingProfileJson;
  referenceStatuses?: BuiltinReferenceStatus[];
  files: FormattingFileSummary[];
  createdAt: string;
  updatedAt: string;
}

export const uploadIntentPurposeSchema = z.enum(['source_material', 'formatting_reference']);
export type UploadPurpose = z.infer<typeof uploadIntentPurposeSchema>;

export const uploadIntentRequestSchema = z.object({
  purpose: uploadIntentPurposeSchema,
  fileName: z.string().trim().min(1, 'File name is required.').max(255),
  mimeType: z.string().trim().max(160).default('application/octet-stream'),
  sizeBytes: z.number().int().positive('File must be larger than 0 bytes.'),
});

export const ocrResultUpdateSchema = z.object({
  ocrText: z.string().max(400_000, 'OCR text exceeds maximum size.'),
  confidence: z.number().min(0).max(100).optional(),
  pagesProcessed: z.number().int().min(0).max(50).optional(),
});

export const analyzeFormattingProfileSchema = z.object({
  name: z.string().trim().min(1, 'Profile name is required.').max(80),
  uploadIds: z
    .array(z.string().uuid())
    .min(1, 'Upload at least one reference file.')
    .max(10, 'Maximum 10 reference files per profile.'),
  includeExamples: z.boolean().default(true),
  includeSummary: z.boolean().default(true),
});

export const createFormattingProfileSchema = z.object({
  name: z.string().trim().min(1, 'Profile name is required.').max(80),
  profileJson: formattingProfileJsonSchema,
  uploadIds: z
    .array(z.string().uuid())
    .min(1, 'Attach at least one reference file.')
    .max(10, 'Maximum 10 reference files per profile.'),
});

export const updateFormattingProfileSchema = z.object({
  name: z.string().trim().min(1, 'Profile name is required.').max(80).optional(),
  profileJson: formattingProfileJsonSchema.optional(),
  uploadIds: z
    .array(z.string().uuid())
    .min(1, 'Attach at least one reference file.')
    .max(10, 'Maximum 10 reference files per profile.')
    .optional(),
});

export const customInstructionsSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => v.length <= 1500, 'Custom instructions must be 1,500 characters or fewer.')
  .transform((v) => (v.length > 0 ? v : undefined))
  .optional();

export const noteCreationOptionsSchema = z.object({
  title: z.string().trim().min(1).max(160),
  formattingProfileId: z.string().min(1),
  groupId: z.string().uuid().nullable().optional(),
  newGroupName: z.string().trim().max(60).optional(),
  translateToEnglish: z.boolean().default(false),
  includeImages: z.boolean().default(false),
  customInstructions: customInstructionsSchema,
});

export type NoteCreationOptions = z.infer<typeof noteCreationOptionsSchema>;

// ---------------------------------------------------------------------------
// Phase 4: Structured Study Notes, Tiptap Editor JSON, Groups & Quota
// ---------------------------------------------------------------------------

export const studyNoteSourceRefSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  page: z.number().int().positive().optional(),
  slide: z.number().int().positive().optional(),
});

export type StudyNoteSourceRef = z.infer<typeof studyNoteSourceRefSchema>;

export const studyNoteBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('paragraph'),
    text: z.string().trim().min(1).max(12_000),
  }),
  z.object({
    type: z.literal('bulletList'),
    items: z.array(z.string().trim().min(1).max(2_000)).min(1).max(80),
  }),
  z.object({
    type: z.literal('numberedList'),
    items: z.array(z.string().trim().min(1).max(2_000)).min(1).max(80),
  }),
  z.object({
    type: z.literal('definition'),
    term: z.string().trim().min(1).max(240),
    explanation: z.string().trim().min(1).max(4_000),
  }),
  z.object({
    type: z.literal('table'),
    headers: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
    rows: z.array(z.array(z.string().trim().max(1_000)).min(1).max(12)).min(1).max(60),
  }),
  z.object({
    type: z.literal('callout'),
    label: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(4_000),
  }),
  z.object({
    type: z.literal('image'),
    src: z.string().trim().min(1).max(2_048),
    alt: z.string().trim().min(1).max(300),
    caption: z.string().trim().max(300).optional(),
  }),
]);

export type StudyNoteBlock = z.infer<typeof studyNoteBlockSchema>;

export const studyNoteSectionSchema = z.object({
  heading: z.string().trim().min(1).max(240),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  blocks: z.array(studyNoteBlockSchema).min(1).max(250),
  sourceRefs: z.array(studyNoteSourceRefSchema).max(30).optional(),
});

export type StudyNoteSection = z.infer<typeof studyNoteSectionSchema>;

export const studyNoteSchema = z.object({
  version: z.literal(1).default(1),
  title: z.string().trim().min(1).max(180),
  subject: z.string().trim().max(120).optional(),
  sections: z.array(studyNoteSectionSchema).min(1).max(120),
  summary: z.string().trim().max(6_000).optional(),
  reviewPoints: z.array(z.string().trim().min(1).max(1_000)).max(40).optional(),
});

export type StudyNote = z.infer<typeof studyNoteSchema>;

export const sourceSegmentInputSchema = z.object({
  label: z.string().trim().min(1).max(120),
  text: z.string().max(250_000),
  pageNumber: z.number().int().positive().optional(),
  slideNumber: z.number().int().positive().optional(),
});

export const embeddedDocumentImageMetaSchema = z.object({
  id: z.string().trim().min(1).max(64),
  fileName: z
    .string()
    .trim()
    .regex(/^img_[a-zA-Z0-9_-]{1,56}\.(png|jpg|jpeg|gif|webp)$/i, 'Invalid embedded asset filename.'),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  width: z.number().int().positive().max(12_000),
  height: z.number().int().positive().max(12_000),
  contextHint: z.string().trim().max(240).optional(),
  url: z
    .string()
    .trim()
    .regex(
      /^\/api\/uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/assets\/img_[a-zA-Z0-9_-]{1,56}\.(png|jpg|jpeg|gif|webp)$/i,
      'Invalid embedded asset URL.'
    ),
});

export type EmbeddedDocumentImageMeta = z.infer<typeof embeddedDocumentImageMetaSchema>;

export const generateNoteSourceInputSchema = z.object({
  uploadId: z.string().uuid(),
  fileName: z.string().trim().min(1).max(255),
  text: z.string().trim().min(1, 'Source material text cannot be empty.').max(400_000),
  segments: z.array(sourceSegmentInputSchema).max(200).optional(),
  embeddedImages: z.array(embeddedDocumentImageMetaSchema).max(120).optional(),
});

export const generateNotesRequestSchema = z.object({
  title: z.string().trim().min(1, 'Note title is required.').max(160),
  formattingProfileId: z.string().trim().min(1).max(100),
  groupId: z.string().uuid().nullable().optional(),
  newGroupName: z.string().trim().max(60).optional(),
  translateToEnglish: z.boolean().default(false),
  includeImages: z.boolean().default(false),
  customInstructions: customInstructionsSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'Idempotency key is required.')
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid idempotency key format.'),
  sources: z
    .array(generateNoteSourceInputSchema)
    .min(1, 'At least one extracted source file is required.')
    .max(10, 'Maximum 10 source files per generation job.'),
});

export type GenerateNotesRequest = z.infer<typeof generateNotesRequestSchema>;

export const createGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Group name is required.')
    .max(60, 'Group name must be 60 characters or fewer.'),
});

export const updateGroupSchema = createGroupSchema;

export interface TiptapMark {
  type: 'bold' | 'italic' | 'underline' | 'code';
}

export interface TiptapNode {
  type: string;
  attrs?: Record<string, string | number | boolean | null>;
  marks?: TiptapMark[];
  text?: string;
  content?: TiptapNode[];
}

export interface TiptapDoc {
  type: 'doc';
  content: TiptapNode[];
}

export const tiptapDocSchema = z
  .object({
    type: z.literal('doc'),
    content: z.array(z.record(z.string(), z.unknown())).max(5000),
  })
  .passthrough()
  .refine(
    (doc) => JSON.stringify(doc).length <= 1_500_000,
    'Note content exceeds the 1.5 MB structured document limit.'
  );

export const updateNoteRequestSchema = z
  .object({
    title: z.string().trim().min(1, 'Note title cannot be empty.').max(160).optional(),
    groupId: z.string().uuid().nullable().optional(),
    editorJson: tiptapDocSchema.optional(),
    expectedRevision: z.number().int().min(1),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.groupId !== undefined ||
      data.editorJson !== undefined,
    'At least one note field must be provided to save.'
  );

export const bulkNoteIdsSchema = z.object({
  noteIds: z
    .array(z.string().uuid())
    .min(1, 'Select at least one note.')
    .max(100, 'Bulk actions are limited to 100 notes at a time.'),
});

export const bulkMoveNotesSchema = bulkNoteIdsSchema.extend({
  groupId: z.string().uuid().nullable(),
});

export interface StudyGroupRecord {
  id: string;
  userId: string;
  name: string;
  noteCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface NoteSourceRefEntry extends StudyNoteSourceRef {
  sectionHeading?: string;
}

export interface NoteRecord {
  id: string;
  userId: string;
  groupId: string | null;
  groupName: string | null;
  title: string;
  subject: string | null;
  editorJson: TiptapDoc;
  studyNoteJson: StudyNote | null;
  sourceRefs: NoteSourceRefEntry[];
  formattingProfileId: string | null;
  formattingProfileName: string;
  translatedToEnglish: boolean;
  docxStoragePath: string | null;
  docxExportStatus: 'pending' | 'ready' | 'failed';
  docxExportError: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface NoteSummaryRecord {
  id: string;
  userId: string;
  groupId: string | null;
  groupName: string | null;
  title: string;
  subject: string | null;
  formattingProfileName: string;
  translatedToEnglish: boolean;
  docxExportStatus: 'pending' | 'ready' | 'failed';
  sourceFileNames: string[];
  excerpt: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuotaStatus {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
  usageDateUtc: string;
  resetsAtUtc: string;
}

export interface DashboardSummary {
  quota: QuotaStatus;
  totalNotes: number;
  recentNotes: NoteSummaryRecord[];
  topGroups: StudyGroupRecord[];
  groups: StudyGroupRecord[];
}

// ---------------------------------------------------------------------------
// Phase 6: Quiz Generation, Attempts, Scoring & Independent Quiz Quota
// ---------------------------------------------------------------------------

export const MAX_QUIZ_SOURCE_CHARS = 120_000;

export const quizQuestionTypeSchema = z.enum([
  'multiple_choice',
  'fill_in_blank',
  'enumeration',
  'identification',
]);

export type QuizQuestionType = z.infer<typeof quizQuestionTypeSchema>;

const baseQuizQuestionFields = {
  id: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(1500),
  explanation: z.string().trim().min(1).max(2000),
  sourceNoteId: z.string().uuid(),
  sourceNoteTitle: z.string().trim().min(1).max(180),
};

export const multipleChoiceQuestionSchema = z.object({
  ...baseQuizQuestionFields,
  type: z.literal('multiple_choice'),
  options: z.array(z.string().trim().min(1).max(500)).min(3).max(5),
  correctOptionIndex: z.number().int().min(0).max(4),
}).refine((q) => q.correctOptionIndex < q.options.length, {
  message: 'correctOptionIndex must refer to an existing option.',
  path: ['correctOptionIndex'],
});

export const fillInBlankQuestionSchema = z.object({
  ...baseQuizQuestionFields,
  type: z.literal('fill_in_blank'),
  acceptedAnswers: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
});

export const enumerationQuestionSchema = z.object({
  ...baseQuizQuestionFields,
  type: z.literal('enumeration'),
  expectedItems: z.array(z.string().trim().min(1).max(300)).min(2).max(12),
  partialCreditRule: z.string().trim().min(1).max(500),
  orderMatters: z.boolean().default(false),
});

export const identificationQuestionSchema = z.object({
  ...baseQuizQuestionFields,
  type: z.literal('identification'),
  acceptedAnswers: z.array(z.string().trim().min(1).max(300)).min(1).max(12),
});

export const quizQuestionSchema = z.discriminatedUnion('type', [
  multipleChoiceQuestionSchema,
  fillInBlankQuestionSchema,
  enumerationQuestionSchema,
  identificationQuestionSchema,
]);

export type QuizQuestion = z.infer<typeof quizQuestionSchema>;

export const generateQuizRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  noteIds: z
    .array(z.string().uuid())
    .min(1, 'Select at least one note to generate a quiz.')
    .max(20, 'Select at most 20 notes per quiz.'),
  questionCount: z
    .number()
    .int()
    .min(5, 'Question count must be between 5 and 50.')
    .max(50, 'Question count must be between 5 and 50.'),
  questionTypes: z
    .array(quizQuestionTypeSchema)
    .min(1, 'Select at least one question type.')
    .max(4)
    .transform((types) => Array.from(new Set(types))),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'Idempotency key is required.')
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid idempotency key format.'),
});

export type GenerateQuizRequest = z.infer<typeof generateQuizRequestSchema>;

export const quizAnswerSubmissionSchema = z.object({
  questionId: z.string().trim().min(1).max(80),
  selectedOptionIndex: z.number().int().min(0).max(10).nullable().optional(),
  textAnswer: z.string().max(1000).optional(),
  itemAnswers: z.array(z.string().max(400)).max(20).optional(),
});

export type QuizAnswerSubmission = z.infer<typeof quizAnswerSubmissionSchema>;

export const submitQuizAttemptSchema = z.object({
  answers: z.array(quizAnswerSubmissionSchema).min(1).max(60),
});

export type SubmitQuizAttemptRequest = z.infer<typeof submitQuizAttemptSchema>;

export interface QuizQuestionForTaking {
  id: string;
  type: QuizQuestionType;
  prompt: string;
  sourceNoteId: string;
  sourceNoteTitle: string;
  options?: string[];
  expectedItemCount?: number;
  partialCreditRule?: string;
  orderMatters?: boolean;
}

export interface QuizQuestionGrade {
  questionId: string;
  type: QuizQuestionType;
  prompt: string;
  sourceNoteId: string;
  sourceNoteTitle: string;
  status: 'correct' | 'partial' | 'incorrect';
  pointsEarned: number;
  pointsPossible: number;
  explanation: string;
  options?: string[];
  selectedOptionIndex?: number | null;
  correctOptionIndex?: number;
  userTextAnswer?: string;
  acceptedAnswers?: string[];
  userItemAnswers?: string[];
  expectedItems?: string[];
  matchedItems?: boolean[];
  partialCreditRule?: string;
  orderMatters?: boolean;
}

export interface QuizAttemptPayload {
  answers: QuizAnswerSubmission[];
  earnedPoints: number;
  maxPoints: number;
  results: QuizQuestionGrade[];
}

export interface QuizAttemptSummary {
  id: string;
  quizId: string;
  score: number;
  earnedPoints: number;
  maxPoints: number;
  submittedAt: string;
}

export interface QuizAttemptRecord extends QuizAttemptSummary {
  userId: string;
  payload: QuizAttemptPayload;
}

export interface QuizRecord {
  id: string;
  userId: string;
  title: string;
  questionCount: number;
  questionTypes: QuizQuestionType[];
  questions: QuizQuestion[];
  sourceNoteIds: string[];
  sourceNoteTitles: string[];
  createdAt: string;
}

export interface QuizTakingRecord {
  id: string;
  userId: string;
  title: string;
  questionCount: number;
  questionTypes: QuizQuestionType[];
  questions: QuizQuestionForTaking[];
  sourceNoteIds: string[];
  sourceNoteTitles: string[];
  createdAt: string;
}

export interface QuizSummaryRecord {
  id: string;
  userId: string;
  title: string;
  questionCount: number;
  questionTypes: QuizQuestionType[];
  sourceNoteIds: string[];
  sourceNoteTitles: string[];
  attemptCount: number;
  latestScore: number | null;
  bestScore: number | null;
  lastAttemptAt: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Admin Account & Quota Management
// ---------------------------------------------------------------------------

export const adminBootstrapSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string().min(1, 'Please confirm the admin password.'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export const adminLoginSchema = z.object({
  username: z
    .string()
    .transform((v) => normalizeUsername(v))
    .refine((v) => v.length >= 1, 'Username is required.'),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const adminRotatePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(128),
    newPassword: passwordSchema,
    confirmNewPassword: z.string().min(1, 'Please confirm the new password.'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'New passwords do not match.',
    path: ['confirmNewPassword'],
  });

export const adminLimitTargetSchema = z.enum(['notes', 'quizzes', 'rate_limits', 'all']);
export type AdminLimitTarget = z.infer<typeof adminLimitTargetSchema>;

export const adminResetLimitsSchema = z.object({
  username: z
    .string()
    .transform((v) => normalizeUsername(v))
    .refine((v) => v.length >= 1, 'Username is required.'),
  target: adminLimitTargetSchema.default('all'),
});

export interface AdminUserLimitSummary {
  id: string;
  username: string;
  deletionStatus: 'active' | 'pending_deletion';
  createdAt: string;
  noteQuota: QuotaStatus;
  totalActiveNoteUsage: number;
  quizQuota: QuotaStatus;
  totalActiveQuizUsage: number;
}

export interface AdminSessionStatus {
  authenticated: boolean;
  admin: { username: string } | null;
  needsSetup: boolean;
  envPasswordConfigured: boolean;
  adminUsername: string;
  quotas: {
    dailyNoteQuota: number;
    dailyQuizQuota: number;
  };
}

// ---------------------------------------------------------------------------
// FolioNote 2.0 School / Canvas Integration (Safe Non-Secret DTOs & Schemas)
// ---------------------------------------------------------------------------

export const canvasManualConnectSchema = z.object({
  institutionUrl: z
    .string()
    .trim()
    .min(1, 'Canvas school URL is required.')
    .max(512, 'Canvas URL is too long.'),
  accessToken: z
    .string()
    .trim()
    .min(8, 'Canvas personal access token is required.')
    .max(1024, 'Canvas token exceeds maximum length.'),
  acknowledgedSelfUseOnly: z.literal(true, {
    message:
      'Confirm that you are connecting only your own Canvas account in this private development environment.',
  }),
  runInitialSync: z.boolean().optional().default(false),
});

export type CanvasManualConnectRequest = z.infer<typeof canvasManualConnectSchema>;

export const triggerSchoolSyncSchema = z
  .object({
    scope: z.enum(['full', 'core']).optional().default('full'),
  })
  .optional()
  .default({ scope: 'full' });

export type TriggerSchoolSyncRequest = z.infer<typeof triggerSchoolSyncSchema>;

export const disconnectSchoolSchema = z.object({
  purgeCache: z.boolean().default(true),
});

export type DisconnectSchoolRequest = z.infer<typeof disconnectSchoolSchema>;

export interface SchoolConnectionCapabilities {
  manualTokenEnabled: boolean;
  encryptionConfigured: boolean;
  oauthConfigured: boolean;
  allowedHosts: string[];
}

export const schoolAiPreferencesSchema = z.object({
  aiEstimatesEnabled: z.boolean(),
  acknowledgeDisclosure: z.boolean().optional(),
});

export type SchoolAiPreferencesRequest = z.infer<typeof schoolAiPreferencesSchema>;

export const requestAssignmentEstimateSchema = z
  .object({
    acknowledgeDisclosure: z.boolean().optional(),
  })
  .optional()
  .default({});

export type RequestAssignmentEstimateBody = z.infer<typeof requestAssignmentEstimateSchema>;

export const studentEstimateOverrideSchema = z.union([
  z.object({
    clearOverride: z.literal(true),
  }),
  z
    .object({
      clearOverride: z.literal(false).optional(),
      difficulty: z.coerce
        .number()
        .int('Difficulty must be a whole number between 1 and 5.')
        .min(1, 'Difficulty must be between 1 and 5.')
        .max(5, 'Difficulty must be between 1 and 5.'),
      minMinutes: z.coerce
        .number()
        .int('Minimum minutes must be a whole number.')
        .min(5, 'Minimum estimate must be at least 5 minutes.')
        .max(1440, 'Minimum estimate cannot exceed 1,440 minutes (24 hours).'),
      maxMinutes: z.coerce
        .number()
        .int('Maximum minutes must be a whole number.')
        .min(5, 'Maximum estimate must be at least 5 minutes.')
        .max(1440, 'Maximum estimate cannot exceed 1,440 minutes (24 hours).'),
    })
    .refine((val) => val.maxMinutes >= val.minMinutes, {
      message: 'Maximum minutes must be greater than or equal to minimum minutes.',
      path: ['maxMinutes'],
    }),
]);

export type StudentEstimateOverrideRequest = z.infer<typeof studentEstimateOverrideSchema>;

export const linkCourseNoteGroupSchema = z.object({
  groupId: z.string().uuid('Select a valid study notes group.'),
});

export type LinkCourseNoteGroupRequest = z.infer<typeof linkCourseNoteGroupSchema>;

