'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, FileUp, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Logo, ThemeToggle } from '@/components/brand';
import { CopySnippet } from '@/components/copy-snippet';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/field';
import { ThreadProgress } from '@/components/ui/stitch';
import { api, formatBytes, post } from '@/lib/api';
import { keys } from '@/lib/bot-context';
import type { Bot, Doc, Me, ProgressEvent } from '@/lib/types';
import { ACCEPT, MAX_BYTES, uploadFile } from '@/lib/upload';

const STEPS = ['Name it', 'Add a document', 'Reading', 'Ask it', 'Install'] as const;

function Stepper({ step }: { step: number }) {
  return (
    <ol className="flex items-center gap-0 sm:pb-6" aria-label="Setup steps">
      {STEPS.map((s, i) => (
        <li key={s} className="flex flex-1 items-center last:flex-none" aria-current={i === step ? 'step' : undefined}>
          <span className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold transition-colors ${i < step ? 'border-accent bg-accent text-on-accent' : i === step ? 'border-accent text-accent-text' : 'border-line-strong text-faint'}`}>
            {i < step ? <Check size={14} aria-hidden="true" /> : i + 1}
            <span className="sr-only">
              {s}
              {i < step ? ' (done)' : ''}
            </span>
            <span aria-hidden="true" className={`absolute top-full left-1/2 mt-1.5 hidden -translate-x-1/2 whitespace-nowrap text-2xs font-semibold sm:block ${i === step ? 'text-accent-text' : i < step ? 'text-muted' : 'text-faint'}`}>
              {s}
            </span>
          </span>
          {i < STEPS.length - 1 && <span aria-hidden="true" className={`mx-1.5 h-0 flex-1 border-t-2 border-dashed ${i < step ? 'border-accent' : 'border-line-strong'}`} />}
        </li>
      ))}
    </ol>
  );
}

export default function WelcomePage() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const me = useQuery({ queryKey: keys.me, queryFn: () => api<Me>('/api/auth/me') });
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [library, setLibrary] = useState(true);
  const [bot, setBot] = useState<Bot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sent, setSent] = useState(0);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [hover, setHover] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (me.data && !name) setName(me.data.workspace?.name ? `${me.data.workspace.name.replace(/’s studio$|'s studio$/, '')} assistant` : 'My assistant');
  }, [me.data, name]);

  // Live reading progress for the new assistant.
  useEffect(() => {
    if (!bot) return;
    const es = new EventSource(`/api/bots/${bot.id}/events`);
    es.addEventListener('progress', (e) => {
      try {
        const p = JSON.parse((e as MessageEvent<string>).data) as ProgressEvent;
        if (doc && p.fileId === doc.fileId) setProgress(p);
      } catch {
        // ignore malformed events
      }
    });
    return () => es.close();
  }, [bot, doc]);

  useEffect(() => {
    if (step === 2 && progress?.status === 'ready') {
      const t = setTimeout(() => setStep(3), 900);
      return () => clearTimeout(t);
    }
  }, [step, progress]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await post<{ id: string }>('/api/bots', { name, includeLibrary: library });
      const full = await api<Bot>(`/api/bots/${b.id}`);
      setBot(full);
      try {
        localStorage.setItem('sutra-bot', full.id);
      } catch {
        // private mode
      }
      void qc.invalidateQueries({ queryKey: keys.me });
      setStep(1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (f: File) => {
    if (!bot) return;
    if (f.size > MAX_BYTES) return setError('That file is larger than 200 MB, the limit per file.');
    setFile(f);
    setError(null);
    setStep(2);
    try {
      const r = await uploadFile(bot.id, f, { onProgress: (s) => setSent(s) });
      setDoc(r.document);
      if (r.document?.status === 'ready') setProgress({ fileId: r.document.fileId, documentIds: [r.document.id], status: 'ready', stage: 'done', page: null, totalPages: null, message: 'Already read', chunks: r.document.chunks });
    } catch (e) {
      setError((e as Error).message);
      setStep(1);
    }
  };

  const uploading = step === 2 && !doc;
  const pct = uploading ? (file ? (sent / file.size) * 100 : 0) : progress?.page && progress.totalPages ? (progress.page / progress.totalPages) * 100 : null;
  const isNew = params.get('new') === '1';

  return (
    <div className="woven min-h-dvh">
      <header className="mx-auto flex h-16 max-w-4xl items-center justify-between px-5">
        <Logo href="/app" />
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {(isNew || (me.data?.bots.length ?? 0) > 0) && (
            <Link href="/app" className="rounded-lg px-3 py-2 text-sm text-muted hover:text-text">
              Skip to dashboard
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-5 pb-16 pt-6">
        <Stepper step={step} />
        <section className="panel mt-8 p-6 sm:p-10 animate-rise" key={step} aria-live="polite">
          {step === 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
              className="flex max-w-lg flex-col gap-5"
            >
              <div>
                <p className="eyebrow">Step 1 of 5</p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">{me.data ? `Welcome, ${me.data.user.name.split(' ')[0]}. ` : ''}Name your assistant</h1>
                <p className="mt-2 text-sm text-muted">Visitors see this name at the top of the chat. You can change it later.</p>
              </div>
              <Field label="Assistant name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />}</Field>
              <Switch checked={library} onChange={setLibrary} label="Start with the costume library" description="Six public-domain books about dress, fabric care and sewing, already read. Stored once for everyone, so they use none of your space." />
              {error && (
                <p className="text-sm text-danger" role="alert">
                  {error}
                </p>
              )}
              <div>
                <Button type="submit" size="lg" loading={busy} disabled={!name.trim()} icon={<ArrowRight size={18} />}>
                  Continue
                </Button>
              </div>
            </form>
          )}

          {step === 1 && (
            <div className="flex flex-col gap-5">
              <div>
                <p className="eyebrow">Step 2 of 5</p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">Give it a document</h1>
                <p className="mt-2 text-sm text-muted">A price list, a care guide, your rental terms. PDF, Word, Excel, CSV, Markdown or text.</p>
              </div>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setHover(true);
                }}
                onDragLeave={() => setHover(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setHover(false);
                  const f = e.dataTransfer.files[0];
                  if (f) void upload(f);
                }}
                className={`flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-colors ${hover ? 'border-accent bg-accent-soft' : 'border-line-strong hover:border-accent/60'}`}
              >
                <FileUp size={36} className="text-accent-text" aria-hidden="true" />
                <span className="font-display text-xl font-semibold">Drag a file here, or click to choose</span>
                <span className="text-xs text-faint">Up to 200 MB and 2,000 pages</span>
              </button>
              <input ref={fileRef} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              {error && (
                <p className="text-sm text-danger" role="alert">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-3">
                <Button variant="quiet" onClick={() => setStep(3)}>
                  {library ? 'Skip: try it with the library first' : 'Skip for now'}
                </Button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex max-w-xl flex-col gap-5">
              <div>
                <p className="eyebrow">Step 3 of 5</p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">{progress?.status === 'ready' ? 'Read and ready' : uploading ? 'Uploading…' : 'Reading your document'}</h1>
                <p className="mt-2 text-sm text-muted">{file ? `${file.name} · ${formatBytes(file.size)}` : ''}</p>
              </div>
              <ThreadProgress value={progress?.status === 'ready' ? 100 : pct} label="Reading progress" busy={progress?.status !== 'ready'} />
              <p className="text-sm text-text">
                {uploading
                  ? `Uploading ${Math.round(pct ?? 0)}%`
                  : progress?.status === 'failed'
                    ? progress.message
                    : progress?.status === 'ready'
                      ? `Done: ${progress.chunks ?? doc?.chunks ?? 0} passage${(progress.chunks ?? doc?.chunks ?? 0) === 1 ? '' : 's'}, ready to answer.`
                      : (progress?.message ?? 'Waiting its turn to be read…')}
              </p>
              {progress?.status === 'failed' && (
                <Button variant="secondary" onClick={() => setStep(1)}>
                  Try another file
                </Button>
              )}
              {progress?.status !== 'ready' && progress?.status !== 'failed' && (
                <p className="text-xs text-faint">Large books take a few minutes. You can go ahead and ask: answers use whatever has been read so far.</p>
              )}
              <div>
                <Button onClick={() => setStep(3)} variant={progress?.status === 'ready' ? 'primary' : 'secondary'} icon={<ArrowRight size={16} />}>
                  {progress?.status === 'ready' ? 'Ask it something' : 'Ask while it reads'}
                </Button>
              </div>
            </div>
          )}

          {step === 3 && bot && <AskStep bot={bot} onNext={() => setStep(4)} />}
          {step === 4 && bot && <InstallStep bot={bot} onDone={() => router.push('/app')} />}
        </section>
      </main>
    </div>
  );
}

function AskStep({ bot, onNext }: { bot: Bot; onNext: () => void }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const s = document.createElement('script');
    s.src = '/widget.js';
    s.defer = true;
    s.dataset.bot = bot.publishableKey;
    s.dataset.mode = 'inline';
    s.dataset.target = '#welcome-preview';
    el.appendChild(s);
    return () => {
      s.remove();
      el.querySelectorAll('[data-sutra-root], sutra-widget').forEach((n) => n.remove());
    };
  }, [bot.publishableKey]);
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_400px]">
      <div className="flex flex-col gap-4">
        <p className="eyebrow">Step 4 of 5</p>
        <h1 className="text-3xl font-semibold tracking-tight">Ask it, typed or spoken</h1>
        <p className="text-sm text-muted">This is the real assistant, exactly as visitors will see it. Tap the microphone to speak; the words appear as you talk. Every answer shows the document and page it came from.</p>
        <ul className="mt-2 flex flex-col gap-2 text-sm text-muted">
          <li className="flex gap-2">
            <Sparkles size={16} className="mt-0.5 shrink-0 text-accent-text" aria-hidden="true" /> Ask about something in your document, in your own words.
          </li>
          <li className="flex gap-2">
            <Sparkles size={16} className="mt-0.5 shrink-0 text-accent-text" aria-hidden="true" /> Ask something it cannot know: it should say so, not guess.
          </li>
        </ul>
        <div className="mt-auto pt-4">
          <Button onClick={onNext} icon={<ArrowRight size={16} />}>
            Put it on my website
          </Button>
        </div>
      </div>
      <div ref={holder} className="overflow-hidden rounded-2xl border border-line-strong bg-surface">
        <div id="welcome-preview" className="h-[560px] w-full" />
      </div>
    </div>
  );
}

function InstallStep({ bot, onDone }: { bot: Bot; onDone: () => void }) {
  const install = useQuery({ queryKey: ['install', bot.id], queryFn: () => api<{ snippet: string; shareUrl: string }>(`/api/bots/${bot.id}/install`) });
  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="eyebrow">Step 5 of 5</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Copy the snippet</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Paste it before the closing body tag of your website. The key in it is public and only works on websites you allow; add yours under Install. No AI key, now or later.</p>
      </div>
      {install.data ? <CopySnippet code={install.data.snippet} /> : <div className="h-28 animate-pulse rounded-2xl bg-surface-2" />}
      {install.data && (
        <p className="text-sm text-muted">
          No website yet? Share the chat page:{' '}
          <a href={install.data.shareUrl} target="_blank" rel="noreferrer" className="font-semibold text-accent-text hover:underline">
            {install.data.shareUrl}
          </a>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={onDone} icon={<Check size={16} />}>
          Go to the dashboard
        </Button>
        <Link href="/app/install" className="inline-flex h-10 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-text hover:border-accent/60">
          Step-by-step for WordPress, Shopify, Wix
        </Link>
      </div>
    </div>
  );
}
