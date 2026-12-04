import { ApiError } from './api';
import type { Doc } from './types';

export interface UploadResult {
  document: Doc | null;
  reusedFile: boolean;
  duplicate: boolean;
}

/** Uploads one file with byte progress (fetch cannot report upload progress, so this uses XHR). */
export function uploadFile(botId: string, file: File, opts: { categoryId?: string | null; onProgress?: (sent: number, total: number) => void; signal?: AbortSignal } = {}): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/bots/${botId}/documents`);
    xhr.setRequestHeader('x-sutra-csrf', '1');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as UploadResult);
      else {
        const j = xhr.response as { error?: { message?: string; code?: string } } | null;
        reject(new ApiError(xhr.status, j?.error?.message ?? 'The upload failed. Please try again.', j?.error?.code));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'The upload was interrupted. Check your connection and try again.', 'network'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    opts.signal?.addEventListener('abort', () => xhr.abort());
    const form = new FormData();
    // Fields first: the server reads them before the file stream.
    if (opts.categoryId) form.append('categoryId', opts.categoryId);
    form.append('file', file, file.name);
    xhr.send(form);
  });
}

export const ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.csv,.xlsx,.html,.htm';
export const MAX_BYTES = 200 * 1024 * 1024;
