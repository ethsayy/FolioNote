import type { EmbeddedDocumentImageMeta, UploadPurpose } from '../shared/schemas';
import { apiRequest } from './api';
import { runBrowserOcrForFile, type OcrProgressUpdate } from './ocrClient';

export interface SignedUploadIntentResponse {
  upload: {
    id: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    processingStatus: 'uploaded' | 'parsed' | 'failed' | 'deleted';
  };
  uploadTarget: {
    uploadId: string;
    uploadUrl: string;
    method: 'PUT';
    storagePath: string;
    expiresAt: string;
  };
}

export interface ServerParseResponse {
  upload: SignedUploadIntentResponse['upload'] & {
    extractedText?: string;
    ocrText?: string;
  };
  parsed: {
    extension: string;
    detectedKind: string;
    text: string;
    segments: Array<{
      label: string;
      text: string;
      pageNumber?: number;
      slideNumber?: number;
    }>;
    embeddedImages?: EmbeddedDocumentImageMeta[];
    needsOcr: boolean;
    needsOcrPages: number[];
    warnings: string[];
    stats: {
      chars: number;
      pagesOrSlides: number;
      headings: number;
      tables: number;
      lists: number;
      embeddedImageCount: number;
    };
  };
}

export interface ProcessedUploadFile {
  uploadId: string;
  fileName: string;
  extension: string;
  sizeBytes: number;
  status: 'ready' | 'needs_review' | 'error';
  stageLabel: string;
  extractedText: string;
  ocrText: string;
  combinedText: string;
  segments: ServerParseResponse['parsed']['segments'];
  embeddedImages: EmbeddedDocumentImageMeta[];
  ocrConfidence?: number;
  lowConfidence?: boolean;
  warnings: string[];
  errorMessage?: string;
  stats: ServerParseResponse['parsed']['stats'];
}

export async function uploadAndParseFile(input: {
  file: File;
  purpose: UploadPurpose;
  runOcr?: boolean;
  signal?: AbortSignal;
  onStatus?: (stageLabel: string) => void;
  onOcrProgress?: (progress: OcrProgressUpdate) => void;
}): Promise<ProcessedUploadFile> {
  input.onStatus?.('Requesting private upload slot...');

  const intent = await apiRequest<SignedUploadIntentResponse>('/api/uploads/intent', {
    method: 'POST',
    signal: input.signal,
    body: JSON.stringify({
      purpose: input.purpose,
      fileName: input.file.name,
      mimeType: input.file.type || 'application/octet-stream',
      sizeBytes: input.file.size,
    }),
  });

  const { upload, uploadTarget } = intent;

  input.onStatus?.('Uploading bytes to private storage...');
  const isLocalSignedUrl = uploadTarget.uploadUrl.startsWith('/api/');
  const uploadResponse = await fetch(uploadTarget.uploadUrl, {
    method: uploadTarget.method,
    signal: input.signal,
    credentials: isLocalSignedUrl ? 'include' : 'omit',
    headers: {
      ...(isLocalSignedUrl ? { 'X-Requested-With': 'FolioNote' } : {}),
      'Content-Type': input.file.type || 'application/octet-stream',
    },
    body: input.file,
  });

  if (!uploadResponse.ok) {
    let errMsg = `File upload failed (${uploadResponse.status}).`;
    try {
      const payload = (await uploadResponse.json()) as { error?: string };
      if (payload?.error) errMsg = payload.error;
    } catch {
      // Ignore non-JSON error body from signed storage endpoint
    }
    throw new Error(errMsg);
  }

  input.onStatus?.('Verifying signature and parsing text...');
  const parseResult = await apiRequest<ServerParseResponse>(`/api/uploads/${upload.id}/parse`, {
    method: 'POST',
    signal: input.signal,
  });

  const warnings = [...parseResult.parsed.warnings];
  let ocrText = '';
  let ocrConfidence: number | undefined;
  let lowConfidence = false;

  if (parseResult.parsed.needsOcr && input.runOcr !== false) {
    try {
      input.onStatus?.('Running best-effort browser OCR...');
      const ocr = await runBrowserOcrForFile({
        file: input.file,
        extension: parseResult.parsed.extension,
        needsOcrPages: parseResult.parsed.needsOcrPages,
        signal: input.signal,
        onProgress: (p) => {
          input.onStatus?.(`${p.stage} (${p.current}/${p.total})...`);
          input.onOcrProgress?.(p);
        },
      });

      ocrText = ocr.text;
      ocrConfidence = ocr.averageConfidence;
      lowConfidence = ocr.lowConfidence;
      warnings.push(...ocr.warnings);

      if (ocrText) {
        await apiRequest(`/api/uploads/${upload.id}/ocr`, {
          method: 'PATCH',
          signal: input.signal,
          body: JSON.stringify({
            ocrText,
            confidence: ocr.averageConfidence,
            pagesProcessed: ocr.itemsProcessed,
          }),
        });
      }
    } catch (ocrErr) {
      // Never discard selectable text if OCR fails or is cancelled
      warnings.push(
        ocrErr instanceof Error
          ? `Best-effort OCR skipped: ${ocrErr.message}`
          : 'Best-effort OCR failed; selectable text was preserved.'
      );
      lowConfidence = true;
    }
  }

  const combinedText = [parseResult.parsed.text.trim(), ocrText.trim()]
    .filter(Boolean)
    .join('\n\n')
    .trim();

  return {
    uploadId: upload.id,
    fileName: input.file.name,
    extension: parseResult.parsed.extension,
    sizeBytes: input.file.size,
    status: lowConfidence || !combinedText ? 'needs_review' : 'ready',
    stageLabel: lowConfidence
      ? 'Extracted (review recommended)'
      : combinedText
        ? 'Extracted & verified'
        : 'No text detected',
    extractedText: parseResult.parsed.text,
    ocrText,
    combinedText,
    segments: parseResult.parsed.segments,
    embeddedImages: parseResult.parsed.embeddedImages ?? [],
    ocrConfidence,
    lowConfidence,
    warnings,
    stats: parseResult.parsed.stats,
  };
}
