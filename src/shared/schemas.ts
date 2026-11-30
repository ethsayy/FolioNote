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

export const noteCreationOptionsSchema = z.object({
  title: z.string().trim().min(1).max(160),
  formattingProfileId: z.string().min(1),
  groupId: z.string().uuid().nullable().optional(),
  newGroupName: z.string().trim().max(60).optional(),
  translateToEnglish: z.boolean().default(false),
});

export type NoteCreationOptions = z.infer<typeof noteCreationOptionsSchema>;

