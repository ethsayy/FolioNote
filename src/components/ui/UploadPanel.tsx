import { useId, useRef, useState, type DragEvent } from 'react';
import { AlertCircle, FileText, Trash2, Upload } from 'lucide-react';
import {
  formatFileSize,
  getFileExtension,
  validateFileBatch,
  type RejectedFileInfo,
} from '../../shared/fileValidation';

export interface SelectedUploadFile {
  id: string;
  file: File;
  name: string;
  size: number;
  extension: string;
}

interface UploadPanelProps {
  label: string;
  helperText: string;
  allowedExtensions: readonly string[];
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes?: number;
  files: SelectedUploadFile[];
  onFilesChange: (nextFiles: SelectedUploadFile[]) => void;
  emptySlotHint?: string;
}

export function UploadPanel({
  label,
  helperText,
  allowedExtensions,
  maxFiles,
  maxFileBytes,
  maxTotalBytes,
  files,
  onFilesChange,
  emptySlotHint = 'Drag and drop files here, or browse from your device.',
}: UploadPanelProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [rejections, setRejections] = useState<RejectedFileInfo[]>([]);

  const processIncomingFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;

    const incoming = Array.from(fileList);
    const { accepted, rejected } = validateFileBatch<
      SelectedUploadFile | { name: string; size: number; file: File }
    >(
      files,
      incoming.map((f) => ({ name: f.name, size: f.size, file: f })),
      {
        allowedExtensions,
        maxFiles,
        maxFileBytes,
        maxTotalBytes,
      }
    );

    if (accepted.length > 0) {
      const nextEntries: SelectedUploadFile[] = accepted.map((item) => ({
        id: `${item.name}-${item.size}-${crypto.randomUUID()}`,
        file: item.file,
        name: item.name,
        size: item.size,
        extension: getFileExtension(item.name).replace('.', '').toUpperCase() || 'FILE',
      }));
      onFilesChange([...files, ...nextEntries]);
    }

    setRejections(rejected);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    processIncomingFiles(e.dataTransfer.files);
  };

  const handleRemove = (id: string) => {
    onFilesChange(files.filter((f) => f.id !== id));
    setRejections([]);
  };

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-[var(--text-primary)]">
          {label}
        </label>
        <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          {files.length} / {maxFiles} files · {formatFileSize(totalBytes)}
        </span>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border border-dashed p-5 text-center transition-transform duration-150 ease-out ${
          dragging
            ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]/50 scale-[0.995]'
            : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
        }`}
      >
        <input
          ref={fileInputRef}
          id={inputId}
          type="file"
          multiple
          accept={allowedExtensions.join(',')}
          onChange={(e) => {
            processIncomingFiles(e.target.files);
            e.target.value = '';
          }}
          className="sr-only"
        />

        <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
          <Upload className="h-4.5 w-4.5" aria-hidden="true" />
        </div>

        <p className="mt-2.5 text-sm font-medium text-[var(--text-primary)]">{emptySlotHint}</p>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">{helperText}</p>

        <div className="mt-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Choose files
          </button>
        </div>
      </div>

      {rejections.length > 0 ? (
        <div
          role="alert"
          className="space-y-1.5 rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
        >
          {rejections.map((rej, idx) => (
            <div key={`${rej.fileName}-${idx}`} className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                <strong>{rej.fileName}:</strong> {rej.reason}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {files.length > 0 ? (
        <ul aria-label="Selected files" className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
          {files.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <FileText className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                    {item.name}
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums">
                    {item.extension} · {formatFileSize(item.size)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRemove(item.id)}
                aria-label={`Remove ${item.name}`}
                className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-red-600 dark:hover:text-red-400 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer shrink-0"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
