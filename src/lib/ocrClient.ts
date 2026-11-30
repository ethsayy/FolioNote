import JSZip from 'jszip';

export const MAX_BROWSER_OCR_PAGES = 15;
export const MAX_BROWSER_OCR_DIMENSION = 2000;
export const MAX_PPTX_MEDIA_OCR_IMAGES = 10;
export const OCR_TIMEOUT_PER_ITEM_MS = 30_000;
export const LOW_CONFIDENCE_THRESHOLD = 65;

export interface OcrProgressUpdate {
  stage: string;
  current: number;
  total: number;
}

export interface BrowserOcrResult {
  text: string;
  averageConfidence: number;
  lowConfidence: boolean;
  itemsProcessed: number;
  warnings: string[];
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('OCR cancelled.'));
      return;
    }

    const timer = window.setTimeout(() => {
      reject(new Error(`OCR timed out while processing ${label} (${Math.round(ms / 1000)}s limit).`));
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new Error('OCR cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function renderBlobToBoundedCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(
      1,
      MAX_BROWSER_OCR_DIMENSION / Math.max(1, bitmap.width),
      MAX_BROWSER_OCR_DIMENSION / Math.max(1, bitmap.height)
    );
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas for in-memory OCR.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export async function runBrowserOcrForFile(input: {
  file: File;
  extension: string;
  needsOcrPages?: number[];
  signal?: AbortSignal;
  onProgress?: (update: OcrProgressUpdate) => void;
}): Promise<BrowserOcrResult> {
  const ext = input.extension.toLowerCase();
  const warnings: string[] = [];

  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');

  const extractedParts: string[] = [];
  const confidences: number[] = [];
  let itemsProcessed = 0;

  try {
    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
      input.onProgress?.({ stage: 'Running OCR on image', current: 1, total: 1 });
      const canvas = await renderBlobToBoundedCanvas(input.file);
      try {
        const result = await withTimeout(
          worker.recognize(canvas),
          OCR_TIMEOUT_PER_ITEM_MS,
          input.file.name,
          input.signal
        );
        const text = (result.data.text ?? '').trim();
        const confidence = typeof result.data.confidence === 'number' ? result.data.confidence : 0;
        if (text) {
          extractedParts.push(text);
        } else {
          warnings.push('OCR did not detect readable English text in this image.');
        }
        confidences.push(confidence);
        itemsProcessed = 1;
      } finally {
        releaseCanvas(canvas);
      }
    } else if (ext === '.pdf') {
      const targetPages = (input.needsOcrPages ?? []).slice(0, MAX_BROWSER_OCR_PAGES);
      if (targetPages.length === 0) {
        return {
          text: '',
          averageConfidence: 100,
          lowConfidence: false,
          itemsProcessed: 0,
          warnings,
        };
      }

      const pdfjs = await import('pdfjs-dist');
      const workerUrlMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;

      const bytes = new Uint8Array(await input.file.arrayBuffer());
      const loadingTask = pdfjs.getDocument({
        data: bytes,
        useSystemFonts: false,
      });

      const pdfDoc = await loadingTask.promise;
      try {
        for (let i = 0; i < targetPages.length; i += 1) {
          if (input.signal?.aborted) {
            throw new Error('OCR cancelled.');
          }
          const pageNum = targetPages[i];
          input.onProgress?.({
            stage: `OCR scanning PDF page ${pageNum}`,
            current: i + 1,
            total: targetPages.length,
          });

          const page = await pdfDoc.getPage(pageNum);
          const unscaled = page.getViewport({ scale: 1 });
          const maxDim = Math.max(unscaled.width, unscaled.height, 1);
          const scale = Math.min(2, MAX_BROWSER_OCR_DIMENSION / maxDim);
          const viewport = page.getViewport({ scale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            releaseCanvas(canvas);
            throw new Error('Could not initialize 2D canvas for scanned PDF rendering.');
          }

          try {
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            const result = await withTimeout(
              worker.recognize(canvas),
              OCR_TIMEOUT_PER_ITEM_MS,
              `PDF page ${pageNum}`,
              input.signal
            );
            const pageText = (result.data.text ?? '').trim();
            const conf = typeof result.data.confidence === 'number' ? result.data.confidence : 0;
            confidences.push(conf);
            itemsProcessed += 1;
            if (pageText) {
              extractedParts.push(`[OCR Page ${pageNum}]\n${pageText}`);
            } else {
              warnings.push(`Page ${pageNum}: no readable text recognized.`);
            }
          } finally {
            releaseCanvas(canvas);
          }
        }
      } finally {
        await loadingTask.destroy().catch(() => {});
      }
    } else if (ext === '.pptx') {
      const zip = await JSZip.loadAsync(await input.file.arrayBuffer());
      const mediaEntries = Object.values(zip.files)
        .filter((f) => !f.dir && /^ppt\/media\/.+\.(png|jpg|jpeg)$/i.test(f.name))
        .slice(0, MAX_PPTX_MEDIA_OCR_IMAGES);

      for (let i = 0; i < mediaEntries.length; i += 1) {
        if (input.signal?.aborted) {
          throw new Error('OCR cancelled.');
        }
        const entry = mediaEntries[i];
        input.onProgress?.({
          stage: `OCR scanning slide image ${i + 1}`,
          current: i + 1,
          total: mediaEntries.length,
        });

        const raw = await entry.async('uint8array');
        if (raw.byteLength > 8 * 1024 * 1024) {
          warnings.push(`Skipped oversized embedded image (${entry.name}).`);
          continue;
        }
        const mime = entry.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        const canvas = await renderBlobToBoundedCanvas(new Blob([copy], { type: mime }));
        try {
          const result = await withTimeout(
            worker.recognize(canvas),
            OCR_TIMEOUT_PER_ITEM_MS,
            entry.name,
            input.signal
          );
          const text = (result.data.text ?? '').trim();
          const conf = typeof result.data.confidence === 'number' ? result.data.confidence : 0;
          confidences.push(conf);
          itemsProcessed += 1;
          if (text) {
            extractedParts.push(`[Slide image ${i + 1} OCR]\n${text}`);
          }
        } finally {
          releaseCanvas(canvas);
        }
      }
    }
  } finally {
    await worker.terminate().catch(() => {});
  }

  const averageConfidence =
    confidences.length > 0
      ? Math.round(confidences.reduce((sum, c) => sum + c, 0) / confidences.length)
      : 0;

  const lowConfidence = itemsProcessed > 0 && averageConfidence < LOW_CONFIDENCE_THRESHOLD;
  if (lowConfidence) {
    warnings.push(
      `Best-effort OCR confidence is low (${averageConfidence}%). Review the extracted text carefully before generating notes.`
    );
  }

  return {
    text: extractedParts.join('\n\n').trim(),
    averageConfidence,
    lowConfidence,
    itemsProcessed,
    warnings,
  };
}
