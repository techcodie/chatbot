import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';
import { pdfPageImage } from '@sutra/engine/thumbs';
import { config } from '../config';
import type { Logger } from '../log';

/**
 * OCR for scanned PDF pages with tesseract.js (English), on our own server, in the background
 * worker. The Tesseract worker starts on first use and stops after a minute of no work.
 */
export interface Ocr {
  (path: string, page: number): Promise<string | null>;
  /** Stops the Tesseract worker now (at shutdown, so the process can end by itself). */
  close(): Promise<void>;
}

export function createOcr(log: Logger): Ocr {
  let worker: Promise<Worker> | null = null;
  let idle: NodeJS.Timeout | null = null;
  const cachePath = join(config.modelsDir, 'tesseract');
  mkdirSync(cachePath, { recursive: true });

  const get = (): Promise<Worker> => {
    if (!worker) worker = createWorker('eng', 1, { cachePath, logger: () => undefined, errorHandler: () => undefined });
    return worker;
  };
  const scheduleStop = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      const w = worker;
      worker = null;
      void w?.then((x) => x.terminate()).catch(() => undefined);
    }, 60_000);
  };

  const ocr = async (path: string, page: number) => {
    try {
      const img = await pdfPageImage(path, page, 2);
      const w = await get();
      const { data } = await w.recognize(img);
      scheduleStop();
      return data.text ?? null;
    } catch (err) {
      log.warn({ page, err: (err as Error).message }, 'ocr failed');
      return null;
    }
  };
  const close = async () => {
    if (idle) clearTimeout(idle);
    const w = worker;
    worker = null;
    await w?.then((x) => x.terminate()).catch(() => undefined);
  };
  return Object.assign(ocr, { close });
}
