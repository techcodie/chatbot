import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import type { RenderParameters } from 'pdfjs-dist/types/src/display/api';
import { openPdf } from './extract/pdf';

const THUMB_W = 320;

/** Renders the first page of a PDF to a small WebP (made once per stored file). */
export async function pdfThumbnail(path: string): Promise<Buffer> {
  const { doc, close } = await openPdf(path);
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = THUMB_W / base.width;
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport } as unknown as RenderParameters).promise;
    page.cleanup();
    return await canvas.encode('webp', 78);
  } finally {
    await close();
  }
}

/** Renders a PDF page to PNG for OCR (scanned pages). */
export async function pdfPageImage(path: string, pageNo: number, scale = 2): Promise<Buffer> {
  const { doc, close } = await openPdf(path);
  try {
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport } as unknown as RenderParameters).promise;
    page.cleanup();
    return await canvas.encode('png');
  } finally {
    await close();
  }
}

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
      if (lines.length === maxLines) break;
    } else cur = next;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

/**
 * A "first page" for documents without pages (Word, text, sheets, web pages): an ivory sheet
 * with the title and the opening lines, in the same atelier style as the rest of the product.
 */
export async function textThumbnail(title: string, opening: string, kindLabel: string): Promise<Buffer> {
  const W = THUMB_W;
  const H = Math.round(W * 1.3);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FBF7EF';
  ctx.fillRect(0, 0, W, H);
  // Stitched border.
  ctx.strokeStyle = '#C9A24A';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 5]);
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.setLineDash([]);
  ctx.fillStyle = '#8A6420';
  ctx.font = '600 13px sans-serif';
  ctx.fillText(kindLabel.toUpperCase(), 30, 46);
  ctx.fillStyle = '#1E1824';
  ctx.font = '600 24px serif';
  const titleLines = wrap(ctx, title, W - 60, 3);
  let y = 84;
  for (const l of titleLines) {
    ctx.fillText(l, 30, y);
    y += 30;
  }
  ctx.strokeStyle = '#E6DCCB';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(30, y - 6);
  ctx.lineTo(W - 30, y - 6);
  ctx.stroke();
  ctx.fillStyle = '#5E5466';
  ctx.font = '14px serif';
  const body = wrap(ctx, opening.replace(/\s+/g, ' '), W - 60, Math.floor((H - y - 40) / 21));
  y += 20;
  for (const l of body) {
    ctx.fillText(l, 30, y);
    y += 21;
  }
  return await canvas.encode('webp', 80);
}
