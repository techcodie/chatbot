import { themeTokens, type Appearance } from '@sutra/shared';

/**
 * A card for the shop counter: the assistant's name and logo (or initial), a band of the shop's accent, the QR
 * code that opens the chat page, a line saying what scanning does, and the page's address for anyone without a
 * camera. A6 at 300 dpi, drawn in the browser from the QR the API already serves, downloaded as a PNG.
 * The QR stays dark on white with a quiet margin, so it scans; the accent only frames it.
 */

export const CARD = { width: 1240, height: 1748 };

const INK = '#1E1626';
const PAPER = '#FFFDF8';
const SERIF = '"Fraunces Variable", "Cormorant Garamond", Georgia, serif';
const SANS = '"Manrope Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** The address as people would type it: no scheme, no trailing slash. */
export function plainAddress(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

/** The longest start of `text` that fits `max` pixels in the current font, with an ellipsis when cut. */
export function fitText(measure: (s: string) => number, text: string, max: number): string {
  if (measure(text) <= max) return text;
  let s = text;
  while (s.length > 1 && measure(`${s}…`) > max) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** Source and target rectangles for drawImage: where an image goes in a square face of `size`. */
export interface Placement {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * How a logo of w×h sits in the square face: a square or nearly square logo fills it, centre-cropped; a wide or tall
 * one, such as a wordmark, fits whole on the white disc with a margin. Never stretched, so a printed card never
 * shows a squashed logo.
 */
export function logoPlacement(w: number, h: number, size: number): Placement {
  if (!(w > 0 && h > 0)) return { sx: 0, sy: 0, sw: w, sh: h, dx: 0, dy: 0, dw: size, dh: size };
  const r = w / h;
  if (r >= 0.85 && r <= 1.18) {
    const side = Math.min(w, h);
    return { sx: (w - side) / 2, sy: (h - side) / 2, sw: side, sh: side, dx: 0, dy: 0, dw: size, dh: size };
  }
  const k = (size * 0.78) / Math.max(w, h);
  const dw = w * k;
  const dh = h * k;
  return { sx: 0, sy: 0, sw: w, sh: h, dx: (size - dw) / 2, dy: (size - dh) / 2, dw, dh };
}

function load(src: string, cors: boolean): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface CardInput {
  appearance: Appearance;
  /** Same-origin address of the QR as SVG. */
  qrUrl: string;
  /** The chat page's address. */
  shareUrl: string;
}

/** Draws the card and returns it as a PNG. */
export async function drawCounterCard({ appearance: a, qrUrl, shareUrl }: CardInput): Promise<Blob> {
  const t = themeTokens(a, null);
  const accent = t['--accent'] ?? '#C9A24A';
  const onAccent = t['--accent-text'] ?? INK;
  const name = a.botName.trim() || 'Ask us';
  await Promise.all([document.fonts.load(`600 80px ${SERIF}`), document.fonts.load(`600 40px ${SANS}`)]).catch(() => undefined);
  const logoUrl = a.logoUrl && /^https:\/\/\S+$/.test(a.logoUrl) ? a.logoUrl : null;
  // A logo from another website can only be drawn if that website allows it; otherwise the initial stands in.
  const [qr, logo] = await Promise.all([load(qrUrl, false), logoUrl ? load(logoUrl, true) : Promise.resolve(null)]);
  if (!qr) throw new Error('Could not load the QR code. Try again.');

  const canvas = document.createElement('canvas');
  canvas.width = CARD.width;
  canvas.height = CARD.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw the card.');
  const W = CARD.width;
  const mid = W / 2;

  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, CARD.height);
  // The colour band across the top, as the chat's header band, with a pinked edge.
  const band = 250;
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, W, band);
  const tooth = 24;
  ctx.beginPath();
  for (let x = 0; x < W; x += tooth) {
    ctx.moveTo(x, band - 1);
    ctx.lineTo(x + tooth / 2, band + tooth / 2);
    ctx.lineTo(x + tooth, band - 1);
  }
  ctx.fill();

  // The face: the logo or the initial, on a disc over the band's edge.
  const face = 220;
  const fy = band - face / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(30,22,38,.22)';
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 10;
  roundRect(ctx, mid - face / 2, fy, face, face, 54);
  ctx.fillStyle = logo ? '#FFFFFF' : accent;
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, mid - face / 2, fy, face, face, 54);
  ctx.clip();
  if (logo) {
    const l = logoPlacement(logo.naturalWidth || face, logo.naturalHeight || face, face);
    ctx.drawImage(logo, l.sx, l.sy, l.sw, l.sh, mid - face / 2 + l.dx, fy + l.dy, l.dw, l.dh);
  } else {
    ctx.fillStyle = onAccent;
    ctx.font = `600 120px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((name[0] ?? 'A').toUpperCase(), mid, fy + face / 2 + 6);
  }
  ctx.restore();
  ctx.lineWidth = 6;
  ctx.strokeStyle = PAPER;
  roundRect(ctx, mid - face / 2, fy, face, face, 54);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = `600 86px ${SERIF}`;
  ctx.fillText(fitText((s) => ctx.measureText(s).width, name, W - 160), mid, band + face / 2 + 150);
  ctx.font = `600 44px ${SANS}`;
  ctx.fillStyle = '#4A3F52';
  ctx.fillText('Scan to ask us anything', mid, band + face / 2 + 230);

  // The QR: dark on white with its quiet margin, in a frame of the accent.
  const q = 760;
  const qy = band + face / 2 + 300;
  roundRect(ctx, mid - q / 2 - 36, qy - 36, q + 72, q + 72, 44);
  ctx.fillStyle = accent;
  ctx.fill();
  roundRect(ctx, mid - q / 2 - 22, qy - 22, q + 44, q + 44, 32);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qr, mid - q / 2, qy, q, q);

  ctx.fillStyle = '#4A3F52';
  ctx.font = `500 36px ${SANS}`;
  ctx.fillText('Every answer shows where it came from.', mid, qy + q + 110);
  ctx.fillStyle = INK;
  ctx.font = `700 38px ${SANS}`;
  ctx.fillText(fitText((s) => ctx.measureText(s).width, plainAddress(shareUrl), W - 160), mid, qy + q + 170);

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture.'))), 'image/png'));
}
