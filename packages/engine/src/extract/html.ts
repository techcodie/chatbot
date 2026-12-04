import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Parser } from 'htmlparser2';
import type { Block } from '../chunker';
import type { ExtractedPage, ExtractOptions } from './types';

const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'aside', 'form', 'template', 'iframe', 'button', 'select']);
const BLOCK = new Set(['p', 'li', 'dd', 'dt', 'blockquote', 'pre', 'td', 'th', 'div', 'section', 'article', 'main', 'tr', 'figcaption', 'caption', 'address']);

/** Streaming HTML-to-blocks converter (used for uploaded HTML and for crawled pages). */
export class HtmlBlocks {
  readonly blocks: Block[] = [];
  title = '';
  private skipDepth = 0;
  private heading = 0;
  private buf = '';
  private inTitle = false;
  private readonly parser: Parser;

  constructor(private readonly page: number | null) {
    this.parser = new Parser(
      {
        onopentag: (name) => {
          if (SKIP.has(name)) {
            this.skipDepth++;
            return;
          }
          if (name === 'title') this.inTitle = true;
          const h = /^h([1-6])$/.exec(name);
          if (h) {
            this.flush();
            this.heading = Number(h[1]);
          } else if (BLOCK.has(name) || name === 'br') {
            if (name === 'br') this.buf += '\n';
            else this.flush();
          }
          if (name === 'li') this.buf += '• ';
        },
        ontext: (text) => {
          if (this.inTitle) this.title += text;
          if (this.skipDepth > 0) return;
          this.buf += text;
        },
        onclosetag: (name) => {
          if (SKIP.has(name)) {
            this.skipDepth = Math.max(0, this.skipDepth - 1);
            return;
          }
          if (name === 'title') this.inTitle = false;
          if (/^h[1-6]$/.test(name) || BLOCK.has(name)) this.flush();
        },
      },
      { decodeEntities: true, lowerCaseTags: true },
    );
  }

  private flush(): void {
    const text = this.buf.replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*/g, '\n').trim();
    this.buf = '';
    if (!text || text === '•') {
      this.heading = 0;
      return;
    }
    if (this.heading > 0) this.blocks.push({ type: 'heading', level: this.heading, text: text.replace(/\s+/g, ' '), page: this.page });
    else this.blocks.push({ type: 'para', text, page: this.page });
    this.heading = 0;
  }

  write(chunk: string): void {
    this.parser.write(chunk);
  }

  end(): void {
    this.parser.end();
    this.flush();
    this.title = this.title.replace(/\s+/g, ' ').trim();
  }
}

/** Uploaded .html file. */
export async function* extractHtml(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const size = (await stat(path)).size || 1;
  const h = new HtmlBlocks(null);
  let read = 0;
  let index = 0;
  for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 64 * 1024 })) {
    opts.signal?.throwIfAborted();
    read += Buffer.byteLength(chunk as string);
    h.write(chunk as string);
    while (h.blocks.length >= 40) {
      const blocks = h.blocks.splice(0, 40);
      const p: ExtractedPage = { index, page: null, total: null, blocks, progress: { done: Math.min(99, Math.round((read / size) * 100)), total: 100, unit: 'percent' } };
      index++;
      if (p.index >= opts.startIndex) yield p;
    }
  }
  h.end();
  if (h.title) opts.onMeta?.({ title: h.title });
  if (h.blocks.length && index >= opts.startIndex) {
    yield { index, page: null, total: null, blocks: h.blocks.splice(0), progress: { done: 100, total: 100, unit: 'percent' } };
  }
}

export interface CrawledPage {
  url: string;
  title: string;
  html: string;
}

/** A crawl snapshot: one JSON object per line ({url, title, html}); each web page becomes a "page". */
export async function* extractCrawl(path: string, opts: ExtractOptions): AsyncGenerator<ExtractedPage> {
  const lines: number[] = [];
  // First pass counts pages so progress can say "page 3 of 12" (cheap: line count only).
  const counter = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const l of counter) if (l.trim()) lines.push(1);
  const total = lines.length;
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  let n = 0;
  const pages: { url: string; title: string }[] = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    n++;
    opts.signal?.throwIfAborted();
    let rec: CrawledPage;
    try {
      rec = JSON.parse(line) as CrawledPage;
    } catch {
      continue;
    }
    pages.push({ url: rec.url, title: rec.title });
    if (n - 1 < opts.startIndex) continue;
    const h = new HtmlBlocks(n);
    h.write(rec.html);
    h.end();
    const title = rec.title || h.title || rec.url;
    const blocks: Block[] = [{ type: 'heading', level: 1, text: title, page: n }, ...h.blocks.filter((b) => !(b.type === 'heading' && b.text === title))];
    yield { index: n - 1, page: n, total, blocks, progress: { done: n, total, unit: 'page' } };
  }
  opts.onMeta?.({ pageCount: total });
  void pages;
}
