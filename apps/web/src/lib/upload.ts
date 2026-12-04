import { api, ApiError, del, post } from './api';
import type { Doc } from './types';

export interface UploadResult {
  document: Doc | null;
  reusedFile: boolean;
  duplicate: boolean;
  /** The file had been made text only; uploading the same bytes again brought its original back. */
  restoredOriginal?: boolean;
}

/**
 * Large files only. `paused`: the browser is offline, the upload waits and resumes by itself.
 * `retrying`: a part failed and is sent again after a short wait. `finishing`: every part has
 * arrived and the server is checking the file.
 */
export type UploadPhase = 'uploading' | 'paused' | 'retrying' | 'finishing';

export interface UploadOptions {
  categoryId?: string | null;
  /** Bytes sent so far and the total. A resumed upload starts from the bytes already stored. */
  onProgress?: (sent: number, total: number) => void;
  onPhase?: (phase: UploadPhase, detail?: 'resumed') => void;
  signal?: AbortSignal;
  /** Upload a new version of this document: the old one goes to the trash once this one is in. */
  replaceDocumentId?: string | null;
}

export const ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.csv,.xlsx,.html,.htm';
export const MAX_BYTES = 200 * 1024 * 1024;
/** Above this, files go straight to storage in parts and survive a dropped connection or a reload. */
export const PARTS_THRESHOLD = 8 * 1024 * 1024;
const PARALLEL = 3;
/** Tries per part while the browser says it is online; time spent offline does not count. */
const MAX_TRIES = 8;

/** Uploads one file. Small files go in one request; large ones in resumable parts (same result). */
export function uploadFile(botId: string, file: File, opts: UploadOptions = {}): Promise<UploadResult> {
  if (file.size > PARTS_THRESHOLD || opts.replaceDocumentId) return uploadInParts(botId, file, opts);
  return uploadWhole(botId, file, opts);
}

/** One request with byte progress (fetch cannot report upload progress, so this uses XHR). */
function uploadWhole(botId: string, file: File, opts: UploadOptions): Promise<UploadResult> {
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

// ------------------------------------------------------------------------------------------
// Resumable uploads in parts

/** What the server says about an upload (apps/api/src/routes/uploads.ts). */
export interface OpenUpload {
  uploadId: string;
  botId: string;
  filename: string;
  size: number;
  lastModified: number | null;
  partSize: number;
  partCount: number;
  status: 'uploading' | 'done' | 'failed' | 'aborted' | 'expired';
  documentId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  uploadedBytes?: number;
}

interface UploadStatus extends OpenUpload {
  parts: { partNumber: number; size: number }[];
  uploadedBytes: number;
  assembled: boolean;
}

interface CompleteOut {
  documentId: string | null;
  reusedFile?: boolean;
  duplicate?: boolean;
  restoredOriginal?: boolean;
}

/** Remembered in this browser so a reload can pick up where the upload stopped. */
interface Remembered {
  uploadId: string;
  botId: string;
  name: string;
  size: number;
  lastModified: number;
  savedAt: number;
}

const STORE_KEY = 'sutra.uploads.v1';
const DAY = 24 * 3600 * 1000;

function readRemembered(): Remembered[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as Remembered[];
    return Array.isArray(list) ? list.filter((r) => r && typeof r.uploadId === 'string' && Date.now() - r.savedAt < DAY) : [];
  } catch {
    return [];
  }
}

function writeRemembered(list: Remembered[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-20)));
  } catch {
    // Private mode or full storage: resuming after a reload falls back to the server's list.
  }
}

function remember(r: Remembered): void {
  writeRemembered([...readRemembered().filter((x) => x.uploadId !== r.uploadId), r]);
}

function forget(uploadId: string): void {
  writeRemembered(readRemembered().filter((x) => x.uploadId !== uploadId));
}

const sameFile = (file: File, name: string, size: number, lastModified: number | null) => file.name === name && file.size === size && (lastModified === null || file.lastModified === lastModified);

/** Unfinished uploads of an assistant (any browser), with how much of each is stored already. */
export function listOpenUploads(botId: string): Promise<OpenUpload[]> {
  return api<OpenUpload[]>(`/api/bots/${botId}/uploads`);
}

/** Cancels an unfinished upload and deletes its parts. */
export async function discardUpload(uploadId: string): Promise<void> {
  forget(uploadId);
  await del(`/api/uploads/${uploadId}`);
}

