'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, CirclePause, Globe, Search, UploadCloud, WifiOff, X } from 'lucide-react';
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
import type { Category, Doc, ProgressEvent, SaveSpacePreview } from '@/lib/types';
import { ACCEPT, discardUpload, listOpenUploads, MAX_BYTES, uploadFile, type OpenUpload, type UploadPhase } from '@/lib/upload';

interface UploadItem {
  key: string;
  name: string;
  size: number;
  sent: number;
  state: 'uploading' | 'reading' | 'done' | 'error';
  /** Large files: paused while offline, retrying a part, or being checked by the server. */
  phase?: UploadPhase;
  resumed?: boolean;
  message?: string;
  fileId?: string;
}

const PHASE_TEXT: Record<Exclude<UploadPhase, 'uploading'>, string> = {
  paused: 'Paused, waiting for the connection',
  retrying: 'The connection dropped. Trying again…',
  finishing: 'All uploaded. Checking the file…',
};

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
          setUploads((u) => u.map((x) => (x.fileId === p.fileId ? { ...x, state: p.status === 'ready' ? 'done' : 'error', message: p.status === 'ready' ? `Ready: ${p.chunks ?? 0} passage${p.chunks === 1 ? '' : 's'}` : p.message } : x)));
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
      const update = (patchItem: Partial<UploadItem>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...patchItem } : x)));
      try {
        const res = await uploadFile(bot.id, file, {
          categoryId: category,
          onProgress: (sent) => update({ sent }),
          onPhase: (phase, detail) => update(detail === 'resumed' ? { phase, resumed: true } : { phase }),
        });
        const d = res.document;
        const ready = d?.status === 'ready';
        update({
          sent: file.size,
          fileId: d?.fileId,
          phase: undefined,
          state: ready ? 'done' : 'reading',
          message: res.restoredOriginal
            ? 'Original file restored: the text was kept, nothing read twice'
            : res.duplicate
              ? 'Already in this assistant'
              : res.reusedFile
                ? 'Same file already stored: reused, nothing read twice'
                : ready
                  ? 'Ready'
                  : 'Uploaded, reading now',
        });
        void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
        void qc.invalidateQueries({ queryKey: keys.storage });
      } catch (e) {
        update({ state: 'error', phase: undefined, message: (e as Error).message });
      } finally {
        void qc.invalidateQueries({ queryKey: ['uploads', bot.id] });
      }
    }
  };

  // Uploads that stopped in an earlier visit (or another browser): the same file, chosen again, continues them.
  const openUploads = useQuery({ queryKey: ['uploads', bot.id], queryFn: () => listOpenUploads(bot.id) });
  const resumeInput = useRef<HTMLInputElement>(null);
  const [resumeFor, setResumeFor] = useState<OpenUpload | null>(null);
  const stalled = (openUploads.data ?? []).filter((o) => !uploads.some((u) => u.state === 'uploading' && u.name === o.filename && u.size === o.size));
  const discard = async (o: OpenUpload) => {
    try {
      await discardUpload(o.uploadId);
      toast.success('Upload discarded', o.filename);
    } catch (e) {
      toast.error('Could not discard the upload', (e as Error).message);
    }
    void qc.invalidateQueries({ queryKey: ['uploads', bot.id] });
  };

  // "Save space": keep the text, delete the original. The numbers in the dialog come from the API.
  const [saving, setSaving] = useState<Doc | null>(null);
  const savePreview = useQuery({
    queryKey: ['save-space', saving?.id],
    queryFn: () => api<SaveSpacePreview>(`/api/documents/${saving!.id}/save-space`),
    enabled: !!saving,
    staleTime: 0,
  });
  const [savingBusy, setSavingBusy] = useState(false);
  const saveSpace = async () => {
    if (!saving) return;
    setSavingBusy(true);
    try {
      const r = await post<{ freedBytes: number; documentIds: string[] }>(`/api/documents/${saving.id}/save-space`);
      toast.success(`Freed ${formatBytes(r.freedBytes)}`, r.documentIds.length > 1 ? `“${saving.title}” and ${r.documentIds.length - 1} other document${r.documentIds.length > 2 ? 's' : ''} now keep only their text.` : `“${saving.title}” now keeps only its text.`);
      setSaving(null);
      void qc.invalidateQueries({ queryKey: ['docs'] });
      void qc.invalidateQueries({ queryKey: keys.storage });
      void qc.invalidateQueries({ queryKey: ['overview', bot.id] });
    } catch (e) {
      toast.error('Could not save space', (e as Error).message);
    } finally {
      setSavingBusy(false);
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
          onSaveSpace={() => setSaving(d)}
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

      {(uploads.length > 0 || stalled.length > 0) && (
        <section aria-label="Uploads" className="panel mb-6 divide-y divide-line">
          <div className="flex items-center justify-between px-4 py-2.5">
            <p className="text-xs font-semibold text-muted">Uploads</p>
            {uploads.some((x) => x.state === 'done' || x.state === 'error') && (
              <button type="button" className="text-2xs font-semibold text-faint hover:text-text" onClick={() => setUploads((u) => u.filter((x) => x.state === 'uploading' || x.state === 'reading'))}>
                Clear finished
              </button>
            )}
          </div>
          {uploads.map((u) => {
            const lp = u.fileId ? live[u.fileId] : undefined;
            const pct = u.state === 'uploading' ? (u.size ? (u.sent / u.size) * 100 : null) : lp?.page && lp.totalPages ? (lp.page / lp.totalPages) * 100 : null;
            const waiting = u.state === 'uploading' && (u.phase === 'paused' || u.phase === 'retrying');
            return (
              <div key={u.key} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-sm font-medium text-text">{u.name}</p>
                    <p className="shrink-0 text-2xs tabular-nums text-faint">{formatBytes(u.size)}</p>
                  </div>
                  {(u.state === 'uploading' || u.state === 'reading') && (
                    <div className={`mt-2 transition-opacity ${waiting ? 'opacity-50' : ''}`}>
                      <ThreadProgress value={u.phase === 'finishing' ? null : pct} label={`${u.state === 'uploading' ? 'Uploading' : 'Reading'} ${u.name}`} />
                    </div>
                  )}
                  <p className={`mt-1 flex items-center gap-1.5 text-2xs ${u.state === 'error' ? 'text-danger' : waiting ? 'text-warning' : 'text-muted'}`} aria-live="polite">
                    {u.state === 'uploading' && u.phase === 'paused' && <WifiOff size={12} aria-hidden="true" className="shrink-0" />}
                    <span>
                      {u.state === 'uploading'
                        ? u.phase && u.phase !== 'uploading'
                          ? `${PHASE_TEXT[u.phase]}${u.phase === 'paused' ? ` · ${Math.round(pct ?? 0)}% kept` : u.phase === 'retrying' ? ` · ${Math.round(pct ?? 0)}% sent` : ''}`
                          : `${u.resumed ? 'Resumed where it stopped. ' : ''}Uploading… ${Math.round(pct ?? 0)}%`
                        : u.state === 'reading'
                          ? (lp?.message ?? u.message)
                          : u.message}
                    </span>
                  </p>
                </div>
                {u.state === 'done' && <CheckCircle2 size={18} className="shrink-0 text-success" aria-label="Done" />}
                {u.state === 'error' && <CircleAlert size={18} className="shrink-0 text-danger" aria-label="Failed" />}
              </div>
            );
          })}
          {stalled.map((o) => {
            const pct = o.size ? ((o.uploadedBytes ?? 0) / o.size) * 100 : 0;
            return (
              <div key={o.uploadId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-sm font-medium text-text">{o.filename}</p>
                    <p className="shrink-0 text-2xs tabular-nums text-faint">{formatBytes(o.size)}</p>
                  </div>
                  <div className="mt-2 opacity-50">
                    <ThreadProgress value={pct} label={`${o.filename}, ${Math.round(pct)}% uploaded`} />
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-2xs text-muted">
                    <CirclePause size={12} aria-hidden="true" className="shrink-0" />
                    <span>
                      Stopped at {Math.round(pct)}% ({formatBytes(o.uploadedBytes ?? 0)} kept). Choose the same file to continue from there.
                    </span>
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setResumeFor(o);
                      resumeInput.current?.click();
                    }}
                  >
                    Choose file
                  </Button>
                  <Button size="sm" variant="quiet" onClick={() => void discard(o)} aria-label={`Discard the upload of ${o.filename}`}>
                    Discard
                  </Button>
                </div>
              </div>
            );
          })}
          <input
            ref={resumeInput}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f || !resumeFor) return;
              if (f.name !== resumeFor.filename || f.size !== resumeFor.size) {
                toast.error('That is a different file', `To continue, choose “${resumeFor.filename}” (${formatBytes(resumeFor.size)}).`);
                return;
              }
              setResumeFor(null);
              void startUploads([f]);
            }}
          />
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
      <SaveSpaceModal doc={saving} preview={savePreview.data ?? null} error={savePreview.error as Error | null} busy={savingBusy} onClose={() => !savingBusy && setSaving(null)} onConfirm={() => void saveSpace()} />
    </div>
  );
}

