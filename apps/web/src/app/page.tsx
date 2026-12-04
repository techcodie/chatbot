import { ArrowRight, BookOpenText, FileSearch, Mic, MessageSquareHeart, ShieldCheck, Upload } from 'lucide-react';
import Link from 'next/link';
import Script from 'next/script';
import { PRODUCT_NAME } from '@sutra/shared';
import { Logo, ThemeToggle } from '@/components/brand';
import { CopySnippet } from '@/components/copy-snippet';

const PUBLIC_URL = (process.env.PUBLIC_URL ?? 'http://localhost:4800').replace(/\/$/, '');
const DEMO_KEY = 'pk_live_costumeatelier0demo';
const SNIPPET = `<!-- ${PRODUCT_NAME} chatbot -->\n<script src="${PUBLIC_URL}/widget.js"\n        data-bot="pk_live_8f3k2..." defer></script>`;

const STEPS = [
  {
    icon: Upload,
    title: 'Give it your documents',
    text: 'Drop in a price list, a care guide, a rental policy or a whole costume history book. PDF, Word, spreadsheets, web pages.',
  },
  {
    icon: BookOpenText,
    title: 'Sutra reads every page',
    text: 'It reads in the background, page by page, and learns the words and the meaning of each passage. Nothing leaves our server.',
  },
  {
    icon: MessageSquareHeart,
    title: 'Visitors ask, by voice or typing',
    text: 'Every answer is a passage from your own documents, with its title and page. If nothing fits, Sutra says so and offers a person.',
  },
];

const FEATURES = [
  { icon: Mic, title: 'Speak or type', text: 'Live captions in Indian English, answers read aloud.' },
  { icon: FileSearch, title: 'Open the source', text: 'Jump to the exact page of the PDF, highlighted.' },
  { icon: ShieldCheck, title: 'No AI key, ever', text: 'Free models on our own server. Your customers need nothing.' },
];

export default function Landing() {
  return (
    <div className="woven min-h-dvh">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-6">
        <Logo />
        <nav className="flex items-center gap-1 text-sm" aria-label="Main">
          <a href="#how" className="hidden rounded-lg px-3 py-2 text-muted hover:text-text md:inline">
            How it works
          </a>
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

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-5 pb-16 pt-8 sm:px-6 lg:grid-cols-[1.2fr_1fr] lg:gap-12 lg:pt-14">
          <div className="animate-rise">
            <p className="eyebrow">For costume houses, tailors and wardrobe teams</p>
            <h1 className="mt-4 text-[2.5rem] font-semibold leading-[1.06] tracking-tight sm:text-5xl lg:text-[3.35rem]">
              Answers from your own documents, <em className="font-display not-italic text-accent-text">with the page they came from.</em>
            </h1>
            <p className="mt-5 max-w-xl text-base text-muted sm:text-lg sm:leading-8">
              {PRODUCT_NAME} is a chat assistant for your website. It reads your price lists, care guides and books, then answers visitors in plain words, by voice or text, and never makes anything up.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/signup" className="inline-flex h-12 items-center gap-2 rounded-xl bg-accent px-6 font-semibold text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.2)] hover:brightness-110">
                Create your assistant <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <Link href="/login?demo=1" className="inline-flex h-12 items-center rounded-xl border border-line-strong px-6 font-semibold text-text hover:border-accent/60">
                Explore the sample dashboard
              </Link>
            </div>
            <ul className="mt-10 grid gap-x-5 gap-y-4 sm:grid-cols-3">
              {FEATURES.map((f) => (
                <li key={f.title} className="flex gap-3">
                  <f.icon size={18} className="mt-0.5 shrink-0 text-accent-text" aria-hidden="true" />
                  <span>
                    <span className="block text-sm font-semibold text-text">{f.title}</span>
                    <span className="text-[13px] leading-5 text-muted">{f.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="relative mx-auto w-full max-w-[440px]">
            <div aria-hidden="true" className="absolute -inset-4 rounded-[28px] border border-dashed border-accent/30" />
            <div className="relative overflow-hidden rounded-[22px] border border-line-strong bg-surface shadow-[var(--shadow-lift)]">
              <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-2xs font-semibold text-faint">
                <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
                Live: the sample Costume Atelier assistant, answering from the built-in library
              </div>
              <div id="sutra-hero" className="h-[600px] max-h-[78dvh] w-full" />
            </div>
          </div>
        </section>

        <section className="border-y border-line bg-elev/60">
          <div className="mx-auto grid max-w-6xl gap-8 px-5 py-16 sm:px-6 lg:grid-cols-[1fr_1.1fr] lg:items-center">
            <div>
              <p className="eyebrow">Install in a minute</p>
              <h2 className="mt-3 text-3xl font-semibold">Three lines, on any website.</h2>
              <p className="mt-3 max-w-md text-muted">
                Paste the snippet before <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-sm">&lt;/body&gt;</code>. The key in it is a publishable key: safe in page source, and it only works on the websites you allow. It is not an AI key.
              </p>
            </div>
            <CopySnippet code={SNIPPET} />
          </div>
        </section>

        <section id="how" className="mx-auto max-w-6xl scroll-mt-8 px-5 py-20 sm:px-6">
          <p className="eyebrow">How it works</p>
          <h2 className="mt-3 max-w-xl text-3xl font-semibold">From your shelf of documents to answers, in three steps.</h2>
          <ol className="mt-10 grid gap-5 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="panel relative p-6">
                <span className="font-display text-5xl font-semibold text-accent-text/30" aria-hidden="true">
                  {i + 1}
                </span>
                <s.icon size={22} className="mt-4 text-accent-text" aria-hidden="true" />
                <h3 className="mt-3 text-xl font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{s.text}</p>
                {i < 2 && <span aria-hidden="true" className="thread-line absolute -right-5 top-1/2 hidden w-5 md:block" />}
              </li>
            ))}
          </ol>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-5 py-8 text-sm text-faint sm:flex-row sm:items-center sm:px-6">
          <Logo size={24} />
          <p>Answers come only from your documents. Built-in library: public-domain books from Project Gutenberg.</p>
          <a href={`http://localhost:4802`} className="font-semibold text-muted hover:text-text">
            See it on a demo shop →
          </a>
        </div>
      </footer>

      <Script src="/widget.js" data-bot={DEMO_KEY} data-mode="inline" data-target="#sutra-hero" data-ask="How should I store a velvet costume?" strategy="afterInteractive" />
    </div>
  );
}
