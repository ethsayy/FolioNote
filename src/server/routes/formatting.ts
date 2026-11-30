import { Router } from 'express';
import {
  FORMATTING_ALLOWED_EXTENSIONS,
  getFileExtension,
} from '../../shared/fileValidation';
import {
  analyzeFormattingProfileSchema,
  createFormattingProfileSchema,
  updateFormattingProfileSchema,
} from '../../shared/schemas';
import { analyzeFormattingStyleWithGemini } from '../ai/formattingAnalyzer';
import { GeminiConfigurationError, GeminiUpstreamError } from '../ai/geminiClient';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import type { AuthRepository } from '../db/types';
import type { StoredUploadRecord, WorkspaceRepository } from '../db/workspaceRepo';
import { runBuiltinReferenceImport } from '../formatting/builtinReferences';
import { createRequireAuth } from '../middleware/auth';
import { parseDocumentBuffer } from '../parsers/documentParser';

const builtinImportLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(6, 60_000));
const analyzeLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(12, 60_000));

async function loadAndVerifyFormattingUploads(
  workspaceRepo: WorkspaceRepository,
  userId: string,
  uploadIds: string[]
): Promise<{
  uploads: StoredUploadRecord[];
  samples: Array<{ fileName: string; extractedText: string }>;
  errors: string[];
}> {
  const uniqueIds = Array.from(new Set(uploadIds));
  if (uniqueIds.length === 0 || uniqueIds.length > 10) {
    throw new Error('Select between 1 and 10 reference files.');
  }

  const uploads: StoredUploadRecord[] = [];
  const samples: Array<{ fileName: string; extractedText: string }> = [];
  const errors: string[] = [];

  for (const id of uniqueIds) {
    const upload = await workspaceRepo.findUploadByIdForUser(id, userId);
    if (!upload) {
      throw new Error('One or more selected reference uploads were not found or belong to another user.');
    }

    const ext = getFileExtension(upload.originalName);
    if (!ext || !(FORMATTING_ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new Error(
        `Reference file ${upload.originalName} has unsupported format (${ext || 'unknown'}). Allowed: DOCX, PPTX, PDF, TXT, MD.`
      );
    }

    const bytes = await workspaceRepo.readUploadBytes(upload);
    const parsed = await parseDocumentBuffer({
      buffer: bytes,
      fileName: upload.originalName,
      mimeType: upload.mimeType,
    });

    uploads.push(upload);
    if (parsed.text.trim()) {
      samples.push({
        fileName: upload.originalName,
        extractedText: parsed.text,
      });
    } else {
      errors.push(`${upload.originalName}: no selectable text extracted for formatting analysis.`);
    }
  }

  return { uploads, samples, errors };
}

export function createFormattingRouter(
  authRepo: AuthRepository,
  workspaceRepo: WorkspaceRepository
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authRepo);

  router.get('/formatting/profiles', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const [builtinProfile, customProfiles] = await Promise.all([
        workspaceRepo.getBuiltinFormattingProfile(),
        workspaceRepo.listUserFormattingProfiles(userId),
      ]);

      res.json({ builtinProfile, customProfiles });
    } catch (error) {
      next(error);
    }
  });

  router.post('/formatting/builtin/import', requireAuth, async (req, res, next) => {
    try {
      const rateCheck = builtinImportLimiter.check(`builtin-import:${req.auth!.user.id}`);
      if (!rateCheck.allowed) {
        res.status(429).json({
          error: `Please wait ${rateCheck.retryAfterSeconds}s before re-running reference import.`,
        });
        return;
      }

      const result = await runBuiltinReferenceImport();
      const builtinProfile = await workspaceRepo.upsertBuiltinFormattingProfile({
        profileJson: result.profileJson,
        referenceStatuses: result.statuses,
      });

      res.json({
        builtinProfile,
        summary: {
          importedCount: result.importedCount,
          inaccessibleCount: result.inaccessibleCount,
          failedParseCount: result.failedParseCount,
          geminiAnalyzed: result.geminiAnalyzed,
          analysisMessage: result.analysisMessage,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/formatting/profiles/analyze', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const rateCheck = analyzeLimiter.check(`analyze-profile:${userId}`);
      if (!rateCheck.allowed) {
        res.status(429).json({
          error: `Too many analysis requests. Try again in ${rateCheck.retryAfterSeconds}s.`,
        });
        return;
      }

      const parsedReq = analyzeFormattingProfileSchema.safeParse(req.body);
      if (!parsedReq.success) {
        res.status(400).json({
          error: parsedReq.error.issues[0]?.message ?? 'Invalid profile analysis request.',
        });
        return;
      }

      let loaded;
      try {
        loaded = await loadAndVerifyFormattingUploads(
          workspaceRepo,
          userId,
          parsedReq.data.uploadIds
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Reference file validation failed.',
        });
        return;
      }

      if (loaded.samples.length === 0) {
        res.status(422).json({
          error:
            loaded.errors[0] ??
            'None of the uploaded reference files contained extractable text for style analysis.',
        });
        return;
      }

      try {
        const draftProfileJson = await analyzeFormattingStyleWithGemini({
          profileName: parsedReq.data.name,
          samples: loaded.samples,
          includeExamples: parsedReq.data.includeExamples,
          includeSummary: parsedReq.data.includeSummary,
        });

        res.json({
          draftProfileJson,
          analyzedFiles: loaded.samples.map((s) => s.fileName),
          warnings: loaded.errors,
        });
      } catch (err) {
        if (err instanceof GeminiConfigurationError) {
          res.status(503).json({ error: err.message });
          return;
        }
        if (err instanceof GeminiUpstreamError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        throw err;
      }
    } catch (error) {
      next(error);
    }
  });

  router.post('/formatting/profiles', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const parsedReq = createFormattingProfileSchema.safeParse(req.body);
      if (!parsedReq.success) {
        res.status(400).json({
          error: parsedReq.error.issues[0]?.message ?? 'Invalid custom formatting profile payload.',
        });
        return;
      }

      let loaded;
      try {
        loaded = await loadAndVerifyFormattingUploads(
          workspaceRepo,
          userId,
          parsedReq.data.uploadIds
        );
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Reference file verification failed.',
        });
        return;
      }

      const profile = await workspaceRepo.createCustomFormattingProfile({
        userId,
        name: parsedReq.data.name,
        profileJson: parsedReq.data.profileJson,
        uploads: loaded.uploads,
      });

      res.status(201).json({ profile });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/formatting/profiles/:profileId', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const parsedReq = updateFormattingProfileSchema.safeParse(req.body);
      if (!parsedReq.success) {
        res.status(400).json({
          error: parsedReq.error.issues[0]?.message ?? 'Invalid profile update payload.',
        });
        return;
      }

      let replacementUploads: StoredUploadRecord[] | undefined;
      if (parsedReq.data.uploadIds) {
        try {
          const loaded = await loadAndVerifyFormattingUploads(
            workspaceRepo,
            userId,
            parsedReq.data.uploadIds
          );
          replacementUploads = loaded.uploads;
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Replacement reference validation failed.',
          });
          return;
        }
      }

      const updated = await workspaceRepo.updateCustomFormattingProfile({
        profileId: req.params.profileId,
        userId,
        name: parsedReq.data.name,
        profileJson: parsedReq.data.profileJson,
        replacementUploads,
      });

      if (!updated) {
        res.status(404).json({ error: 'Formatting profile not found.' });
        return;
      }

      res.json({ profile: updated });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/formatting/profiles/:profileId', requireAuth, async (req, res, next) => {
    try {
      const deleted = await workspaceRepo.deleteCustomFormattingProfile(
        req.params.profileId,
        req.auth!.user.id
      );
      if (!deleted) {
        res.status(404).json({ error: 'Formatting profile not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
