'use client';
import { ChevronLeft, ChevronRight, ExternalLink, FileText, Minus, Plus } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Logo, ThemeToggle } from '@/components/brand';
import { Stitching } from '@/components/ui/stitch';

interface SourceData {
  document: { id: string; title: string; kind: string; pageCount: number | null; hasOriginal: boolean; url: string | null };
  target: { chunkId: string; page: number | null; pageEnd: number | null; heading: string | null; excerpt: string; highlight: string | null };
  sections: { chunkId: string; heading: string | null; page: number | null; text: string; target: boolean }[];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function findPhrase(text: string, phrase: string | null): [number, number] | null {
  if (!phrase) return null;
  const words = phrase.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return null;
  const m = new RegExp(words.join('[\\s\\S]{0,3}?'), 'i').exec(text);
  return m ? [m.index, m.index + m[0].length] : null;
}

/** The cited passage inside its section: the excerpt marked, and the pinpointed words inside it emphasised. */
function Highlighted({ text, excerpt, highlight }: { text: string; excerpt: string; highlight: string | null }) {
  const paras = text.split(/\n{2,}/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean);
  return (
    <>
      {paras.map((p, i) => {
        const ex = findPhrase(p, excerpt) ?? findPhrase(p, excerpt.split(/(?<=[.!?])\s+/)[0] ?? null);
        if (!ex) return <p key={i} className="mb-2 last:mb-0">{p}</p>;
        const inner = p.slice(ex[0], ex[1]);
        const hl = findPhrase(inner, highlight);
        return (
          <p key={i} className="mb-2 last:mb-0">
            {p.slice(0, ex[0])}
            <mark className="rounded-sm bg-accent/30 px-0.5 text-text">
              {hl ? (
                <>
                  {inner.slice(0, hl[0])}
                  <strong className="font-bold underline decoration-accent decoration-2 underline-offset-4">{inner.slice(hl[0], hl[1])}</strong>
                  {inner.slice(hl[1])}
                </>
              ) : (
                inner
              )}
            </mark>
            {p.slice(ex[1])}
          </p>
        );
      })}
    </>
  );
}

function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n{2,}/)
        .map((p) => p.replace(/\n/g, ' ').trim())
        .filter(Boolean)
        .map((p, i) => (
          <p key={i} className="mb-2 last:mb-0">
            {p}
          </p>
        ))}
    </>
  );
}

function PdfPage({ token, page, excerpt, onPages }: { token: string; page: number; excerpt: string; onPages: (n: number) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1.25);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [width, setWidth] = useState(0);
  const docRef = useRef<Promise<unknown> | null>(null);

  useEffect(() => {
    const el = holder.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const root = holder.current;
    if (!root || !width) return;
    (async () => {
      setState('loading');
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        if (!docRef.current) docRef.current = pdfjs.getDocument({ url: `/v1/source/${token}/file`, rangeChunkSize: 65536, disableAutoFetch: true }).promise;
        const pdf = (await docRef.current) as Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
        if (cancelled) return;
        onPages(pdf.numPages);
        const p = await pdf.getPage(Math.min(Math.max(1, page), pdf.numPages));
        const base = p.getViewport({ scale: 1 });
        const fit = Math.min(scale, (width - 2) / base.width);
        const viewport = p.getViewport({ scale: fit });
        const ratio = window.devicePixelRatio || 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        await p.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined }).promise;
        if (cancelled) return;
        const textDiv = document.createElement('div');
        textDiv.className = 'textLayer';
        const content = await p.getTextContent();
        const layer = new pdfjs.TextLayer({ textContentSource: content, container: textDiv, viewport });
        await layer.render();
        // Highlight the lines of the cited passage.
        const target = norm(excerpt);
        const spans = Array.from(textDiv.querySelectorAll('span')) as HTMLSpanElement[];
        let marked = 0;
        for (const s of spans) {
          const t = norm(s.textContent ?? '');
          if (t.length < 4) continue;
          let hit = target.includes(t);
          if (!hit) {
            const w = t.split(' ');
            for (let k = w.length - 1; k >= 4 && !hit; k--) hit = target.includes(w.slice(0, k).join(' ')) || target.includes(w.slice(w.length - k).join(' '));
          }
          if (hit) {
            s.classList.add('sutra-hit');
            marked++;
          }
        }
        root.replaceChildren();
        const wrap = document.createElement('div');
        wrap.style.position = 'relative';
        wrap.style.width = `${viewport.width}px`;
        wrap.style.height = `${viewport.height}px`;
        wrap.style.setProperty('--scale-factor', String(fit));
        wrap.append(canvas, textDiv);
        root.append(wrap);
        setState('ready');
        const first = wrap.querySelector('.sutra-hit');
        if (marked && first && first.getBoundingClientRect().bottom > window.innerHeight - 40) first.scrollIntoView({ block: 'center' });
      } catch {
        if (!cancelled) setState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, page, excerpt, scale, width, onPages]);

  return (
    <div className="relative">
      <div className="sticky top-16 z-10 mb-3 flex justify-end gap-1">
        <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-elev text-muted hover:text-text" aria-label="Zoom out" onClick={() => setScale((s) => Math.max(0.6, s - 0.25))}>
          <Minus size={14} />
        </button>
        <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-elev text-muted hover:text-text" aria-label="Zoom in" onClick={() => setScale((s) => Math.min(3, s + 0.25))}>
          <Plus size={14} />
        </button>
      </div>
      {state === 'loading' && (
        <div className="flex h-96 items-center justify-center">
          <Stitching label="Opening the page" />
        </div>
      )}
      {state === 'error' && <p className="rounded-xl border border-line p-6 text-sm text-muted">The PDF page could not be shown here. The passage is on the right.</p>}
      <div ref={holder} className="flex justify-center overflow-x-auto rounded-lg shadow-[0_10px_40px_rgb(0_0_0/0.35)]" aria-label={`Page ${page} of the document`} />
    </div>
  );
}

