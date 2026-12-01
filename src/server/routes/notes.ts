import crypto from 'node:crypto';
import { Router } from 'express';
import { collectAllSourceRefs, studyNoteToTiptapDoc } from '../../shared/noteFormat';
import {
  bulkMoveNotesSchema,
  bulkNoteIdsSchema,
  createGroupSchema,
  generateNotesRequestSchema,
  updateGroupSchema,
  updateNoteRequestSchema,
  type FormattingProfileRecord,
  type TiptapDoc,
} from '../../shared/schemas';
import { sanitizeTiptapDoc } from '../../shared/tiptapSanitizer';
import { GeminiConfigurationError, GeminiUpstreamError } from '../ai/geminiClient';
import { generateStudyNoteWithGemini, type GenerateStudyNoteFn } from '../ai/noteGenerator';
import { registerUserRateLimiter, SlidingWindowRateLimiter } from '../auth/rateLimit';
import type { NotesRepository } from '../db/notesRepo';
import { ConflictError, type AuthRepository } from '../db/types';
import type { WorkspaceRepository } from '../db/workspaceRepo';
import type { ServerConfig } from '../env';
import { generateDocxBufferFromNote, sanitizeDocxFilename } from '../export/docxGenerator';
import { createRequireAuth } from '../middleware/auth';
import { mimeTypeFromAssetName, validateAssetFileName } from '../parsers/embeddedImages';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_ASSET_URL_REGEX =
  /^\/api\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/assets\/(img_[a-zA-Z0-9_-]{1,56}\.(?:png|jpg|jpeg|gif|webp))$/i;
const NOTE_ASSET_URL_REGEX =
  /^\/api\/notes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/assets\/(img_[a-zA-Z0-9_-]{1,56}\.(?:png|jpg|jpeg|gif|webp))$/i;

const generateRateLimiter = registerUserRateLimiter(new SlidingWindowRateLimiter(15, 60_000));

export interface NotesRouterDeps {
  generateStudyNote?: GenerateStudyNoteFn;
}

