import type { DocKind } from '@sutra/shared';
import type { Block } from '../chunker';

export interface ExtractedPage {
  /** Sequence number used for checkpoints (0-based). */
  index: number;
  /** Real page number (1-based) for paginated formats, otherwise null. */
  page: number | null;
  /** Total real pages when known. */
  total: number | null;
  blocks: Block[];
  progress: { done: number; total: number; unit: 'page' | 'percent' | 'row' };
  /** A PDF page with no text layer: it needs OCR. */
  scanned?: boolean;
}

export interface ExtractMeta {
  title?: string;
  pageCount?: number;
  /** Q/A pairs found in a two-column sheet; these become FAQs instead of chunks. */
  faqs?: { question: string; answer: string }[];
}

export interface ExtractOptions {
  startIndex: number;
  maxPages: number;
  signal?: AbortSignal;
  onMeta?: (meta: ExtractMeta) => void;
}

export type Extractor = (path: string, opts: ExtractOptions) => AsyncGenerator<ExtractedPage>;

export class ExtractError extends Error {
  constructor(
    message: string,
    /** Safe to show to the owner. */
    public readonly friendly: string,
  ) {
    super(message);
  }
}

export const LIMITS = {
  maxFileBytes: 200 * 1024 * 1024,
  maxPages: 2000,
  maxDocxUncompressed: 120 * 1024 * 1024,
  maxXlsxUncompressed: 200 * 1024 * 1024,
  maxRows: 50_000,
  crawlMaxPages: 40,
  crawlMaxPageBytes: 3 * 1024 * 1024,
};

export type { DocKind };
