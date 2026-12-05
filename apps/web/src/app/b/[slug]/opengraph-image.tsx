import { themeTokens, type Appearance } from '@sutra/shared';
import { ImageResponse } from 'next/og';

const API = process.env.SUTRA_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4801}`;

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'Ask a question. Every answer shows where it came from.';

/**
 * The picture WhatsApp, Instagram and other apps show when the chat page's link is shared: the assistant's name
 * and initial in the shop's own colours, under a band of its accent, as the chat itself looks.
 */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const res = /^[a-z0-9-]{1,60}$/.test(slug) ? await fetch(`${API}/v1/share/${slug}`, { cache: 'no-store' }).catch(() => null) : null;
  const share = res?.ok ? ((await res.json()) as { name: string; appearance: Appearance }) : null;
  const name = (share?.name ?? 'Ask us').slice(0, 40);
  const t = themeTokens(share?.appearance ?? { preset: 'atelier-noir', accent: '#C9A24A', palette: null }, null);
  const initial = (name.trim()[0] ?? 'A').toUpperCase();
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: t['--bg'], color: t['--text'] }}>
      <div style={{ height: 96, display: 'flex', background: t['--accent'] }} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 90px', gap: 34 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 34 }}>
          <div style={{ width: 128, height: 128, borderRadius: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', background: t['--accent'], color: t['--accent-text'], fontSize: 72, fontWeight: 700 }}>{initial}</div>
          <div style={{ display: 'flex', fontSize: 76, fontWeight: 700, letterSpacing: -1 }}>{name}</div>
        </div>
        <div style={{ display: 'flex', fontSize: 38, color: t['--muted'] }}>Ask a question. Every answer shows where it came from.</div>
      </div>
    </div>,
    size,
  );
}
