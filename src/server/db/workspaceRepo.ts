import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  BuiltinReferenceStatus,
  FormattingFileSummary,
  FormattingProfileJson,
  FormattingProfileRecord,
  UploadPurpose,
} from '../../shared/schemas';
import { getServerConfig } from '../env';
import {
  applyDefaultStudyNotesRules,
  createPendingBuiltinProfileJson,
} from '../formatting/builtinReferences';
import { resolveLocalDevBaseDir } from './localDevDir';
import { purgeSupabaseBucketPrefix } from './supabaseStorageCleanup';

export interface StoredUploadRecord {
  id: string;
  userId: string;
  purpose: UploadPurpose;
  bucket: 'source-uploads' | 'formatting-references';
  storagePath: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  processingStatus: 'uploaded' | 'parsed' | 'failed' | 'deleted';
  extractedText?: string;
  ocrText?: string;
  createdAt: string;
}

export interface SignedUploadTarget {
  uploadId: string;
  uploadUrl: string;
  method: 'PUT';
  storagePath: string;
  expiresAt: string;
}

export interface WorkspaceRepository {
  createUploadIntent(input: {
    userId: string;
    purpose: UploadPurpose;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    extension: string;
  }): Promise<{ record: StoredUploadRecord; target: SignedUploadTarget }>;

  findUploadByIdForUser(uploadId: string, userId: string): Promise<StoredUploadRecord | null>;
  updateUploadStatus(input: {
    uploadId: string;
    userId: string;
    processingStatus: 'uploaded' | 'parsed' | 'failed' | 'deleted';
    extractedText?: string;
    ocrText?: string;
  }): Promise<StoredUploadRecord>;

  saveLocalUploadBytes?(input: {
    uploadId: string;
    userId: string;
    token: string;
    bytes: Buffer;
  }): Promise<void>;

