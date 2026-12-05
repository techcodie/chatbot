import { themeTokens, type Appearance } from '@sutra/shared';
import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import Script from 'next/script';
import { cache } from 'react';
import { publicBase } from '@/lib/public-url';

const API = process.env.SUTRA_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4801}`;

interface Share {
  name: string;
  publishableKey: string;
  appearance: Appearance;
}

// One fetch per request, shared by the metadata, the viewport colour and the page.
const load = cache(async (slug: string): Promise<Share | null> => {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const res = await fetch(`${API}/v1/share/${slug}`, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json()) as Share;
});

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const s = await load(slug);
  if (!s) return { title: 'Chat page not found' };
  // The shop's own page: its name alone in the tab and in link previews, without the product's name after it.
  const title = `Ask ${s.name}`;
  const description = `Chat with ${s.name}. Answers come from its own documents, with the page they came from.`;
  // Read when the page is asked for, so the picture and the address in a shared link carry this server's PUBLIC_URL.
  return {
    metadataBase: publicBase(),
    title: { absolute: title },
    description,
    openGraph: { title, description, type: 'website', url: `/b/${slug}` },
    twitter: { card: 'summary_large_image', title, description },
  };
}

/** The phone's browser bar takes the chat's background, so the page reads as one surface. */
export async function generateViewport({ params }: { params: Promise<{ slug: string }> }): Promise<Viewport> {
  const s = await load((await params).slug);
  return s ? { themeColor: themeTokens(s.appearance, null)['--bg'] } : {};
}

/**
 * The hosted chat page: a full-page assistant for shops without a website, shared by link or QR code. The widget
 * draws the whole page (a rail of chats, the conversation and its sources) and carries the "Made with Sutra" credit.
 */
export default async function SharePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const share = await load(slug);
  if (!share) notFound();
  // The same colours the widget draws with, so nothing flashes before it mounts and a website palette reaches the page too.
  const look = themeTokens(share.appearance, null);
  // The page's main landmark, so nothing on it sits outside one; the widget's chat inside is its own named region.
  return (
    <main className="flex h-dvh flex-col" style={{ background: look['--bg'], color: look['--text'] }} aria-label={`Chat with ${share.name}`}>
      <div id="sutra-page" className="min-h-0 flex-1" />
      <Script src="/widget.js" data-bot={share.publishableKey} data-mode="page" data-target="#sutra-page" data-credit="1" strategy="afterInteractive" />
    </main>
  );
}
