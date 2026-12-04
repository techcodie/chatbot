import { themeTokens, type Appearance } from '@sutra/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Script from 'next/script';

const API = process.env.SUTRA_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4801}`;

interface Share {
  name: string;
  publishableKey: string;
  appearance: Appearance;
}

async function load(slug: string): Promise<Share | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const res = await fetch(`${API}/v1/share/${slug}`, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json()) as Share;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const s = await load((await params).slug);
  return s ? { title: `Ask ${s.name}`, description: `Chat with ${s.name}. Answers come from its own documents, with the page they came from.` } : { title: 'Chat page not found' };
}

/** The hosted chat page: a full-page assistant for shops without a website, shared by link or QR code. */
export default async function SharePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const share = await load(slug);
  if (!share) notFound();
  // The same colours the widget draws with, so a 'Your website' palette reaches the page around it too.
  const look = themeTokens(share.appearance, null);
  return (
    <div className="flex h-dvh flex-col" style={{ background: look['--bg'], color: look['--text'] }}>
      <div id="sutra-page" className="min-h-0 flex-1" />
      <p className="py-2 text-center text-[11px]" style={{ color: look['--muted'] }}>
        Answers come from {share.name}’s own documents ·{' '}
        <Link href="/" style={{ color: look['--muted'] }} className="underline-offset-2 hover:underline">
          Made with Sutra
        </Link>
      </p>
      <Script src="/widget.js" data-bot={share.publishableKey} data-mode="page" data-target="#sutra-page" strategy="afterInteractive" />
    </div>
  );
}