  readUploadBytes(upload: StoredUploadRecord): Promise<Buffer>;
  saveUploadAssets(input: {
    userId: string;
    uploadId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void>;
  readUploadAssetBytes(input: {
    userId: string;
    uploadId: string;
    fileName: string;
  }): Promise<Buffer | null>;
  deleteUpload(uploadId: string, userId: string): Promise<boolean>;

  getBuiltinFormattingProfile(): Promise<FormattingProfileRecord>;
  upsertBuiltinFormattingProfile(input: {
    profileJson: FormattingProfileJson;
    referenceStatuses: BuiltinReferenceStatus[];
  }): Promise<FormattingProfileRecord>;

  listUserFormattingProfiles(userId: string): Promise<FormattingProfileRecord[]>;
  getFormattingProfileByIdForUser(
    profileId: string,
    userId: string
  ): Promise<FormattingProfileRecord | null>;

  createCustomFormattingProfile(input: {
    userId: string;
    name: string;
    profileJson: FormattingProfileJson;
    uploads: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord>;

  updateCustomFormattingProfile(input: {
    profileId: string;
    userId: string;
    name?: string;
    profileJson?: FormattingProfileJson;
    replacementUploads?: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord | null>;

  deleteCustomFormattingProfile(profileId: string, userId: string): Promise<boolean>;
  purgeUserWorkspaceData(userId: string): Promise<void>;
}

const LOCAL_UPLOAD_SIGNING_SECRET = crypto.randomBytes(32);

function sanitizeExtensionForStorage(ext: string): string {
  const clean = ext.trim().toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (!clean.startsWith('.') || clean.length < 2 || clean.length > 10) {
    return '.bin';
  }
  return clean;
}

function resolveConfinedPath(rootDir: string, relativePath: string): string {
  const normalizedRoot = path.resolve(rootDir);
  const resolved = path.resolve(normalizedRoot, relativePath);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error('Blocked unsafe storage path traversal attempt.');
  }
  return resolved;
}

interface LocalWorkspaceStoreData {
  uploads: StoredUploadRecord[];
  formattingProfiles: Array<{
    id: string;
    userId: string | null;
    name: string;
    isBuiltin: boolean;
    profileJson: FormattingProfileJson;
    referenceStatuses?: BuiltinReferenceStatus[];
    createdAt: string;
    updatedAt: string;
  }>;
  formattingFiles: Array<{
    id: string;
    profileId: string;
    userId: string;
    storagePath: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    createdAt: string;
  }>;
}

export class LocalDevWorkspaceRepository implements WorkspaceRepository {
  private readonly storeFilePath: string;
  private readonly storageRootDir: string;
  private data: LocalWorkspaceStoreData;

  constructor(baseDir?: string) {
    const resolvedBase = resolveLocalDevBaseDir(baseDir);
    this.storeFilePath = path.resolve(resolvedBase, 'workspace-store.json');
    this.storageRootDir = path.resolve(resolvedBase, 'storage');
    this.data = this.load();
  }

  private load(): LocalWorkspaceStoreData {
    try {
      if (fs.existsSync(this.storeFilePath)) {
        const raw = fs.readFileSync(this.storeFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalWorkspaceStoreData>;
        return {
          uploads: Array.isArray(parsed.uploads) ? parsed.uploads : [],
          formattingProfiles: Array.isArray(parsed.formattingProfiles)
            ? parsed.formattingProfiles
            : [],
          formattingFiles: Array.isArray(parsed.formattingFiles) ? parsed.formattingFiles : [],
        };
      }
    } catch {
      // Recover cleanly with empty store if corrupted
    }
    return { uploads: [], formattingProfiles: [], formattingFiles: [] };
  }

  private persist(): void {
    const dir = path.dirname(this.storeFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const tmp = `${this.storeFilePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.storeFilePath);
  }

  private signLocalUploadToken(payload: {
    uploadId: string;
    userId: string;
    expiresAtMs: number;
  }): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', LOCAL_UPLOAD_SIGNING_SECRET)
      .update(body)
      .digest('base64url');
    return `${body}.${sig}`;
  }

  private verifyLocalUploadToken(
    token: string,
    expectedUploadId: string,
    expectedUserId: string
  ): boolean {
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', LOCAL_UPLOAD_SIGNING_SECRET)
      .update(body)
      .digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return false;
    }
    try {
      const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        uploadId: string;
        userId: string;
        expiresAtMs: number;
      };
      return (
        decoded.uploadId === expectedUploadId &&
        decoded.userId === expectedUserId &&
        Date.now() <= decoded.expiresAtMs
      );
    } catch {
      return false;
    }
  }

  async createUploadIntent(input: {
    userId: string;
    purpose: UploadPurpose;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    extension: string;
  }): Promise<{ record: StoredUploadRecord; target: SignedUploadTarget }> {
    const uploadId = crypto.randomUUID();
    const safeExt = sanitizeExtensionForStorage(input.extension);
    const storagePath = path.posix.join(input.userId, `${uploadId}${safeExt}`);
    const now = new Date().toISOString();
    const expiresAtMs = Date.now() + 10 * 60 * 1000;

    const record: StoredUploadRecord = {
      id: uploadId,
      userId: input.userId,
      purpose: input.purpose,
      bucket: 'source-uploads',
      storagePath,
      originalName: input.originalName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      processingStatus: 'uploaded',
      createdAt: now,
    };

    this.data.uploads.push(record);
    this.persist();

    const token = this.signLocalUploadToken({
      uploadId,
      userId: input.userId,
      expiresAtMs,
    });

    return {
      record: { ...record },
      target: {
        uploadId,
        uploadUrl: `/api/uploads/local/${uploadId}?token=${encodeURIComponent(token)}`,
        method: 'PUT',
        storagePath,
        expiresAt: new Date(expiresAtMs).toISOString(),
      },
    };
  }

  async saveLocalUploadBytes(input: {
    uploadId: string;
    userId: string;
    token: string;
    bytes: Buffer;
  }): Promise<void> {
    const record = this.data.uploads.find(
      (u) => u.id === input.uploadId && u.userId === input.userId && u.processingStatus !== 'deleted'
    );
    if (!record) {
      throw new Error('Upload record not found or access denied.');
    }
    if (!this.verifyLocalUploadToken(input.token, input.uploadId, input.userId)) {
      throw new Error('Signed upload token is invalid or expired.');
    }

    const bucketRoot = resolveConfinedPath(this.storageRootDir, record.bucket);
    const targetFile = resolveConfinedPath(bucketRoot, record.storagePath);
    fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(targetFile, input.bytes, { mode: 0o600 });
  }

  async findUploadByIdForUser(
    uploadId: string,
    userId: string
  ): Promise<StoredUploadRecord | null> {
    const found = this.data.uploads.find(
      (u) => u.id === uploadId && u.userId === userId && u.processingStatus !== 'deleted'
    );
    return found ? { ...found } : null;
  }

  async updateUploadStatus(input: {
    uploadId: string;
    userId: string;
    processingStatus: 'uploaded' | 'parsed' | 'failed' | 'deleted';
    extractedText?: string;
    ocrText?: string;
  }): Promise<StoredUploadRecord> {
    const found = this.data.uploads.find(
      (u) => u.id === input.uploadId && u.userId === input.userId
    );
    if (!found) {
      throw new Error('Upload not found.');
    }
    found.processingStatus = input.processingStatus;
    if (input.extractedText !== undefined) {
      found.extractedText = input.extractedText;
    }
    if (input.ocrText !== undefined) {
      found.ocrText = input.ocrText;
    }
    this.persist();
    return { ...found };
  }

  async readUploadBytes(upload: StoredUploadRecord): Promise<Buffer> {
    const bucketRoot = resolveConfinedPath(this.storageRootDir, upload.bucket);
    const filePath = resolveConfinedPath(bucketRoot, upload.storagePath);
    if (!fs.existsSync(filePath)) {
      throw new Error('Uploaded file bytes were not found in storage. Please upload again.');
    }
    return fs.readFileSync(filePath);
  }

  private removeLocalStorageObject(bucket: string, storagePath: string): void {
    try {
      const bucketRoot = resolveConfinedPath(this.storageRootDir, bucket);
      const filePath = resolveConfinedPath(bucketRoot, storagePath);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore cleanup errors on already-removed objects
    }
  }

  async saveUploadAssets(input: {
    userId: string;
    uploadId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void> {
    if (input.assets.length === 0) return;
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'source-uploads');
    const assetsDir = resolveConfinedPath(
      bucketRoot,
      path.posix.join(input.userId, 'assets', input.uploadId)
    );
    fs.mkdirSync(assetsDir, { recursive: true, mode: 0o700 });
    for (const asset of input.assets) {
      const safeTarget = resolveConfinedPath(assetsDir, asset.fileName);
      fs.writeFileSync(safeTarget, asset.bytes, { mode: 0o600 });
    }
  }

  async readUploadAssetBytes(input: {
    userId: string;
    uploadId: string;
    fileName: string;
  }): Promise<Buffer | null> {
    const bucketRoot = resolveConfinedPath(this.storageRootDir, 'source-uploads');
    const assetPath = resolveConfinedPath(
      bucketRoot,
      path.posix.join(input.userId, 'assets', input.uploadId, input.fileName)
    );
    if (!fs.existsSync(assetPath)) return null;
    return fs.readFileSync(assetPath);
  }

  async deleteUpload(uploadId: string, userId: string): Promise<boolean> {
    const idx = this.data.uploads.findIndex(
      (u) => u.id === uploadId && u.userId === userId && u.processingStatus !== 'deleted'
    );
    if (idx === -1) return false;
    const record = this.data.uploads[idx];
    this.removeLocalStorageObject(record.bucket, record.storagePath);
    try {
      const bucketRoot = resolveConfinedPath(this.storageRootDir, 'source-uploads');
      const assetsDir = resolveConfinedPath(bucketRoot, path.posix.join(userId, 'assets', uploadId));
      if (fs.existsSync(assetsDir)) {
        fs.rmSync(assetsDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore asset cleanup errors
    }
    this.data.uploads.splice(idx, 1);
    this.persist();
    return true;
  }

  async getBuiltinFormattingProfile(): Promise<FormattingProfileRecord> {
    const existing = this.data.formattingProfiles.find((p) => p.isBuiltin);
    if (existing) {
      return {
        ...existing,
        profileJson: applyDefaultStudyNotesRules(existing.profileJson),
        files: [],
      };
    }
    const now = new Date().toISOString();
    const pending: FormattingProfileRecord = {
      id: 'default-study-notes',
      userId: null,
      name: 'Default Study Notes',
      isBuiltin: true,
      profileJson: createPendingBuiltinProfileJson(
        'Pending import of the 10 built-in reference documents. Click Import & check references to verify.'
      ),
      referenceStatuses: [],
      files: [],
      createdAt: now,
      updatedAt: now,
    };
    return pending;
  }

  async upsertBuiltinFormattingProfile(input: {
    profileJson: FormattingProfileJson;
    referenceStatuses: BuiltinReferenceStatus[];
  }): Promise<FormattingProfileRecord> {
    const now = new Date().toISOString();
    const normalizedProfileJson = applyDefaultStudyNotesRules(input.profileJson);
    let existing = this.data.formattingProfiles.find((p) => p.isBuiltin);
    if (!existing) {
      existing = {
        id: 'default-study-notes',
        userId: null,
        name: 'Default Study Notes',
        isBuiltin: true,
        profileJson: normalizedProfileJson,
        referenceStatuses: input.referenceStatuses,
        createdAt: now,
        updatedAt: now,
      };
      this.data.formattingProfiles.push(existing);
    } else {
      existing.profileJson = normalizedProfileJson;
      existing.referenceStatuses = input.referenceStatuses;
      existing.updatedAt = now;
    }
    this.persist();
    return { ...existing, files: [] };
  }

  async listUserFormattingProfiles(userId: string): Promise<FormattingProfileRecord[]> {
    return this.data.formattingProfiles
      .filter((p) => !p.isBuiltin && p.userId === userId)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((profile) => ({
        ...profile,
        files: this.data.formattingFiles
          .filter((f) => f.profileId === profile.id && f.userId === userId)
          .map((f) => ({
            id: f.id,
            originalName: f.originalName,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
            createdAt: f.createdAt,
          })),
      }));
  }

  async getFormattingProfileByIdForUser(
    profileId: string,
    userId: string
  ): Promise<FormattingProfileRecord | null> {
    const profile = this.data.formattingProfiles.find(
      (p) => p.id === profileId && !p.isBuiltin && p.userId === userId
    );
    if (!profile) return null;
    return {
      ...profile,
      files: this.data.formattingFiles
        .filter((f) => f.profileId === profile.id && f.userId === userId)
        .map((f) => ({
          id: f.id,
          originalName: f.originalName,
          mimeType: f.mimeType,
          sizeBytes: f.sizeBytes,
          createdAt: f.createdAt,
        })),
    };
  }

  private copyUploadToFormattingFile(
    upload: StoredUploadRecord,
    userId: string,
    profileId: string
  ): LocalWorkspaceStoreData['formattingFiles'][number] {
    const fileId = crypto.randomUUID();
    const ext = sanitizeExtensionForStorage(path.posix.extname(upload.storagePath));
    const destRelPath = path.posix.join(userId, profileId, `${fileId}${ext}`);
    const srcAbs = resolveConfinedPath(
      resolveConfinedPath(this.storageRootDir, upload.bucket),
      upload.storagePath
    );
    const destAbs = resolveConfinedPath(
      resolveConfinedPath(this.storageRootDir, 'formatting-references'),
      destRelPath
    );
    if (!fs.existsSync(srcAbs)) {
      throw new Error(`Reference upload ${upload.originalName} has no stored bytes.`);
    }
    fs.mkdirSync(path.dirname(destAbs), { recursive: true, mode: 0o700 });
    fs.copyFileSync(srcAbs, destAbs);
    return {
      id: fileId,
      profileId,
      userId,
      storagePath: destRelPath,
      originalName: upload.originalName,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      createdAt: new Date().toISOString(),
    };
  }

  async createCustomFormattingProfile(input: {
    userId: string;
    name: string;
    profileJson: FormattingProfileJson;
    uploads: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord> {
    const profileId = crypto.randomUUID();
    const now = new Date().toISOString();
    const createdFiles = input.uploads.map((upload) =>
      this.copyUploadToFormattingFile(upload, input.userId, profileId)
    );

    const record = {
      id: profileId,
      userId: input.userId,
      name: input.name,
      isBuiltin: false,
      profileJson: { ...input.profileJson, name: input.name },
      createdAt: now,
      updatedAt: now,
    };

    this.data.formattingProfiles.push(record);
    this.data.formattingFiles.push(...createdFiles);
    this.persist();

    return {
      ...record,
      files: createdFiles.map((f) => ({
        id: f.id,
        originalName: f.originalName,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        createdAt: f.createdAt,
      })),
    };
  }

  async updateCustomFormattingProfile(input: {
    profileId: string;
    userId: string;
    name?: string;
    profileJson?: FormattingProfileJson;
    replacementUploads?: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord | null> {
    const profile = this.data.formattingProfiles.find(
      (p) => p.id === input.profileId && !p.isBuiltin && p.userId === input.userId
    );
    if (!profile) return null;

    if (input.name) {
      profile.name = input.name;
    }
    if (input.profileJson) {
      profile.profileJson = {
        ...input.profileJson,
        name: input.name ?? input.profileJson.name,
      };
    } else if (input.name) {
      profile.profileJson = {
        ...profile.profileJson,
        name: input.name,
      };
    }

    if (input.replacementUploads && input.replacementUploads.length > 0) {
      const oldFiles = this.data.formattingFiles.filter(
        (f) => f.profileId === profile.id && f.userId === input.userId
      );
      const newFiles = input.replacementUploads.map((upload) =>
        this.copyUploadToFormattingFile(upload, input.userId, profile.id)
      );
      this.data.formattingFiles = this.data.formattingFiles.filter(
        (f) => !(f.profileId === profile.id && f.userId === input.userId)
      );
      this.data.formattingFiles.push(...newFiles);
      for (const old of oldFiles) {
        this.removeLocalStorageObject('formatting-references', old.storagePath);
      }
    }

    profile.updatedAt = new Date().toISOString();
    this.persist();
    return this.getFormattingProfileByIdForUser(profile.id, input.userId);
  }

  async deleteCustomFormattingProfile(profileId: string, userId: string): Promise<boolean> {
    const idx = this.data.formattingProfiles.findIndex(
      (p) => p.id === profileId && !p.isBuiltin && p.userId === userId
    );
    if (idx === -1) return false;

    const ownedFiles = this.data.formattingFiles.filter(
      (f) => f.profileId === profileId && f.userId === userId
    );
    for (const file of ownedFiles) {
      this.removeLocalStorageObject('formatting-references', file.storagePath);
    }
    this.data.formattingFiles = this.data.formattingFiles.filter(
      (f) => !(f.profileId === profileId && f.userId === userId)
    );
    this.data.formattingProfiles.splice(idx, 1);
    this.persist();
    return true;
  }

  async purgeUserWorkspaceData(userId: string): Promise<void> {
    const userUploads = this.data.uploads.filter((u) => u.userId === userId);
    for (const upload of userUploads) {
      this.removeLocalStorageObject(upload.bucket, upload.storagePath);
    }

    const userFormattingFiles = this.data.formattingFiles.filter((f) => f.userId === userId);
    for (const file of userFormattingFiles) {
      this.removeLocalStorageObject('formatting-references', file.storagePath);
    }

    for (const bucket of ['source-uploads', 'formatting-references'] as const) {
      const bucketRoot = resolveConfinedPath(this.storageRootDir, bucket);
      const userDir = resolveConfinedPath(bucketRoot, userId);
      if (fs.existsSync(userDir)) {
        fs.rmSync(userDir, { recursive: true, force: true });
      }
    }

    const prevUploads = this.data.uploads.length;
    const prevFiles = this.data.formattingFiles.length;
    const prevProfiles = this.data.formattingProfiles.length;

    this.data.uploads = this.data.uploads.filter((u) => u.userId !== userId);
    this.data.formattingFiles = this.data.formattingFiles.filter((f) => f.userId !== userId);
    this.data.formattingProfiles = this.data.formattingProfiles.filter(
      (p) => p.isBuiltin || p.userId !== userId
    );

    if (
      this.data.uploads.length !== prevUploads ||
      this.data.formattingFiles.length !== prevFiles ||
      this.data.formattingProfiles.length !== prevProfiles
    ) {
      this.persist();
    }
  }
}

export class SupabaseWorkspaceRepository implements WorkspaceRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  async createUploadIntent(input: {
    userId: string;
    purpose: UploadPurpose;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    extension: string;
  }): Promise<{ record: StoredUploadRecord; target: SignedUploadTarget }> {
    const uploadId = crypto.randomUUID();
    const safeExt = sanitizeExtensionForStorage(input.extension);
    const storagePath = `${input.userId}/${uploadId}${safeExt}`;

    const { data: signedData, error: signedErr } = await this.client.storage
      .from('source-uploads')
      .createSignedUploadUrl(storagePath);

    if (signedErr || !signedData?.signedUrl) {
      throw new Error(
        `Failed to create signed upload URL: ${signedErr?.message ?? 'Unknown storage error'}`
      );
    }

    const { data: row, error: dbErr } = await this.client
      .from('uploads')
      .insert({
        id: uploadId,
        user_id: input.userId,
        storage_path: storagePath,
        original_name: input.originalName,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        processing_status: 'uploaded',
      })
      .select('id, user_id, storage_path, original_name, mime_type, size_bytes, processing_status, created_at')
      .single();

    if (dbErr || !row) {
      throw new Error(`Failed to register upload metadata: ${dbErr?.message ?? 'Unknown DB error'}`);
    }

    return {
      record: {
        id: row.id,
        userId: row.user_id,
        purpose: input.purpose,
        bucket: 'source-uploads',
        storagePath: row.storage_path,
        originalName: row.original_name,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes),
        processingStatus: row.processing_status as StoredUploadRecord['processingStatus'],
        createdAt: row.created_at,
      },
      target: {
        uploadId: row.id,
        uploadUrl: signedData.signedUrl,
        method: 'PUT',
        storagePath,
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      },
    };
  }

  async findUploadByIdForUser(
    uploadId: string,
    userId: string
  ): Promise<StoredUploadRecord | null> {
    const { data, error } = await this.client
      .from('uploads')
      .select('id, user_id, storage_path, original_name, mime_type, size_bytes, processing_status, created_at')
      .eq('id', uploadId)
      .eq('user_id', userId)
      .neq('processing_status', 'deleted')
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to fetch upload: ${error.message}`);
    }
    if (!data) return null;

    return {
      id: data.id,
      userId: data.user_id,
      purpose: 'source_material',
      bucket: 'source-uploads',
      storagePath: data.storage_path,
      originalName: data.original_name,
      mimeType: data.mime_type,
      sizeBytes: Number(data.size_bytes),
      processingStatus: data.processing_status as StoredUploadRecord['processingStatus'],
      createdAt: data.created_at,
    };
  }

  async updateUploadStatus(input: {
    uploadId: string;
    userId: string;
    processingStatus: 'uploaded' | 'parsed' | 'failed' | 'deleted';
  }): Promise<StoredUploadRecord> {
    const { data, error } = await this.client
      .from('uploads')
      .update({ processing_status: input.processingStatus })
      .eq('id', input.uploadId)
      .eq('user_id', input.userId)
      .select('id, user_id, storage_path, original_name, mime_type, size_bytes, processing_status, created_at')
      .single();

    if (error || !data) {
      throw new Error(`Failed to update upload status: ${error?.message ?? 'Upload not found'}`);
    }

    return {
      id: data.id,
      userId: data.user_id,
      purpose: 'source_material',
      bucket: 'source-uploads',
      storagePath: data.storage_path,
      originalName: data.original_name,
      mimeType: data.mime_type,
      sizeBytes: Number(data.size_bytes),
      processingStatus: data.processing_status as StoredUploadRecord['processingStatus'],
      createdAt: data.created_at,
    };
  }

  async readUploadBytes(upload: StoredUploadRecord): Promise<Buffer> {
    const { data, error } = await this.client.storage
      .from(upload.bucket)
      .download(upload.storagePath);

    if (error || !data) {
      throw new Error(`Uploaded object missing in storage: ${error?.message ?? 'Not found'}`);
    }
    const arrayBuffer = await data.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async saveUploadAssets(input: {
    userId: string;
    uploadId: string;
    assets: Array<{ fileName: string; mimeType: string; bytes: Buffer }>;
  }): Promise<void> {
    for (const asset of input.assets) {
      const storagePath = `${input.userId}/assets/${input.uploadId}/${asset.fileName}`;
      const { error } = await this.client.storage
        .from('source-uploads')
        .upload(storagePath, asset.bytes, {
          contentType: asset.mimeType,
          upsert: true,
        });
      if (error) {
        throw new Error(`Failed to save embedded document asset: ${error.message}`);
      }
    }
  }

  async readUploadAssetBytes(input: {
    userId: string;
    uploadId: string;
    fileName: string;
  }): Promise<Buffer | null> {
    const storagePath = `${input.userId}/assets/${input.uploadId}/${input.fileName}`;
    const { data, error } = await this.client.storage
      .from('source-uploads')
      .download(storagePath);
    if (error || !data) {
      return null;
    }
    const arrayBuffer = await data.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async deleteUpload(uploadId: string, userId: string): Promise<boolean> {
    const existing = await this.findUploadByIdForUser(uploadId, userId);
    if (!existing) return false;
    await this.client.storage.from(existing.bucket).remove([existing.storagePath]);
    await purgeSupabaseBucketPrefix(
      this.client,
      'source-uploads',
      `${userId}/assets/${uploadId}`,
      []
    ).catch(() => {});
    await this.client
      .from('uploads')
      .update({ processing_status: 'deleted' })
      .eq('id', uploadId)
      .eq('user_id', userId);
    return true;
  }

  async getBuiltinFormattingProfile(): Promise<FormattingProfileRecord> {
    const { data, error } = await this.client
      .from('formatting_profiles')
      .select('id, user_id, name, profile_json, is_builtin, reference_statuses_json, created_at, updated_at')
      .eq('is_builtin', true)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to read built-in profile: ${error.message}`);
    }
    if (!data) {
      const now = new Date().toISOString();
      return {
        id: 'default-study-notes',
        userId: null,
        name: 'Default Study Notes',
        isBuiltin: true,
        profileJson: createPendingBuiltinProfileJson(
          'Pending import of the 10 built-in reference documents. Click Import & check references to verify.'
        ),
        referenceStatuses: [],
        files: [],
        createdAt: now,
        updatedAt: now,
      };
    }

    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      isBuiltin: true,
      profileJson: applyDefaultStudyNotesRules(data.profile_json as FormattingProfileJson),
      referenceStatuses: Array.isArray(data.reference_statuses_json)
        ? (data.reference_statuses_json as BuiltinReferenceStatus[])
        : [],
      files: [],
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async upsertBuiltinFormattingProfile(input: {
    profileJson: FormattingProfileJson;
    referenceStatuses: BuiltinReferenceStatus[];
  }): Promise<FormattingProfileRecord> {
    const normalizedProfileJson = applyDefaultStudyNotesRules(input.profileJson);
    const { data: existing } = await this.client
      .from('formatting_profiles')
      .select('id')
      .eq('is_builtin', true)
      .maybeSingle();

    if (existing?.id) {
      const { data, error } = await this.client
        .from('formatting_profiles')
        .update({
          name: 'Default Study Notes',
          profile_json: normalizedProfileJson,
          reference_statuses_json: input.referenceStatuses,
        })
        .eq('id', existing.id)
        .select('id, user_id, name, profile_json, is_builtin, reference_statuses_json, created_at, updated_at')
        .single();

      if (error || !data) {
        throw new Error(`Failed to update built-in profile: ${error?.message ?? 'Unknown error'}`);
      }
      return {
        id: data.id,
        userId: data.user_id,
        name: data.name,
        isBuiltin: true,
        profileJson: applyDefaultStudyNotesRules(data.profile_json as FormattingProfileJson),
        referenceStatuses: (data.reference_statuses_json as BuiltinReferenceStatus[]) ?? [],
        files: [],
        createdAt: data.created_at,
        updatedAt: data.updated_at,
      };
    }

    const { data, error } = await this.client
      .from('formatting_profiles')
      .insert({
        user_id: null,
        name: 'Default Study Notes',
        is_builtin: true,
        profile_json: normalizedProfileJson,
        reference_statuses_json: input.referenceStatuses,
      })
      .select('id, user_id, name, profile_json, is_builtin, reference_statuses_json, created_at, updated_at')
      .single();

    if (error || !data) {
      throw new Error(`Failed to create built-in profile: ${error?.message ?? 'Unknown error'}`);
    }

    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      isBuiltin: true,
      profileJson: data.profile_json as FormattingProfileJson,
      referenceStatuses: (data.reference_statuses_json as BuiltinReferenceStatus[]) ?? [],
      files: [],
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async listUserFormattingProfiles(userId: string): Promise<FormattingProfileRecord[]> {
    const { data: profiles, error } = await this.client
      .from('formatting_profiles')
      .select('id, user_id, name, profile_json, is_builtin, created_at, updated_at')
      .eq('user_id', userId)
      .eq('is_builtin', false)
      .order('updated_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to list formatting profiles: ${error.message}`);
    }

    const { data: files, error: filesErr } = await this.client
      .from('formatting_files')
      .select('id, profile_id, original_name, mime_type, size_bytes, created_at')
      .eq('user_id', userId);

    if (filesErr) {
      throw new Error(`Failed to load formatting files: ${filesErr.message}`);
    }

    const filesByProfile = new Map<string, FormattingFileSummary[]>();
    for (const f of files ?? []) {
      const list = filesByProfile.get(f.profile_id) ?? [];
      list.push({
        id: f.id,
        originalName: f.original_name,
        mimeType: f.mime_type,
        sizeBytes: Number(f.size_bytes),
        createdAt: f.created_at,
      });
      filesByProfile.set(f.profile_id, list);
    }

    return (profiles ?? []).map((p) => ({
      id: p.id,
      userId: p.user_id,
      name: p.name,
      isBuiltin: false,
      profileJson: p.profile_json as FormattingProfileJson,
      files: filesByProfile.get(p.id) ?? [],
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    }));
  }

  async getFormattingProfileByIdForUser(
    profileId: string,
    userId: string
  ): Promise<FormattingProfileRecord | null> {
    const { data, error } = await this.client
      .from('formatting_profiles')
      .select('id, user_id, name, profile_json, is_builtin, created_at, updated_at')
      .eq('id', profileId)
      .eq('user_id', userId)
      .eq('is_builtin', false)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load formatting profile: ${error.message}`);
    }
    if (!data) return null;

    const { data: files } = await this.client
      .from('formatting_files')
      .select('id, original_name, mime_type, size_bytes, created_at')
      .eq('profile_id', data.id)
      .eq('user_id', userId);

    return {
      id: data.id,
      userId: data.user_id,
      name: data.name,
      isBuiltin: false,
      profileJson: data.profile_json as FormattingProfileJson,
      files: (files ?? []).map((f) => ({
        id: f.id,
        originalName: f.original_name,
        mimeType: f.mime_type,
        sizeBytes: Number(f.size_bytes),
        createdAt: f.created_at,
      })),
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  private async copyUploadsToFormattingBucket(
    uploads: StoredUploadRecord[],
    userId: string,
    profileId: string
  ): Promise<
    Array<{
      id: string;
      profile_id: string;
      user_id: string;
      storage_path: string;
      original_name: string;
      mime_type: string;
      size_bytes: number;
    }>
  > {
    const rows = [];
    for (const upload of uploads) {
      const bytes = await this.readUploadBytes(upload);
      const fileId = crypto.randomUUID();
      const ext = sanitizeExtensionForStorage(path.posix.extname(upload.storagePath));
      const destPath = `${userId}/${profileId}/${fileId}${ext}`;
      const { error: uploadErr } = await this.client.storage
        .from('formatting-references')
        .upload(destPath, bytes, {
          contentType: upload.mimeType || 'application/octet-stream',
          upsert: false,
        });
      if (uploadErr) {
        throw new Error(`Failed to store formatting reference file: ${uploadErr.message}`);
      }
      rows.push({
        id: fileId,
        profile_id: profileId,
        user_id: userId,
        storage_path: destPath,
        original_name: upload.originalName,
        mime_type: upload.mimeType,
        size_bytes: upload.sizeBytes,
      });
    }
    return rows;
  }

  async createCustomFormattingProfile(input: {
    userId: string;
    name: string;
    profileJson: FormattingProfileJson;
    uploads: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord> {
    const profileId = crypto.randomUUID();
    const { data: profileRow, error: profileErr } = await this.client
      .from('formatting_profiles')
      .insert({
        id: profileId,
        user_id: input.userId,
        name: input.name,
        profile_json: { ...input.profileJson, name: input.name },
        is_builtin: false,
      })
      .select('id, user_id, name, profile_json, is_builtin, created_at, updated_at')
      .single();

    if (profileErr || !profileRow) {
      throw new Error(`Failed to create formatting profile: ${profileErr?.message ?? 'DB error'}`);
    }

    try {
      const fileRows = await this.copyUploadsToFormattingBucket(
        input.uploads,
        input.userId,
        profileId
      );
      const { error: filesErr } = await this.client.from('formatting_files').insert(fileRows);
      if (filesErr) {
        throw new Error(filesErr.message);
      }
      return (await this.getFormattingProfileByIdForUser(profileId, input.userId))!;
    } catch (err) {
      await this.client
        .from('formatting_profiles')
        .delete()
        .eq('id', profileId)
        .eq('user_id', input.userId);
      throw err;
    }
  }

  async updateCustomFormattingProfile(input: {
    profileId: string;
    userId: string;
    name?: string;
    profileJson?: FormattingProfileJson;
    replacementUploads?: StoredUploadRecord[];
  }): Promise<FormattingProfileRecord | null> {
    const existing = await this.getFormattingProfileByIdForUser(input.profileId, input.userId);
    if (!existing) return null;

    const nextName = input.name ?? existing.name;
    const nextJson = input.profileJson
      ? { ...input.profileJson, name: nextName }
      : { ...existing.profileJson, name: nextName };

    const { error: updErr } = await this.client
      .from('formatting_profiles')
      .update({ name: nextName, profile_json: nextJson })
      .eq('id', input.profileId)
      .eq('user_id', input.userId);

    if (updErr) {
      throw new Error(`Failed to update profile: ${updErr.message}`);
    }

    if (input.replacementUploads && input.replacementUploads.length > 0) {
      const { data: oldRows } = await this.client
        .from('formatting_files')
        .select('id, storage_path')
        .eq('profile_id', input.profileId)
        .eq('user_id', input.userId);

      const newRows = await this.copyUploadsToFormattingBucket(
        input.replacementUploads,
        input.userId,
        input.profileId
      );
      const { error: insertErr } = await this.client.from('formatting_files').insert(newRows);
      if (insertErr) {
        throw new Error(`Failed to replace reference files: ${insertErr.message}`);
      }

      if (oldRows && oldRows.length > 0) {
        await this.client
          .from('formatting_files')
          .delete()
          .in(
            'id',
            oldRows.map((r) => r.id)
          )
          .eq('user_id', input.userId);
        await this.client.storage
          .from('formatting-references')
          .remove(oldRows.map((r) => r.storage_path));
      }
    }

    return this.getFormattingProfileByIdForUser(input.profileId, input.userId);
  }

  async deleteCustomFormattingProfile(profileId: string, userId: string): Promise<boolean> {
    const existing = await this.getFormattingProfileByIdForUser(profileId, userId);
    if (!existing) return false;

    const { data: files } = await this.client
      .from('formatting_files')
      .select('storage_path')
      .eq('profile_id', profileId)
      .eq('user_id', userId);

    if (files && files.length > 0) {
      await this.client.storage
        .from('formatting-references')
        .remove(files.map((f) => f.storage_path));
    }

    const { error } = await this.client
      .from('formatting_profiles')
      .delete()
      .eq('id', profileId)
      .eq('user_id', userId);

    if (error) {
      throw new Error(`Failed to delete formatting profile: ${error.message}`);
    }
    return true;
  }

  async purgeUserWorkspaceData(userId: string): Promise<void> {
    const [{ data: uploadRows, error: uploadSelectErr }, { data: fileRows, error: fileSelectErr }] =
      await Promise.all([
        this.client.from('uploads').select('storage_path').eq('user_id', userId),
        this.client.from('formatting_files').select('storage_path').eq('user_id', userId),
      ]);

    if (uploadSelectErr) {
      throw new Error(`Failed to list user uploads for deletion: ${uploadSelectErr.message}`);
    }
    if (fileSelectErr) {
      throw new Error(`Failed to list user formatting files for deletion: ${fileSelectErr.message}`);
    }

    const uploadPaths = (uploadRows ?? [])
      .map((r) => (r.storage_path ? String(r.storage_path) : ''))
      .filter(Boolean);
    const formattingPaths = (fileRows ?? [])
      .map((r) => (r.storage_path ? String(r.storage_path) : ''))
      .filter(Boolean);

    await purgeSupabaseBucketPrefix(this.client, 'source-uploads', userId, uploadPaths);
    await purgeSupabaseBucketPrefix(
      this.client,
      'formatting-references',
      userId,
      formattingPaths
    );

    const { error: delFilesErr } = await this.client
      .from('formatting_files')
      .delete()
      .eq('user_id', userId);
    if (delFilesErr) {
      throw new Error(`Failed to delete formatting file rows: ${delFilesErr.message}`);
    }

    const { error: delProfilesErr } = await this.client
      .from('formatting_profiles')
      .delete()
      .eq('user_id', userId)
      .eq('is_builtin', false);
    if (delProfilesErr) {
      throw new Error(`Failed to delete custom formatting profiles: ${delProfilesErr.message}`);
    }

    const { error: delUploadsErr } = await this.client
      .from('uploads')
      .delete()
      .eq('user_id', userId);
    if (delUploadsErr) {
      throw new Error(`Failed to delete upload metadata: ${delUploadsErr.message}`);
    }
  }
}

export function createWorkspaceRepository(): WorkspaceRepository {
  const config = getServerConfig();
  if (config.backendMode === 'supabase') {
    return new SupabaseWorkspaceRepository(config.supabaseUrl, config.supabaseServiceRoleKey);
  }
  return new LocalDevWorkspaceRepository();
}
