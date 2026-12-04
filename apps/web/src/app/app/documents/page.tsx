'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Globe, Search, UploadCloud, X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DocCard } from '@/components/dashboard/doc-card';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { SwatchChip } from '@/components/ui/card';
import { EmptyState, Skeleton } from '@/components/ui/empty';
import { Field, Input, Select } from '@/components/ui/field';
import { Modal } from '@/components/ui/overlay';
import { ThreadProgress } from '@/components/ui/stitch';
import { useToast } from '@/components/ui/toast';
import { api, del, formatBytes, patch, post } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category, Doc, ProgressEvent } from '@/lib/types';
import { ACCEPT, MAX_BYTES, uploadFile } from '@/lib/upload';

interface UploadItem {
  key: string;
  name: string;
  size: number;
  sent: number;
  state: 'uploading' | 'reading' | 'done' | 'error';
  message?: string;
  fileId?: string;
}

type Filter = 'all' | 'none' | string;

export default function DocumentsPage() {
  const { bot, onEvent } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const params = useSearchParams();
  const focusDoc = params.get('doc');
  const docs = useQuery({ queryKey: keys.docs(bot.id), queryFn: () => api<Doc[]>(`/api/bots/${bot.id}/documents`) });
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`) });
  const [live, setLive] = useState<Record<string, ProgressEvent>>({});
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [text, setText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [dropCat, setDropCat] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  // Live reading progress for every file of this assistant.
  useEffect(
    () =>
      onEvent((type, data) => {
        if (type !== 'progress') return;
        const p = data as ProgressEvent;
        setLive((m) => ({ ...m, [p.fileId]: p }));
        if (p.status === 'ready' || p.status === 'failed') {
          setUploads((u) => u.map((x) => (x.fileId === p.fileId ? { ...x, state: p.status === 'ready' ? 'done' : 'error', message: p.status === 'ready' ? `Ready: ${p.chunks ?? 0} passages` : p.message } : x)));
        }
      }),
    [onEvent],
  );

  const setDocs = (fn: (d: Doc[]) => Doc[]) => qc.setQueryData<Doc[]>(keys.docs(bot.id), (d) => (d ? fn(d) : d));

  const startUploads = async (files: File[]) => {
    const category = filter !== 'all' && filter !== 'none' ? filter : null;
    for (const file of files) {
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
      if (file.size > MAX_BYTES) {
        setUploads((u) => [{ key, name: file.name, size: file.size, sent: 0, state: 'error', message: 'Larger than 200 MB, the limit per file.' }, ...u]);
        continue;
      }
      setUploads((u) => [{ key, name: file.name, size: file.size, sent: 0, state: 'uploading' }, ...u]);
      try {
        const res = await uploadFile(bot.id, file, { categoryId: category, onProgress: (sent) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, sent } : x))) });
        const d = res.document;
        const ready = d?.status === 'ready';
        setUploads((u) =>
          u.map((x) =>
            x.key === key
              ? { ...x, sent: file.size, fileId: d?.fileId, state: ready ? 'done' : 'reading', message: res.duplicate ? 'Already in this assistant' : res.reusedFile ? 'Same file already stored: reused, nothing read twice' : ready ? 'Ready' : 'Uploaded, reading now' }
              : x,
          ),
        );
        void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
        void qc.invalidateQueries({ queryKey: keys.storage });
      } catch (e) {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, state: 'error', message: (e as Error).message } : x)));
      }
    }
  };

  const move = async (doc: Doc, categoryId: string | null) => {
    const before = doc.categoryId;
    setDocs((d) => d.map((x) => (x.id === doc.id ? { ...x, categoryId } : x)));
    try {
      await patch(`/api/documents/${doc.id}`, { categoryId });
      const name = cats.data?.find((c) => c.id === categoryId)?.name;
      toast.success(categoryId ? `Moved to ${name}` : 'Category removed', doc.title);
      void qc.invalidateQueries({ queryKey: keys.cats(bot.id) });
    } catch (e) {
      setDocs((d) => d.map((x) => (x.id === doc.id ? { ...x, categoryId: before } : x)));
      toast.error('Could not move the document', (e as Error).message);
    }
  };

  const rename = async (doc: Doc, title: string) => {
    const before = doc.title;
    setDocs((d) => d.map((x) => (x.id === doc.id ? { ...x, title } : x)));
    try {
      await patch(`/api/documents/${doc.id}`, { title });
    } catch (e) {
      setDocs((d) => d.map((x) => (x.id === doc.id ? { ...x, title: before } : x)));
      toast.error('Could not rename', (e as Error).message);
    }
  };

  const remove = async (doc: Doc) => {
    const snapshot = qc.getQueryData<Doc[]>(keys.docs(bot.id));
    setDocs((d) => d.filter((x) => x.id !== doc.id));
    try {
      await del(`/api/documents/${doc.id}`);
      toast.undo(`Deleted “${doc.title}”`, async () => {
        try {
          await post(`/api/documents/${doc.id}/restore`);
          void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
          toast.success('Document restored');
        } catch (e) {
          toast.error('Could not restore', (e as Error).message);
        }
      }, 12);
      void qc.invalidateQueries({ queryKey: keys.cats(bot.id) });
      void qc.invalidateQueries({ queryKey: keys.storage });
    } catch (e) {
      if (snapshot) qc.setQueryData(keys.docs(bot.id), snapshot);
      toast.error('Could not delete', (e as Error).message);
    }
  };

  const catById = useMemo(() => new Map((cats.data ?? []).map((c) => [c.id, c])), [cats.data]);
  const shown = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (docs.data ?? []).filter((d) => (filter === 'all' ? true : filter === 'none' ? !d.categoryId : d.categoryId === filter) && (!t || d.title.toLowerCase().includes(t) || (d.originalName ?? '').toLowerCase().includes(t)));
  }, [docs.data, filter, text]);
  const own = shown.filter((d) => !d.isLibrary);
  const library = shown.filter((d) => d.isLibrary);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs.data ?? []) m.set(d.categoryId ?? 'none', (m.get(d.categoryId ?? 'none') ?? 0) + 1);
    return m;
  }, [docs.data]);

  const onDragDoc = (doc: Doc) => (e: React.DragEvent) => {
    e.dataTransfer.setData('application/x-sutra-doc', doc.id);
    e.dataTransfer.effectAllowed = 'move';
  };
  const dropOnCategory = (catId: string | null) => (e: React.DragEvent) => {
    const id = e.dataTransfer.getData('application/x-sutra-doc');
    setDropCat(null);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = docs.data?.find((d) => d.id === id);
    if (doc && doc.categoryId !== catId) void move(doc, catId);
  };
  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

  const grid = (list: Doc[]) => (
    <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {list.map((d) => (
        <DocCard
          key={d.id}
          doc={d}
          category={d.categoryId ? (catById.get(d.categoryId) ?? null) : null}
          categories={cats.data ?? []}
          live={live[d.fileId] ?? null}
          highlighted={focusDoc === d.id}
          onMove={(c) => move(d, c)}
          onRename={(t) => rename(d, t)}
          onDelete={() => remove(d)}
          onDragStart={onDragDoc(d)}
        />
      ))}
    </div>
  );

  return (
    <div
      className="relative animate-rise"
      onDragEnter={(e) => {
        if (!isFileDrag(e)) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!isFileDrag(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => {
        if (isFileDrag(e)) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        void startUploads(Array.from(e.dataTransfer.files));
      }}
    >
      <PageHeader
        title="Documents"
        description="Everything your assistant answers from. Drop files anywhere on this page; they are read in the background, page by page, and you can keep working."
        action={
          <>
            <Button variant="secondary" icon={<Globe size={16} />} onClick={() => setUrlOpen(true)}>
              Add a website
            </Button>
            <Button icon={<UploadCloud size={16} />} onClick={() => fileInput.current?.click()}>
              Upload files
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                void startUploads(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </>
        }
      />

      {uploads.length > 0 && (
        <section aria-label="Uploads" className="panel mb-6 divide-y divide-line">
          <div className="flex items-center justify-between px-4 py-2.5">
            <p className="text-xs font-semibold text-muted">Uploads</p>
            <button type="button" className="text-2xs font-semibold text-faint hover:text-text" onClick={() => setUploads((u) => u.filter((x) => x.state === 'uploading' || x.state === 'reading'))}>
              Clear finished
            </button>
          </div>
          {uploads.map((u) => {
            const lp = u.fileId ? live[u.fileId] : undefined;
            const pct = u.state === 'uploading' ? (u.size ? (u.sent / u.size) * 100 : null) : lp?.page && lp.totalPages ? (lp.page / lp.totalPages) * 100 : null;
            return (
              <div key={u.key} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-sm font-medium text-text">{u.name}</p>
                    <p className="shrink-0 text-2xs tabular-nums text-faint">{formatBytes(u.size)}</p>
                  </div>
                  {(u.state === 'uploading' || u.state === 'reading') && (
                    <div className="mt-2">
                      <ThreadProgress value={pct} label={`${u.state === 'uploading' ? 'Uploading' : 'Reading'} ${u.name}`} />
                    </div>
                  )}
                  <p className={`mt-1 text-2xs ${u.state === 'error' ? 'text-danger' : 'text-muted'}`}>
                    {u.state === 'uploading' ? `Uploading… ${Math.round(pct ?? 0)}%` : u.state === 'reading' ? (lp?.message ?? u.message) : u.message}
                  </p>
                </div>
                {u.state === 'done' && <CheckCircle2 size={18} className="shrink-0 text-success" aria-label="Done" />}
                {u.state === 'error' && <CircleAlert size={18} className="shrink-0 text-danger" aria-label="Failed" />}
              </div>
            );
          })}
        </section>
      )}

      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative lg:w-72">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter by title" aria-label="Filter documents by title" className="pl-9" />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show category (drop a document on a category to move it)">
          <SwatchChip swatch="none" label="All" selected={filter === 'all'} onClick={() => setFilter('all')} count={docs.data?.length} className="[&>span:first-child]:hidden !pl-3" />
          {(cats.data ?? []).map((c) => (
            <div
              key={c.id}
              onDragOver={(e) => {
                if (!isFileDrag(e)) {
                  e.preventDefault();
                  setDropCat(c.id);
                }
              }}
              onDragLeave={() => setDropCat((x) => (x === c.id ? null : x))}
              onDrop={dropOnCategory(c.id)}
              className={`rounded-full transition-transform ${dropCat === c.id ? 'scale-105 ring-2 ring-accent' : ''}`}
            >
              <SwatchChip swatch={c.swatch} label={c.name} selected={filter === c.id} onClick={() => setFilter(c.id)} count={counts.get(c.id) ?? 0} />
            </div>
          ))}
          <div
            onDragOver={(e) => {
              if (!isFileDrag(e)) {
                e.preventDefault();
                setDropCat('none');
              }
            }}
            onDragLeave={() => setDropCat((x) => (x === 'none' ? null : x))}
            onDrop={dropOnCategory(null)}
            className={`rounded-full ${dropCat === 'none' ? 'ring-2 ring-accent' : ''}`}
          >
            <SwatchChip swatch="none" label="No category" selected={filter === 'none'} onClick={() => setFilter('none')} count={counts.get('none') ?? 0} className="[&>span:first-child]:hidden !pl-3" />
          </div>
        </div>
      </div>

      {docs.isLoading ? (
        <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-80" />
          ))}
        </div>
      ) : docs.error ? (
        <div className="panel p-6 text-center">
          <p className="text-sm text-muted">{(docs.error as Error).message}</p>
          <Button className="mt-3" variant="secondary" onClick={() => docs.refetch()}>
            Try again
          </Button>
        </div>
      ) : !docs.data?.length ? (
        <button type="button" onClick={() => fileInput.current?.click()} className="panel block w-full border-dashed p-2 text-left hover:border-accent/50">
          <EmptyState art="spool" title="Drop your first document here">
            A price list, a care guide, a rental policy, a costume book. PDF, Word, Excel, CSV, Markdown or text, up to 200 MB and 2,000 pages each.
          </EmptyState>
        </button>
      ) : (
        <>
          <section aria-labelledby="own-docs">
            <h2 id="own-docs" className="mb-3 text-xs font-bold uppercase tracking-[0.14em] text-faint">
              Your documents · {own.length}
            </h2>
            {own.length ? (
              grid(own)
            ) : (
              <p className="panel border-dashed p-6 text-center text-sm text-muted">{text || filter !== 'all' ? 'No documents match this filter.' : 'Nothing uploaded yet. Drop files on this page to add them.'}</p>
            )}
          </section>
          {library.length > 0 && (
            <section aria-labelledby="lib-docs" className="mt-10">
              <h2 id="lib-docs" className="mb-1 text-xs font-bold uppercase tracking-[0.14em] text-faint">
                Built-in costume library · {library.length}
              </h2>
              <p className="mb-3 text-xs text-muted">Public-domain books about dress and fabric, stored once for every workspace. Delete any you do not want your assistant to use.</p>
              {grid(library)}
            </section>
          )}
        </>
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-bg/70 backdrop-blur-sm animate-fade">
          <div className="stitched panel flex flex-col items-center gap-3 px-12 py-10 text-center">
            <UploadCloud size={36} className="text-accent-text" aria-hidden="true" />
            <p className="font-display text-2xl font-semibold">Drop to add</p>
            <p className="text-sm text-muted">{filter !== 'all' && filter !== 'none' ? `Into “${catById.get(filter)?.name}”` : 'They are read in the background'}</p>
          </div>
        </div>
      )}

      <UrlModal open={urlOpen} onClose={() => setUrlOpen(false)} categories={cats.data ?? []} />
    </div>
  );
}

function UrlModal({ open, onClose, categories }: { open: boolean; onClose: () => void; categories: Category[] }) {
  const { bot, onEvent } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [maxPages, setMaxPages] = useState('25');
  const [cat, setCat] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () =>
      onEvent((type, data) => {
        const p = data as ProgressEvent;
        if (type === 'progress' && p.fileId === 'crawl' && busy) setStatus(p.message);
      }),
    [onEvent, busy],
  );
  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title="Add a website"
      description="Sutra fetches pages on the same website, following links, and reads them like a document. It respects the page limit you set."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              setStatus('Starting…');
              try {
                const r = await post<{ documentId: string; pages: number }>(`/api/bots/${bot.id}/documents/url`, { url, maxPages: Number(maxPages), categoryId: cat || null });
                toast.success(`Fetched ${r.pages} page${r.pages === 1 ? '' : 's'}`, 'Reading them now.');
                void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
                setUrl('');
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
                setStatus(null);
              }
            }}
            disabled={!/^https?:\/\/\S+\.\S+/.test(url)}
          >
            Fetch and read
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Website address">{(p) => <Input {...p} type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://yourshop.in/help" disabled={busy} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="At most this many pages">
            {(p) => (
              <Select {...p} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} disabled={busy}>
                {['1', '10', '25', '50', '100'].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Category">
            {(p) => (
              <Select {...p} value={cat} onChange={(e) => setCat(e.target.value)} disabled={busy}>
                <option value="">No category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {busy && status && (
          <div aria-live="polite">
            <ThreadProgress value={null} label="Fetching pages" />
            <p className="mt-1.5 truncate text-2xs text-muted">{status}</p>
          </div>
        )}
        {error && (
          <p className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text" role="alert">
            <X size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" /> {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