export default function SourcePage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<SourceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<number | null>(null);
  const [pages, setPages] = useState<number | null>(null);

  useEffect(() => {
    fetch(`/v1/source/${token}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j?.error?.message ?? 'This link does not work any more.');
        return j as SourceData;
      })
      .then((d) => {
        setData(d);
        setPage(d.target.page ?? 1);
        document.title = `${d.document.title} · Source`;
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  const isPdf = !!data?.document.hasOriginal;
  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-line bg-bg/90 px-4 backdrop-blur sm:px-6">
        <Logo size={24} />
        <span className="hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-text">{data?.document.title ?? 'Source'}</p>
          {data && (
            <p className="truncate text-2xs text-faint">
              {data.target.heading ? `${data.target.heading} · ` : ''}
              {data.target.page ? `page ${data.target.page}${data.target.pageEnd && data.target.pageEnd !== data.target.page ? `–${data.target.pageEnd}` : ''}` : data.document.kind.toUpperCase()}
            </p>
          )}
        </div>
        {data?.document.url && (
          <a href={data.document.url} target="_blank" rel="noreferrer noopener" className="hidden items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted hover:bg-surface-2 hover:text-text sm:inline-flex">
            <ExternalLink size={15} aria-hidden="true" /> Original page
          </a>
        )}
        <ThemeToggle />
      </header>

      {error ? (
        <div className="mx-auto max-w-md px-6 py-24 text-center">
          <FileText size={36} className="mx-auto text-faint" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-semibold">This source link has expired</h1>
          <p className="mt-2 text-sm text-muted">{error}</p>
        </div>
      ) : !data ? (
        <div className="flex h-[60vh] items-center justify-center">
          <Stitching size="lg" label="Finding the passage" />
        </div>
      ) : (
        <main className={`mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 ${isPdf ? 'lg:grid-cols-[1fr_360px]' : ''}`}>
          {isPdf && page && (
            <section aria-label="Original page">
              <div className="mb-3 flex items-center gap-2 text-sm text-muted">
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line hover:text-text disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, (p ?? 1) - 1))} aria-label="Previous page">
                  <ChevronLeft size={16} />
                </button>
                <span className="tabular-nums">
                  Page {page}
                  {pages ? ` of ${pages}` : ''}
                </span>
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line hover:text-text disabled:opacity-40" disabled={!!pages && page >= pages} onClick={() => setPage((p) => (p ?? 1) + 1)} aria-label="Next page">
                  <ChevronRight size={16} />
                </button>
                {page !== data.target.page && data.target.page && (
                  <button type="button" className="ml-2 text-xs font-semibold text-accent-text hover:underline" onClick={() => setPage(data.target.page)}>
                    Back to the cited page
                  </button>
                )}
              </div>
              <PdfPage token={token} page={page} excerpt={page === data.target.page ? data.target.excerpt : ''} onPages={setPages} />
            </section>
          )}
          <section aria-label="The passage in context" className={isPdf ? '' : 'mx-auto w-full max-w-3xl'}>
            <p className="eyebrow mb-3">The passage, in context</p>
            {data.document.kind === 'pdf' && !isPdf && (
              <p className="mb-3 flex items-start gap-2 text-xs text-muted">
                <FileText size={14} className="mt-px shrink-0 text-faint" aria-hidden="true" />
                Only the text of this PDF is kept, so the passage is shown here as text.
              </p>
            )}
            <div className="flex flex-col gap-3">
              {data.sections.map((s) => (
                <article key={s.chunkId} className={`rounded-xl border p-4 text-sm leading-6 ${s.target ? 'stitched border-accent/50 bg-surface text-text' : 'border-line text-muted'}`}>
                  {s.heading && <p className="mb-1 text-2xs font-bold uppercase tracking-[0.12em] text-faint">{s.heading}{s.page ? ` · page ${s.page}` : ''}</p>}
                  <div>{s.target ? <Highlighted text={s.text} excerpt={data.target.excerpt} highlight={data.target.highlight} /> : <Paragraphs text={s.text} />}</div>
                </article>
              ))}
            </div>
          </section>
        </main>
      )}
    </div>
  );
}