/** The confirmation for "Save space": what is freed, what stays, and who else shares the file. */
function SaveSpaceModal({ doc, preview, error, busy, onClose, onConfirm }: { doc: Doc | null; preview: SaveSpacePreview | null; error: Error | null; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  const p = preview && doc && preview.documentId === doc.id ? preview : null;
  const after = p ? Math.max(0, p.usage.total - p.freedBytes) : 0;
  const isPdf = doc?.kind === 'pdf';
  return (
    <Modal
      open={!!doc}
      onClose={onClose}
      title="Save space"
      description={doc ? <>Keep the text of “{doc.title}” and delete its original file.</> : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!p || !!p.blocked} onClick={onConfirm}>
            {p && !p.blocked ? `Delete the original, free ${formatBytes(p.freedBytes)}` : 'Delete the original'}
          </Button>
        </>
      }
    >
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error.message}
        </p>
      ) : !p ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Working out the space this frees">
          <Skeleton className="h-16" />
          <Skeleton className="h-24" />
        </div>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          {p.blocked ? (
            <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-text" role="status">
              <CircleAlert size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" /> {p.blocked.message}
            </p>
          ) : (
            <>
              <div className="stitched rounded-xl border border-accent/40 bg-accent-soft px-4 py-3">
                <p className="text-2xs font-bold uppercase tracking-[0.14em] text-accent-text">Frees</p>
                <p className="font-display text-3xl font-semibold tabular-nums text-text">{formatBytes(p.freedBytes)}</p>
                <p className="mt-1 text-xs text-muted">
                  Storage used goes from {formatBytes(p.usage.total)} to {formatBytes(after)}
                  {p.usage.quota > 0 ? ` of ${formatBytes(p.usage.quota)}` : ''}.
                </p>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-text">What stays</p>
                <ul className="list-disc space-y-1 pl-5 text-muted marker:text-faint">
                  <li>
                    The text ({formatBytes(p.textBytes)}, {p.chunks.toLocaleString('en-IN')} passage{p.chunks === 1 ? '' : 's'}), so answers do not change.
                  </li>
                  <li>{isPdf ? 'Sources open as text with the passage highlighted, instead of the PDF page.' : 'Sources open as text with the passage highlighted.'}</li>
                </ul>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-text">What you give up</p>
                <p className="text-muted">The original file. A text-only document cannot be read again: to change it, upload the file again.</p>
              </div>
              {p.shared.length > 0 && (
                <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5">
                  <p className="text-xs font-semibold text-text">
                    This file is stored once and also used by {p.shared.length === 1 ? 'another document' : `${p.shared.length} other documents`}. {p.shared.length === 1 ? 'It becomes' : 'They become'} text only too:
                  </p>
                  <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                    {p.shared.map((s) => (
                      <li key={s.id} className="truncate">
                        “{s.title}” in {s.botName}
                        {s.inTrash ? ' (in the trash)' : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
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
