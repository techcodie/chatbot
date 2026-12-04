import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';
import { pdfPageImage } from '@sutra/engine/thumbs';
import { config } from '../config';
import type { Logger } from '../log';

/**
 * OCR for scanned PDF pages with tesseract.js (English), on our own server, in the background
 * worker. The Tesseract worker starts on first use and stops after a minute with no page to read.
 *
 * tesseract.js never settles a job whose worker is stopped, nor a start that fails, so every step has a time
 * limit: a stuck page is skipped (and the worker replaced) instead of holding up the whole file.
 */
export interface Ocr {
  (path: string, page: number): Promise<string | null>;
  /** Stops the Tesseract worker now (at shutdown, so the process can end by itself). */
  close(): Promise<void>;
}

export interface OcrTimings {
  /** Longest wait for the worker to start, language data download included. */
  startMs: number;
  /** Longest wait for one page. */
  pageMs: number;
  /** Stop the worker after this long with no page to read. */
  idleMs: number;
}

const DEFAULT_TIMINGS: OcrTimings = { startMs: 120_000, pageMs: 120_000, idleMs: 60_000 };

class Timeout extends Error {}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Timeout(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

export function createOcr(log: Logger, timings: Partial<OcrTimings> = {}): Ocr {
  const t = { ...DEFAULT_TIMINGS, ...timings };
  let worker: Promise<Worker> | null = null;
  let idle: NodeJS.Timeout | null = null;
  let busy = 0;
  const cachePath = join(config.modelsDir, 'tesseract');
  mkdirSync(cachePath, { recursive: true });

  // Never awaited: a worker that is stuck, or that never finished starting, may never answer.
  const stop = (w: Promise<Worker> | null) => void w?.then((x) => x.terminate()).catch(() => undefined);

  const get = (): Promise<Worker> => {
    if (worker) return worker;
    const raw = createWorker('eng', 1, { cachePath, logger: () => undefined, errorHandler: () => undefined });
    const starting = within(raw, t.startMs, 'Starting OCR');
    worker = starting;
    starting.catch(() => {
      // Forget a failed or slow start so the next scanned page tries again; stop it if it starts after all.
      if (worker === starting) worker = null;
      stop(raw);
    });
    return starting;
  };

  const scheduleStop = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      idle = null;
      if (busy > 0) return;
      const w = worker;
      worker = null;
      stop(w);
    }, t.idleMs);
    idle.unref();
  };

  const ocr = async (path: string, page: number) => {
    busy++;
    if (idle) clearTimeout(idle);
    idle = null;
    try {
      const img = await pdfPageImage(path, page, 2);
      const w = await get();
      const { data } = await within(w.recognize(img), t.pageMs, `OCR of page ${page}`);
      return data.text ?? null;
    } catch (err) {
      log.warn({ page, err: (err as Error).message }, 'ocr failed');
      if (err instanceof Timeout && worker) {
        // The worker may be stuck on this page: the next page gets a fresh one.
        const w = worker;
        worker = null;
        stop(w);
      }
      return null;
    } finally {
      busy--;
      if (busy === 0) scheduleStop();
    }
  };

  const close = async () => {
    if (idle) clearTimeout(idle);
    idle = null;
    const w = worker;
    worker = null;
    if (w) await within(w.then((x) => x.terminate()), 5_000, 'Stopping OCR').catch(() => undefined);
  };

  return Object.assign(ocr, { close });
}