export function createNotesRouter(
  authRepo: AuthRepository,
  workspaceRepo: WorkspaceRepository,
  notesRepo: NotesRepository,
  config: ServerConfig,
  deps: NotesRouterDeps = {}
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(authRepo);
  const generateStudyNote = deps.generateStudyNote ?? generateStudyNoteWithGemini;

  router.get('/dashboard', requireAuth, async (req, res, next) => {
    try {
      const summary = await notesRepo.getDashboardSummary(
        req.auth!.user.id,
        config.dailyNoteQuota
      );
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });

  router.get('/groups', requireAuth, async (req, res, next) => {
    try {
      const groups = await notesRepo.listGroups(req.auth!.user.id);
      res.json({ groups });
    } catch (error) {
      next(error);
    }
  });

  router.post('/groups', requireAuth, async (req, res, next) => {
    try {
      const parsed = createGroupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid study group name.',
        });
        return;
      }

      const result = await notesRepo.createOrGetGroup(req.auth!.user.id, parsed.data.name);
      res.status(result.created ? 201 : 200).json(result);
    } catch (error) {
      if (error instanceof ConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.patch('/groups/:groupId', requireAuth, async (req, res, next) => {
    try {
      const parsed = updateGroupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid study group name.',
        });
        return;
      }

      const updated = await notesRepo.renameGroup({
        groupId: req.params.groupId,
        userId: req.auth!.user.id,
        name: parsed.data.name,
      });

      if (!updated) {
        res.status(404).json({ error: 'Study group not found.' });
        return;
      }
      res.json({ group: updated });
    } catch (error) {
      if (error instanceof ConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.delete('/groups/:groupId', requireAuth, async (req, res, next) => {
    try {
      const deleted = await notesRepo.deleteGroup({
        groupId: req.params.groupId,
        userId: req.auth!.user.id,
      });
      if (!deleted) {
        res.status(404).json({ error: 'Study group not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/notes', requireAuth, async (req, res, next) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : undefined;
      const rawGroup = typeof req.query.groupId === 'string' ? req.query.groupId : 'all';
      const rawSort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';
      const sort =
        rawSort === 'oldest' || rawSort === 'modified' || rawSort === 'alpha'
          ? rawSort
          : 'newest';
      const includeGroups = req.query.include === 'groups';

      if (includeGroups) {
        const [notes, groups] = await Promise.all([
          notesRepo.listNotesForUser(req.auth!.user.id, {
            search,
            groupId: rawGroup,
            sort,
          }),
          notesRepo.listGroups(req.auth!.user.id),
        ]);
        res.json({ notes, groups });
        return;
      }

      const notes = await notesRepo.listNotesForUser(req.auth!.user.id, {
        search,
        groupId: rawGroup,
        sort,
      });
      res.json({ notes });
    } catch (error) {
      next(error);
    }
  });

  router.post('/notes/bulk-move', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const parsed = bulkMoveNotesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid bulk move request.',
        });
        return;
      }

      if (parsed.data.groupId) {
        const ownedGroup = await notesRepo.getGroupByIdForUser(parsed.data.groupId, userId);
        if (!ownedGroup) {
          res.status(404).json({ error: 'Target study group was not found.' });
          return;
        }
      }

      const result = await notesRepo.moveNotesToGroup({
        noteIds: parsed.data.noteIds,
        userId,
        groupId: parsed.data.groupId,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/notes/bulk-delete', requireAuth, async (req, res, next) => {
    try {
      const parsed = bulkNoteIdsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid bulk delete request.',
        });
        return;
      }

      const result = await notesRepo.deleteNotesForUser({
        noteIds: parsed.data.noteIds,
        userId: req.auth!.user.id,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/notes/:noteId', requireAuth, async (req, res, next) => {
    try {
      const note = await notesRepo.getNoteByIdForUser(req.params.noteId, req.auth!.user.id);
      if (!note) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }
      res.json({ note });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/notes/:noteId', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const parsed = updateNoteRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid note update payload.',
        });
        return;
      }

      let sanitizedDoc: TiptapDoc | undefined;
      if (parsed.data.editorJson !== undefined) {
        try {
          sanitizedDoc = sanitizeTiptapDoc(parsed.data.editorJson);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid editor content.',
          });
          return;
        }
      }

      if (parsed.data.groupId) {
        const ownedGroup = await notesRepo.getGroupByIdForUser(parsed.data.groupId, userId);
        if (!ownedGroup) {
          res.status(404).json({ error: 'Selected study group was not found.' });
          return;
        }
      }

      const outcome = await notesRepo.updateNoteWithRevision({
        noteId: req.params.noteId,
        userId,
        expectedRevision: parsed.data.expectedRevision,
        title: parsed.data.title,
        groupId: parsed.data.groupId,
        editorJson: sanitizedDoc,
      });

      if (outcome.kind === 'not_found') {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }

      if (outcome.kind === 'conflict') {
        res.status(409).json({
          error: 'A newer revision of this note exists on the server.',
          currentNote: outcome.currentNote,
        });
        return;
      }

      let savedNote = outcome.note;

      const resolveNoteLocalImageBytes = async (src: string): Promise<Buffer | null> => {
        const match = src.match(NOTE_ASSET_URL_REGEX);
        if (!match) return null;
        const [, assetNoteId, rawAssetName] = match;
        if (assetNoteId !== savedNote.id) return null;
        const safeName = validateAssetFileName(rawAssetName);
        if (!safeName) return null;
        return notesRepo.readNoteAssetBytes({
          noteId: savedNote.id,
          userId,
          fileName: safeName,
        });
      };

      try {
        const docxBuffer = await generateDocxBufferFromNote({
          title: savedNote.title,
          editorJson: savedNote.editorJson,
          studyNote: savedNote.studyNoteJson,
          groupName: savedNote.groupName,
          formattingProfileName: savedNote.formattingProfileName,
          sourceRefs: savedNote.sourceRefs,
          translatedToEnglish: savedNote.translatedToEnglish,
          resolveImageBytes: resolveNoteLocalImageBytes,
        });

        savedNote = await notesRepo.saveDocxExport({
          noteId: savedNote.id,
          userId,
          revision: savedNote.revision,
          buffer: docxBuffer,
        });
      } catch (docxErr) {
        const msg =
          docxErr instanceof Error ? docxErr.message : 'DOCX regeneration failed.';
        savedNote =
          (await notesRepo.markDocxExportFailed({
            noteId: savedNote.id,
            userId,
            errorMessage: msg,
          })) ?? savedNote;
      }

      res.json({ note: savedNote });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/notes/:noteId', requireAuth, async (req, res, next) => {
    try {
      const result = await notesRepo.deleteNotesForUser({
        noteIds: [req.params.noteId],
        userId: req.auth!.user.id,
      });
      if (result.deletedCount === 0) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/notes/generate', requireAuth, async (req, res, next) => {
    const userId = req.auth!.user.id;
    let reservationId: string | null = null;

    try {
      const rateCheck = generateRateLimiter.check(`generate-notes:${userId}`);
      if (!rateCheck.allowed) {
        res.status(429).json({
          error: `Too many generation attempts. Wait ${rateCheck.retryAfterSeconds}s and try again.`,
        });
        return;
      }

      const parsedReq = generateNotesRequestSchema.safeParse(req.body);
      if (!parsedReq.success) {
        res.status(400).json({
          error: parsedReq.error.issues[0]?.message ?? 'Invalid note generation request.',
        });
        return;
      }

      const data = parsedReq.data;

      // 1. Verify ownership of every referenced upload ID before touching quota or Gemini
      for (const source of data.sources) {
        const ownedUpload = await workspaceRepo.findUploadByIdForUser(source.uploadId, userId);
        if (!ownedUpload) {
          res.status(403).json({
            error: 'One or more uploaded source files were not found or belong to another account.',
          });
          return;
        }
      }

      // 2. Verify formatting profile ownership (built-in or owned custom)
      let profile: FormattingProfileRecord | null = null;
      const builtin = await workspaceRepo.getBuiltinFormattingProfile();
      if (data.formattingProfileId === 'default-study-notes' || data.formattingProfileId === builtin.id) {
        profile = builtin;
      } else {
        profile = await workspaceRepo.getFormattingProfileByIdForUser(
          data.formattingProfileId,
          userId
        );
      }
      if (!profile) {
        res.status(404).json({ error: 'Selected formatting profile was not found.' });
        return;
      }

      // 3. Verify existing group ownership if groupId was provided
      let resolvedGroupId: string | null = data.groupId ?? null;
      if (resolvedGroupId) {
        const ownedGroup = await notesRepo.getGroupByIdForUser(resolvedGroupId, userId);
        if (!ownedGroup) {
          res.status(404).json({ error: 'Selected study group was not found.' });
          return;
        }
      }

      // 4. Atomically reserve daily quota slot (handling idempotent retries safely)
      const reservation = await notesRepo.reserveGenerationQuota({
        userId,
        dailyLimit: config.dailyNoteQuota,
        idempotencyKey: data.idempotencyKey,
      });

      if (reservation.kind === 'replay') {
        const existingNote = await notesRepo.getNoteByIdForUser(reservation.noteId, userId);
        if (existingNote) {
          res.status(200).json({
            note: existingNote,
            quota: reservation.quota,
            replayed: true,
          });
          return;
        }
        res.status(409).json({
          error: 'Previous note from this request is no longer available. Start a new generation request.',
        });
        return;
      }

      if (reservation.kind === 'in_progress') {
        res.status(409).json({
          error: 'This note generation request is already in progress. Please wait.',
          quota: reservation.quota,
        });
        return;
      }

      if (reservation.kind === 'exhausted') {
        res.status(429).json({
          error: `Daily limit of ${reservation.quota.dailyLimit} note generations reached (${reservation.quota.usedToday}/${reservation.quota.dailyLimit} used). Resets at 00:00 UTC.`,
          quota: reservation.quota,
        });
        return;
      }

      reservationId = reservation.reservationId;

      // 5. Generate structured study notes via server-side Gemini service
      const studyNote = await generateStudyNote({
        title: data.title,
        formattingProfile: profile.profileJson,
        translateToEnglish: data.translateToEnglish,
        includeImages: data.includeImages,
        customInstructions: data.customInstructions,
        sources: data.sources.map((s) => ({
          fileName: s.fileName,
          text: s.text,
          segments: s.segments,
          embeddedImages: s.embeddedImages,
        })),
      });

      // Promote any referenced upload image assets into note-owned private storage
      const noteId = crypto.randomUUID();
      const allowedSourceUploadIds = new Set(data.sources.map((s) => s.uploadId));
      const promotedUrlMap = new Map<string, string>();
      const usedAssetNames = new Set<string>();
      const assetsToPersist: Array<{ fileName: string; mimeType: string; bytes: Buffer }> = [];
      let disambigCounter = 1;

      for (const section of studyNote.sections) {
        for (const block of section.blocks) {
          if (block.type !== 'image') continue;
          const uploadMatch = block.src.match(UPLOAD_ASSET_URL_REGEX);
          if (!uploadMatch) continue;
          const [, srcUploadId, rawAssetName] = uploadMatch;
          if (!allowedSourceUploadIds.has(srcUploadId)) continue;
          const safeAssetName = validateAssetFileName(rawAssetName);
          if (!safeAssetName) continue;

          if (!promotedUrlMap.has(block.src)) {
            const bytes = await workspaceRepo.readUploadAssetBytes({
              userId,
              uploadId: srcUploadId,
              fileName: safeAssetName,
            });
            if (!bytes) continue;

            let targetFileName = safeAssetName;
            if (usedAssetNames.has(targetFileName)) {
              targetFileName = `img_s${disambigCounter}_${safeAssetName.replace(/^img_/, '')}`;
              disambigCounter += 1;
            }
            usedAssetNames.add(targetFileName);

            assetsToPersist.push({
              fileName: targetFileName,
              mimeType: mimeTypeFromAssetName(targetFileName),
              bytes,
            });
            promotedUrlMap.set(block.src, `/api/notes/${noteId}/assets/${targetFileName}`);
          }

          const promoted = promotedUrlMap.get(block.src);
          if (promoted) {
            block.src = promoted;
          }
        }
      }

      const editorJson = studyNoteToTiptapDoc(studyNote);
      const extractedRefs = collectAllSourceRefs(studyNote);
      const sourceRefs =
        extractedRefs.length > 0
          ? extractedRefs
          : data.sources.map((s) => ({ fileName: s.fileName }));

      // 6. Create new group if requested (only after generation succeeds)
      if (!resolvedGroupId && data.newGroupName && data.newGroupName.trim()) {
        const { group } = await notesRepo.createOrGetGroup(userId, data.newGroupName.trim());
        resolvedGroupId = group.id;
      }

      // 7. Persist canonical note JSON & note-owned image assets, then finalize quota slot
      let savedNote = await notesRepo.createNote({
        id: noteId,
        userId,
        groupId: resolvedGroupId,
        title: studyNote.title || data.title,
        subject: studyNote.subject ?? null,
        editorJson,
        studyNoteJson: studyNote,
        sourceRefs,
        formattingProfileId: profile.id,
        formattingProfileName: profile.name,
        translatedToEnglish: data.translateToEnglish,
      });

      if (assetsToPersist.length > 0) {
        await notesRepo.saveNoteAssets({
          noteId: savedNote.id,
          userId,
          assets: assetsToPersist,
        });
      }

      await notesRepo.markQuotaSucceeded({
        reservationId,
        userId,
        noteId: savedNote.id,
      });
      reservationId = null;

      // 8. Generate and upload initial DOCX revision; keep saved note if export fails
      const assetBytesByName = new Map(assetsToPersist.map((a) => [a.fileName, a.bytes]));
      const resolveNoteLocalImageBytes = async (src: string): Promise<Buffer | null> => {
        const match = src.match(NOTE_ASSET_URL_REGEX);
        if (!match) return null;
        const [, assetNoteId, rawAssetName] = match;
        if (assetNoteId !== savedNote.id) return null;
        const safeName = validateAssetFileName(rawAssetName);
        if (!safeName) return null;
        return (
          assetBytesByName.get(safeName) ??
          (await notesRepo.readNoteAssetBytes({
            noteId: savedNote.id,
            userId,
            fileName: safeName,
          }))
        );
      };

      try {
        const docxBuffer = await generateDocxBufferFromNote({
          title: savedNote.title,
          editorJson: savedNote.editorJson,
          studyNote: savedNote.studyNoteJson,
          groupName: savedNote.groupName,
          formattingProfileName: savedNote.formattingProfileName,
          sourceRefs: savedNote.sourceRefs,
          translatedToEnglish: savedNote.translatedToEnglish,
          resolveImageBytes: resolveNoteLocalImageBytes,
        });

        savedNote = await notesRepo.saveDocxExport({
          noteId: savedNote.id,
          userId,
          revision: savedNote.revision,
          buffer: docxBuffer,
        });
      } catch (docxErr) {
        const msg =
          docxErr instanceof Error ? docxErr.message : 'DOCX export failed during storage upload.';
        savedNote =
          (await notesRepo.markDocxExportFailed({
            noteId: savedNote.id,
            userId,
            errorMessage: msg,
          })) ?? savedNote;
      }

      const quota = await notesRepo.getQuotaStatus(userId, config.dailyNoteQuota);
      res.status(201).json({
        note: savedNote,
        quota,
        replayed: false,
      });
    } catch (error) {
      if (reservationId) {
        await notesRepo.releaseQuotaReservation({ reservationId, userId }).catch(() => {});
      }

      if (error instanceof GeminiConfigurationError) {
        res.status(503).json({ error: error.message });
        return;
      }
      if (error instanceof GeminiUpstreamError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      if (
        error instanceof Error &&
        /character generation cap|No readable text/i.test(error.message)
      ) {
        res.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.post('/notes/:noteId/export-docx', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const note = await notesRepo.getNoteByIdForUser(req.params.noteId, userId);
      if (!note) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }

      const resolveNoteLocalImageBytes = async (src: string): Promise<Buffer | null> => {
        const match = src.match(NOTE_ASSET_URL_REGEX);
        if (!match) return null;
        const [, assetNoteId, rawAssetName] = match;
        if (assetNoteId !== note.id) return null;
        const safeName = validateAssetFileName(rawAssetName);
        if (!safeName) return null;
        return notesRepo.readNoteAssetBytes({
          noteId: note.id,
          userId,
          fileName: safeName,
        });
      };

      try {
        const docxBuffer = await generateDocxBufferFromNote({
          title: note.title,
          editorJson: note.editorJson,
          studyNote: note.studyNoteJson,
          groupName: note.groupName,
          formattingProfileName: note.formattingProfileName,
          sourceRefs: note.sourceRefs,
          translatedToEnglish: note.translatedToEnglish,
          resolveImageBytes: resolveNoteLocalImageBytes,
        });

        const updated = await notesRepo.saveDocxExport({
          noteId: note.id,
          userId,
          revision: note.revision,
          buffer: docxBuffer,
        });
        res.json({ note: updated });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'DOCX generation failed.';
        const failedNote = await notesRepo.markDocxExportFailed({
          noteId: note.id,
          userId,
          errorMessage: msg,
        });
        res.status(502).json({
          error: `DOCX export failed: ${msg}`,
          note: failedNote ?? note,
        });
      }
    } catch (error) {
      next(error);
    }
  });

  router.get('/notes/:noteId/assets/:assetName', requireAuth, async (req, res, next) => {
    try {
      const noteId = req.params.noteId;
      if (!UUID_REGEX.test(noteId)) {
        res.status(404).json({ error: 'Note asset not found.' });
        return;
      }

      const safeAssetName = validateAssetFileName(req.params.assetName);
      if (!safeAssetName) {
        res.status(400).json({ error: 'Invalid asset filename.' });
        return;
      }

      const userId = req.auth!.user.id;
      const note = await notesRepo.getNoteByIdForUser(noteId, userId);
      if (!note) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }

      const bytes = await notesRepo.readNoteAssetBytes({
        noteId,
        userId,
        fileName: safeAssetName,
      });
      if (!bytes) {
        res.status(404).json({ error: 'Note asset not found.' });
        return;
      }

      res.setHeader('Content-Type', mimeTypeFromAssetName(safeAssetName));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(bytes);
    } catch (error) {
      next(error);
    }
  });

  router.get('/notes/:noteId/docx', requireAuth, async (req, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const note = await notesRepo.getNoteByIdForUser(req.params.noteId, userId);
      if (!note) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }

      if (note.docxExportStatus !== 'ready' || !note.docxStoragePath) {
        res.status(409).json({
          error: 'DOCX export is not ready yet. Click Retry DOCX export on the note page.',
        });
        return;
      }

      const bytes = await notesRepo.readDocxBytes(note);
      const downloadName = sanitizeDocxFilename(note.title);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${downloadName}"`
      );
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(bytes);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