const aborted = () => new DOMException('Aborted', 'AbortError');
const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(t);
      reject(aborted());
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Resolves at once when online, otherwise when the browser comes back online. */
function online(signal?: AbortSignal): Promise<void> {
  if (navigator.onLine) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const up = () => {
      window.removeEventListener('online', up);
      signal?.removeEventListener('abort', stop);
      resolve();
    };
    const stop = () => {
      window.removeEventListener('online', up);
      reject(aborted());
    };
    window.addEventListener('online', up);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** 1, 2, 4, 8, 16, 30, 30… seconds, with a little jitter so parallel parts do not retry in step. */
const backoff = (tries: number) => Math.min(30_000, 1000 * 2 ** (tries - 1)) * (0.85 + Math.random() * 0.3);

class PartError extends Error {
  constructor(public readonly status: number) {
    super(`part upload failed (${status})`);
  }
}

/** PUTs one part to its presigned storage URL, reporting bytes as they go. */
function putPart(url: string, body: Blob, onBytes: (loaded: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new PartError(xhr.status)));
    xhr.onerror = () => reject(new PartError(0));
    xhr.ontimeout = () => reject(new PartError(0));
    xhr.onabort = () => reject(aborted());
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

async function uploadInParts(botId: string, file: File, opts: UploadOptions): Promise<UploadResult> {
  const { signal } = opts;
  const total = file.size;

  // While the browser is offline, parts in flight are stopped at once (they would fail anyway)
  // and every worker waits for the connection; the upload then carries on by itself.
  let offline = new AbortController();
  const goOffline = () => {
    offline.abort();
    offline = new AbortController();
    opts.onPhase?.('paused');
  };
  const goOnline = () => opts.onPhase?.('uploading');
  window.addEventListener('offline', goOffline);
  window.addEventListener('online', goOnline);

  try {
    if (!navigator.onLine) {
      opts.onPhase?.('paused');
      await online(signal);
      opts.onPhase?.('uploading');
    }

    // 1. The same file (name, size and date) started earlier, in this browser or another? Resume it.
    let status: UploadStatus | null = null;
    const candidates = readRemembered()
      .filter((r) => r.botId === botId && sameFile(file, r.name, r.size, r.lastModified))
      .map((r) => r.uploadId);
    if (!candidates.length && !opts.replaceDocumentId) {
      const open = await listOpenUploads(botId).catch(() => [] as OpenUpload[]);
      candidates.push(...open.filter((u) => sameFile(file, u.filename, u.size, u.lastModified)).map((u) => u.uploadId));
    }
    for (const id of candidates) {
      try {
        const st = await api<UploadStatus>(`/api/uploads/${id}`, { signal });
        if (st.status === 'done' && st.documentId) {
          forget(id);
          return await result(botId, { documentId: st.documentId }, signal);
        }
        if (st.status === 'uploading') {
          status = st;
          break;
        }
        forget(id);
      } catch (e) {
        if (isAbort(e)) throw e;
        if (e instanceof ApiError && e.status !== 0 && e.status < 500) forget(id);
      }
    }
    if (!status) {
      const started = await post<OpenUpload>(`/api/bots/${botId}/uploads`, {
        filename: file.name,
        size: file.size,
        lastModified: file.lastModified,
        categoryId: opts.categoryId ?? null,
        replaceDocumentId: opts.replaceDocumentId ?? null,
      });
      status = { ...started, parts: [], uploadedBytes: 0, assembled: false };
    } else if (status.uploadedBytes > 0) opts.onPhase?.('uploading', 'resumed');
    const up = status;
    remember({ uploadId: up.uploadId, botId, name: file.name, size: file.size, lastModified: file.lastModified, savedAt: Date.now() });

    // 2. Send what storage does not have yet, three parts at a time.
    const sizeOf = (n: number) => (n < up.partCount ? up.partSize : total - (up.partCount - 1) * up.partSize);
    let stored = up.assembled ? total : up.parts.reduce((s, p) => s + p.size, 0);
    const inFlight = new Map<number, number>();
    let lastReport = 0;
    const report = (force = false) => {
      if (!force && Date.now() - lastReport < 100) return;
      lastReport = Date.now();
      let sent = stored;
      for (const b of inFlight.values()) sent += b;
      opts.onProgress?.(Math.min(sent, total), total);
    };
    report(true);

    const urls = new Map<number, { url: string; until: number }>();
    const urlFor = async (n: number, waiting: number[]) => {
      const known = urls.get(n);
      if (known && known.until - Date.now() > 5 * 60_000) return known.url;
      // One call signs this part and the next few that are waiting.
      const batch = [n, ...waiting.filter((m) => m !== n && !urls.has(m))].slice(0, 12);
      const res = await post<{ urls: { partNumber: number; url: string }[]; expiresIn: number }>(`/api/uploads/${up.uploadId}/parts`, { partNumbers: batch });
      for (const u of res.urls) urls.set(u.partNumber, { url: u.url, until: Date.now() + res.expiresIn * 1000 });
      return urls.get(n)!.url;
    };

    const failed = new AbortController();
    const stop = () => failed.abort();
    signal?.addEventListener('abort', stop, { once: true });

    const sendPart = async (n: number, waiting: number[]) => {
      let tries = 0;
      for (;;) {
        await online(failed.signal);
        const attempt = offline.signal;
        const either = new AbortController();
        const cut = () => either.abort();
        attempt.addEventListener('abort', cut, { once: true });
        failed.signal.addEventListener('abort', cut, { once: true });
        try {
          const url = await urlFor(n, waiting);
          const start = (n - 1) * up.partSize;
          await putPart(url, file.slice(start, start + sizeOf(n)), (b) => {
            inFlight.set(n, b);
            report();
          }, either.signal);
          inFlight.delete(n);
          stored += sizeOf(n);
          report(true);
          return;
        } catch (e) {
          inFlight.delete(n);
          report(true);
          if (failed.signal.aborted) throw signal?.aborted ? aborted() : e;
          // Gone offline (or stopped because of it): wait for the connection without using up a try.
          if (!navigator.onLine || (isAbort(e) && attempt.aborted)) continue;
          if (e instanceof ApiError && e.status !== 0 && e.status < 500 && e.status !== 429) throw e;
          // 403 from storage: the signed URL expired during a long pause. Sign it again.
          if (e instanceof PartError && e.status === 403) urls.delete(n);
          if (e instanceof PartError && e.status === 404) throw new ApiError(410, 'This upload has expired. Choose the file again to start over.', 'expired');
          tries++;
          if (tries >= MAX_TRIES) throw new ApiError(0, 'The upload stopped because storage could not be reached. Choose the same file again to continue where it stopped.', 'network');
          opts.onPhase?.('retrying');
          await sleep(backoff(tries), failed.signal);
          if (navigator.onLine) opts.onPhase?.('uploading');
        } finally {
          attempt.removeEventListener('abort', cut);
          failed.signal.removeEventListener('abort', cut);
        }
      }
    };

    const sendAll = async (numbers: number[]) => {
      const queue = [...numbers];
      const worker = async () => {
        while (queue.length) {
          const n = queue.shift()!;
          await sendPart(n, queue);
        }
      };
      try {
        // Parts in flight are lost when the connection drops, so on a fresh upload the first part
        // goes alone: something is kept early even on a slow line. Then three at a time.
        if (stored === 0 && queue.length > 1) await sendPart(queue.shift()!, queue);
        await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
      } catch (e) {
        failed.abort();
        throw e;
      }
    };

    try {
      if (!up.assembled) {
        const have = new Set(up.parts.map((p) => p.partNumber));
        await sendAll(Array.from({ length: up.partCount }, (_, i) => i + 1).filter((n) => !have.has(n)));
      }

      // 3. Ask the server to put the parts together, check the file and add the document.
      opts.onPhase?.('finishing');
      let tries = 0;
      for (;;) {
        await online(failed.signal);
        try {
          const done = await post<CompleteOut>(`/api/uploads/${up.uploadId}/complete`, {});
          forget(up.uploadId);
          report(true);
          return await result(botId, done, signal);
        } catch (e) {
          if (isAbort(e) || failed.signal.aborted) throw signal?.aborted ? aborted() : e;
          if (!(e instanceof ApiError)) throw e;
          if (e.code === 'missing_parts' && tries < 3) {
            // A part went missing on the way: send whatever storage does not have, then finish again.
            tries++;
            const st = await api<UploadStatus>(`/api/uploads/${up.uploadId}`);
            const have = new Set(st.parts.map((p) => p.partNumber));
            stored = st.uploadedBytes;
            opts.onPhase?.('uploading');
            await sendAll(Array.from({ length: up.partCount }, (_, i) => i + 1).filter((n) => !have.has(n)));
            opts.onPhase?.('finishing');
            continue;
          }
          const transient = e.status === 0 || e.status >= 500 || e.code === 'busy' || e.status === 429;
          if (transient && tries < MAX_TRIES) {
            tries++;
            await sleep(e.code === 'busy' ? 2000 : backoff(tries), failed.signal);
            continue;
          }
          // The file itself was refused (wrong type) or the upload is gone: nothing left to resume.
          if (e.code === 'unreadable' || e.code === 'expired' || e.code === 'failed') forget(up.uploadId);
          throw e;
        }
      }
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  } finally {
    window.removeEventListener('offline', goOffline);
    window.removeEventListener('online', goOnline);
  }
}

/** The finished document, as the documents list shows it. */
async function result(botId: string, done: CompleteOut, signal?: AbortSignal): Promise<UploadResult> {
  let document: Doc | null = null;
  if (done.documentId) {
    const list = await api<Doc[]>(`/api/bots/${botId}/documents`, { signal }).catch(() => [] as Doc[]);
    document = list.find((d) => d.id === done.documentId) ?? null;
  }
  return { document, reusedFile: !!done.reusedFile, duplicate: !!done.duplicate, restoredOriginal: !!done.restoredOriginal };
}
