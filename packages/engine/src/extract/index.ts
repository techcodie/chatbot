import type { DocKind } from '@sutra/shared';
import { extractDocx } from './docx';
import { extractCrawl, extractHtml } from './html';
import { extractPdf } from './pdf';
import { extractCsv, extractXlsx } from './sheet';
import { makeTextExtractor } from './text';
import type { Extractor } from './types';

export * from './types';
export { detectKind, mimeFor, zipEntries } from './detect';
export { crawlSite, isPrivateAddress } from './crawl';
export { openPdf } from './pdf';

const EXTRACTORS: Record<DocKind, Extractor> = {
  pdf: extractPdf,
  docx: extractDocx,
  txt: makeTextExtractor(false),
  md: makeTextExtractor(true),
  html: extractHtml,
  csv: extractCsv,
  xlsx: extractXlsx,
  url: extractCrawl,
};

export function extractorFor(kind: DocKind): Extractor {
  return EXTRACTORS[kind];
}

export const KIND_LABEL: Record<DocKind, string> = {
  pdf: 'PDF',
  docx: 'Word',
  txt: 'Text',
  md: 'Markdown',
  html: 'Web page',
  csv: 'Spreadsheet',
  xlsx: 'Spreadsheet',
  url: 'Website',
};
