/** Settings read from the embedding <script> tag. */
export type Mode = 'bubble' | 'page' | 'inline';

export interface Boot {
  /** Publishable key (data-bot). */
  key: string;
  /** Origin the script was served from; every API call goes there. */
  base: string;
  mode: Mode;
  /** CSS selector of the container for data-mode="inline". */
  target: string | null;
  /** Dashboard designer preview: no feedback or analytics calls. */
  preview: boolean;
  /** Optional theme preset override (data-theme), or "follow" to wear the colours of the page the widget is on. */
  theme: string | null;
  /** Open on load (data-open="1"). */
  open: boolean;
  /** Force a voice engine for testing: "server" (Whisper on our server) or "browser". */
  voice: 'auto' | 'server' | 'browser';
  /** A question typed in and asked once on load (landing-page hero). */
  ask: string | null;
  /** Show "Made with Sutra" in the full-page chat (data-credit="1", set by the hosted page). */
  credit: boolean;
}

export function readBoot(): Boot | null {
  const current = document.currentScript as HTMLScriptElement | null;
  const s = current?.dataset.bot ? current : document.querySelector<HTMLScriptElement>('script[data-bot][src*="widget.js"]');
  if (!s) return null;
  const key = (s.dataset.bot ?? '').trim();
  if (!key) {
    console.warn('[Sutra] The widget script needs data-bot="pk_…" (your publishable key).');
    return null;
  }
  let base = location.origin;
  try {
    base = new URL(s.src, location.href).origin;
  } catch {
    // keep the page origin
  }
  const m = s.dataset.mode;
  const v = s.dataset.voice;
  return {
    key,
    base,
    mode: m === 'page' || m === 'inline' ? m : 'bubble',
    target: s.dataset.target ?? null,
    preview: s.dataset.preview === '1',
    theme: s.dataset.theme ?? null,
    open: s.dataset.open === '1',
    voice: v === 'server' || v === 'browser' ? v : 'auto',
    ask: s.dataset.ask?.trim().slice(0, 300) || null,
    credit: s.dataset.credit === '1',
  };
}
