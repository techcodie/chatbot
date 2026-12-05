import Link from 'next/link';
import { Logo, ThemeToggle } from '@/components/brand';

/** The landing header, shared with /pricing. The Pricing link shows only while the server runs plans, and at every
 *  width, because it is what a visitor deciding to sign up looks for. */
export function SiteHeader({ showPricing, current }: { showPricing: boolean; current?: 'pricing' }) {
  return (
    <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-6">
      <Logo />
      <nav className="flex items-center gap-1 text-sm" aria-label="Main">
        <a href="/#how" className="hidden rounded-lg px-3 py-2 text-muted hover:text-text md:inline">
          How it works
        </a>
        {showPricing && (
          <Link
            href="/pricing"
            aria-current={current === 'pricing' ? 'page' : undefined}
            className={`rounded-lg px-3 py-2 hover:text-text ${current === 'pricing' ? 'font-semibold text-text' : 'text-muted'}`}
          >
            Pricing
          </Link>
        )}
        <a href="/docs" className="hidden rounded-lg px-3 py-2 text-muted hover:text-text md:inline">
          API
        </a>
        <Link href="/design" className="hidden rounded-lg px-3 py-2 text-muted hover:text-text md:inline">
          Design
        </Link>
        <ThemeToggle />
        <Link href="/login" className="rounded-lg px-3 py-2 font-semibold text-text hover:bg-surface-2">
          Sign in
        </Link>
        <Link href="/signup" className="hidden rounded-lg bg-accent px-4 py-2 font-semibold text-on-accent hover:brightness-110 sm:inline-flex">
          Start free
        </Link>
      </nav>
    </header>
  );
}

/** Read on the server at request time. In development the local demo site is the default; in production the link
 *  shows only when DEMO_URL is set, so a public page never points at localhost. */
function demoUrl(): string {
  return process.env.DEMO_URL || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:4802');
}

/** The landing footer, shared with /pricing. */
export function SiteFooter() {
  const demo = demoUrl();
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-5 py-8 text-sm text-faint sm:flex-row sm:items-center sm:px-6">
        <Logo size={24} />
        <p>Answers come only from your documents. Built-in library: public-domain books from Project Gutenberg.</p>
        {demo && (
          <a href={demo} className="font-semibold text-muted hover:text-text">
            See it on a demo shop →
          </a>
        )}
      </div>
    </footer>
  );
}
