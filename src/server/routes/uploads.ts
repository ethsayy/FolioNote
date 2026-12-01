import express, { Router } from 'express';
import {
  FORMATTING_ALLOWED_EXTENSIONS,
  getFileExtension,
  MAX_SOURCE_FILE_BYTES,
  SOURCE_ALLOWED_EXTENSIONS,
} from '../../shared/fileValidation';
import {
  ocrResultUpdateSchema,
  uploadIntentRequestSchema,
} from '../../shared/schemas';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import type { AuthRepository } from '../db/types';
import type { WorkspaceRepository } from '../db/workspaceRepo';
import { createRequireAuth } from '../middleware/auth';
import { parseDocumentBuffer } from '../parsers/documentParser';
import { mimeTypeFromAssetName, validateAssetFileName } from '../parsers/embeddedImages';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uploadLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(60, 60_000));

export function createUploadsRouter(
  authRepo: AuthRepository,
  workspaceRepo: WorkspaceRepository
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authRepo);

  router.post('/uploads/intent', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const limitCheck = uploadLimiter.check(`upload-intent:${userId}`);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: `Too many upload requests. Try again in ${limitCheck.retryAfterSeconds}s.`,
        });
        return;
      }

      const parsed = uploadIntentRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid upload metadata.',
        });
        return;
      }

      const { purpose, fileName, mimeType, sizeBytes } = parsed.data;
      const ext = getFileExtension(fileName);
      const allowed: readonly string[] =
        purpose === 'formatting_reference'
          ? FORMATTING_ALLOWED_EXTENSIONS
          : SOURCE_ALLOWED_EXTENSIONS;

      if (!ext || !allowed.includes(ext)) {
        res.status(400).json({
          error: `Unsupported file format (${ext || 'unknown'}). Allowed: ${allowed.join(', ')}.`,
        });
        return;
      }

      if (sizeBytes > MAX_SOURCE_FILE_BYTES) {
        res.status(400).json({
          error: `File exceeds the maximum limit of ${(MAX_SOURCE_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB.`,
        });
        return;
      }

      const { record, target } = await workspaceRepo.createUploadIntent({
        userId,
        purpose,
        originalName: fileName,
        mimeType,
        sizeBytes,
        extension: ext,
      });

      res.status(201).json({
        upload: record,
        uploadTarget: target,
      });
    } catch (error) {
      next(error);
    }
  });

  // Local-dev signed upload target (only active when WorkspaceRepository implements saveLocalUploadBytes)
  router.put(
    '/uploads/local/:uploadId',
    requireAuth,
    express.raw({ type: '*/*', limit: '31mb' }),
    async (req, res, next) => {
      try {
        if (!workspaceRepo.saveLocalUploadBytes) {
          res.status(404).json({ error: 'Local upload endpoint is disabled in Supabase mode.' });
          return;
        }

        const token = typeof req.query.token === 'string' ? req.query.token : '';
        if (!token) {
          res.status(403).json({ error: 'Missing signed upload token.' });
          return;
        }

        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (bytes.length === 0) {
          res.status(400).json({ error: 'Uploaded file payload is empty.' });
          return;
        }
        if (bytes.length > MAX_SOURCE_FILE_BYTES) {
          res.status(413).json({ error: 'Uploaded file exceeds maximum allowed size.' });
          return;
        }

        await workspaceRepo.saveLocalUploadBytes({
          uploadId: req.params.uploadId,
          userId: req.auth!.user.id,
          token,
          bytes,
        });

        res.json({ ok: true });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Upload failed.';
        if (/token|access denied|not found/i.test(msg)) {
          res.status(403).json({ error: msg });
          return;
        }
        next(error);
      }
    }
  );

  router.post('/uploads/:uploadId/parse', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const upload = await workspaceRepo.findUploadByIdForUser(req.params.uploadId, userId);
      if (!upload) {
        res.status(404).json({ error: 'Upload not found.' });
        return;
      }

      let bytes: Buffer;
      try {
        bytes = await workspaceRepo.readUploadBytes(upload);
      } catch (err) {
        await workspaceRepo.updateUploadStatus({
          uploadId: upload.id,
          userId,
          processingStatus: 'failed',
        });
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Uploaded file not found in storage.',
        });
        return;
      }

      if (bytes.length > MAX_SOURCE_FILE_BYTES) {
        await workspaceRepo.updateUploadStatus({
          uploadId: upload.id,
          userId,
          processingStatus: 'failed',
        });
        res.status(400).json({
          error: `Stored file exceeds the ${(MAX_SOURCE_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB size limit.`,
        });
        return;
      }

      try {
        const parsed = await parseDocumentBuffer({
          buffer: bytes,
          fileName: upload.originalName,
          mimeType: upload.mimeType,
        });

        const { extractedImages, ...parsedSummary } = parsed;
        if (extractedImages.length > 0) {
          await workspaceRepo.saveUploadAssets({
            userId,
            uploadId: upload.id,
            assets: extractedImages.map((img) => ({
              fileName: img.fileName,
              mimeType: img.mimeType,
              bytes: img.bytes,
            })),
          });
        }

        const embeddedImages = extractedImages.map((img) => ({
          id: img.id,
          fileName: img.fileName,
          mimeType: img.mimeType,
          width: img.width,
          height: img.height,
          ...(img.contextHint ? { contextHint: img.contextHint } : {}),
          url: `/api/uploads/${upload.id}/assets/${img.fileName}`,
        }));

        const updated = await workspaceRepo.updateUploadStatus({
          uploadId: upload.id,
          userId,
          processingStatus: 'parsed',
          extractedText: parsed.text,
        });

        res.json({
          upload: updated,
          parsed: {
            ...parsedSummary,
            embeddedImages,
          },
        });
      } catch (parseErr) {
        await workspaceRepo.updateUploadStatus({
          uploadId: upload.id,
          userId,
          processingStatus: 'failed',
        });
        res.status(422).json({
          error:
            parseErr instanceof Error
              ? parseErr.message
              : `Failed to parse ${upload.originalName}.`,
        });
      }
    } catch (error) {
      next(error);
    }
  });

  router.get('/uploads/:uploadId/assets/:assetName', requireAuth, async (req, res, next) => {
    try {
      const uploadId = req.params.uploadId;
      if (!UUID_REGEX.test(uploadId)) {
        res.status(404).json({ error: 'Upload asset not found.' });
        return;
      }

      const safeAssetName = validateAssetFileName(req.params.assetName);
      if (!safeAssetName) {
        res.status(400).json({ error: 'Invalid asset filename.' });
        return;
      }

      const userId = req.auth!.user.id;
      const upload = await workspaceRepo.findUploadByIdForUser(uploadId, userId);
      if (!upload) {
        res.status(404).json({ error: 'Upload not found.' });
        return;
      }

      const assetBytes = await workspaceRepo.readUploadAssetBytes({
        userId,
        uploadId,
        fileName: safeAssetName,
      });
      if (!assetBytes) {
        res.status(404).json({ error: 'Upload asset not found.' });
        return;
      }

      res.setHeader('Content-Type', mimeTypeFromAssetName(safeAssetName));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(assetBytes);
    } catch (error) {
      next(error);
    }
  });

  router.patch('/uploads/:uploadId/ocr', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const upload = await workspaceRepo.findUploadByIdForUser(req.params.uploadId, userId);
      if (!upload) {
        res.status(404).json({ error: 'Upload not found.' });
        return;
      }

      const parsed = ocrResultUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid OCR payload.',
        });
        return;
      }

      const updated = await workspaceRepo.updateUploadStatus({
        uploadId: upload.id,
        userId,
        processingStatus: 'parsed',
        ocrText: parsed.data.ocrText.trim(),
      });

      res.json({ upload: updated });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/uploads/:uploadId', requireAuth, async (req, res, next) => {
    try {
      const removed = await workspaceRepo.deleteUpload(req.params.uploadId, req.auth!.user.id);
      if (!removed) {
        res.status(404).json({ error: 'Upload not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
