'use client';
import { swatchBackground } from '@sutra/shared';
import { AlertTriangle, BookMarked, Check, Download, FileText, Globe, Link2, Pencil, RefreshCw, ScanText, Shrink, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/card';
import { Select } from '@/components/ui/field';
import { ThreadProgress } from '@/components/ui/stitch';
import { formatBytes, timeAgo } from '@/lib/api';
import type { Category, Doc, ProgressEvent } from '@/lib/types';

const KIND_LABEL: Record<string, string> = { pdf: 'PDF', docx: 'Word', txt: 'Text', md: 'Markdown', html: 'Web page', csv: 'CSV', xlsx: 'Excel', url: 'Website' };

/** The paper placeholder shown until (or instead of) a first-page thumbnail. */
function Paper({ doc }: { doc: Doc }) {
  const lines = [92, 78, 85, 60, 88, 70, 82, 40];
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-surface-2">
      <div className="relative h-[78%] w-[58%] rounded-sm bg-[#fbf7ee] p-3 shadow-[0_6px_18px_rgb(0_0_0/0.35)]">
        <p className="mb-2 truncate font-display text-[11px] font-semibold text-[#2b2230]">{doc.title}</p>
        {lines.map((w, i) => (
          <span key={i} className="mb-1.5 block h-[3px] rounded-full bg-[#d9cfbf]" style={{ width: `${w}%` }} />
        ))}
        <span className="absolute bottom-2 right-2 rounded bg-[#2b2230] px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-[#fbf7ee]">{KIND_LABEL[doc.kind] ?? doc.kind.toUpperCase()}</span>
      </div>
    </div>
  );
}

export function DocCard({
  doc,
  category,
  categories,
  live,
  highlighted,
  onMove,
  onRename,
  onDelete,
  onSaveSpace,
  onDragStart,
}: {
  doc: Doc;
  category: Category | null;
  categories: Category[];
  live: ProgressEvent | null;
  highlighted: boolean;
  onMove: (categoryId: string | null) => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  /** "Save space": keep the text, delete the original (own documents that have been read). */
  onSaveSpace?: () => void;
  onDragStart: (e: React.DragEvent) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => setTitle(doc.title), [doc.title]);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlighted]);

  const status = live?.status ?? doc.status;
  const busy = status === 'queued' || status === 'processing';
  const page = live?.page ?? (doc.progress.page as number | undefined) ?? null;
  const total = live?.totalPages ?? (doc.progress.totalPages as number | undefined) ?? doc.pageCount;
  const pct = page && total ? Math.min(100, (page / total) * 100) : null;
  const saved = doc.sizeBytes > 0 && doc.storedBytes > 0 && doc.storedBytes < doc.sizeBytes * 0.9 ? Math.round((1 - doc.storedBytes / doc.sizeBytes) * 100) : 0;
  const changed = live?.changed ?? doc.changed;
  // The original was deleted to save space: the text, passages and thumbnail stay.
  const textOnly = !doc.hasOriginal && !doc.isLibrary;
  const canSaveSpace = !!onSaveSpace && !doc.isLibrary && doc.hasOriginal && status === 'ready';

  return (
    <article
      ref={ref}
      draggable={!editing}
      onDragStart={onDragStart}
      className={`panel group relative flex flex-col overflow-hidden transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-line-strong ${highlighted ? 'stitched border-accent/60' : ''}`}
      aria-label={doc.title}
    >
      <div className="h-1.5 w-full" style={{ background: category ? swatchBackground(category.swatch) : 'var(--line)' }} title={category ? category.name : 'No category'} />
      <div className="relative aspect-[16/9] overflow-hidden border-b border-line sm:aspect-[4/3]">
        {doc.hasThumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/documents/${doc.id}/thumb`} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover object-top" />
        ) : (
          <Paper doc={doc} />
        )}
        <div className="absolute left-2 top-2 flex flex-wrap gap-1">
          {doc.isLibrary && (
            <Badge tone="accent" className="backdrop-blur">
              <BookMarked size={11} aria-hidden="true" /> Library
            </Badge>
          )}
          {doc.kind === 'url' && (
            <Badge tone="info">
              <Globe size={11} aria-hidden="true" /> Website
            </Badge>
          )}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setEditing(false);
              if (title.trim() && title.trim() !== doc.title) onRename(title.trim());
            }}
            className="flex gap-1"
          >
            <label htmlFor={`t-${doc.id}`} className="sr-only">
              Title
            </label>
            <input
              id={`t-${doc.id}`}
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => {
                setEditing(false);
                if (title.trim() && title.trim() !== doc.title) onRename(title.trim());
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setTitle(doc.title);
                  setEditing(false);
                }
              }}
              className="h-8 min-w-0 flex-1 rounded-md border border-accent bg-elev px-2 text-sm text-text focus:outline-none"
            />
            <button type="submit" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-accent-text hover:bg-surface-2" aria-label="Save title">
              <Check size={15} />
            </button>
          </form>
        ) : (
          <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-text" title={doc.title}>
            {doc.title}
          </h3>
        )}
        <p className="text-2xs text-faint">
          {KIND_LABEL[doc.kind] ?? doc.kind}
          {doc.pageCount ? ` · ${doc.pageCount.toLocaleString('en-IN')} page${doc.pageCount === 1 ? '' : 's'}` : ''} · {textOnly ? `${formatBytes(doc.textBytes)} of text` : formatBytes(doc.sizeBytes)}
          {doc.chunks ? ` · ${doc.chunks.toLocaleString('en-IN')} passage${doc.chunks === 1 ? '' : 's'}` : ''}
        </p>

        {busy && (
          <div className="mt-1" aria-live="polite">
            <ThreadProgress value={status === 'queued' ? null : pct} label={`Reading ${doc.title}`} />
            <p className="mt-1.5 text-2xs text-muted">{status === 'queued' ? 'Waiting its turn to be read' : (live?.message ?? (page && total ? `Reading page ${page} of ${total}` : 'Reading…'))}</p>
          </div>
        )}
        {status === 'failed' && (
          <p className="mt-1 flex items-start gap-1.5 text-2xs text-danger" role="status">
            <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" /> {doc.error ?? live?.message ?? 'This file could not be read.'}
          </p>
        )}
        {status === 'ready' && (
          <div className="flex flex-wrap gap-1">
            {textOnly && (
              <Badge tone="accent">
                <FileText size={11} aria-hidden="true" /> Text only
              </Badge>
            )}
            {saved > 0 && <Badge tone="success">Stored {saved}% smaller</Badge>}
            {doc.sharedWith > 0 && (
              <Badge>
                <Link2 size={11} aria-hidden="true" /> Stored once, used by {doc.sharedWith + 1}
              </Badge>
            )}
            {changed && (
              <Badge tone="info" className="normal-case">
                <RefreshCw size={11} aria-hidden="true" /> Re-read {changed.changed} changed, {changed.unchanged} reused
              </Badge>
            )}
            {doc.ocrPages > 0 && (
              <Badge tone="warning">
                <ScanText size={11} aria-hidden="true" /> {doc.ocrPages} page{doc.ocrPages === 1 ? '' : 's'} read by OCR
              </Badge>
            )}
            {canSaveSpace && (
              <button
                type="button"
                onClick={onSaveSpace}
                className="inline-flex items-center gap-1 rounded-full border border-line-strong px-2 py-0.5 text-2xs font-bold tracking-wide text-muted transition-colors hover:border-accent/60 hover:text-accent-text"
                aria-label={`Save space: keep only the text of ${doc.title}`}
                title="Keep the text, delete the original file"
              >
                <Shrink size={11} aria-hidden="true" /> Save space
              </button>
            )}
          </div>
        )}
        {status === 'ready' && textOnly && <p className="text-2xs leading-snug text-muted">Original deleted to save space. It cannot be read again; to change it, upload the file again.</p>}

        <div className="mt-auto flex items-center gap-1 pt-2">
          <label htmlFor={`c-${doc.id}`} className="sr-only">
            Category for {doc.title}
          </label>
          <Select id={`c-${doc.id}`} value={doc.categoryId ?? ''} onChange={(e) => onMove(e.target.value || null)} className="!h-8 min-w-0 flex-1 !text-xs">
            <option value="">No category</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          {doc.hasOriginal && doc.kind !== 'url' && (
            // The file exactly as uploaded: part of "take your data with you", in every mode.
            <a
              href={`/api/documents/${doc.id}/original`}
              download
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text"
              aria-label={`Download original of ${doc.title}`}
              title="Download original"
            >
              <Download size={14} />
            </a>
          )}
          <button type="button" onClick={() => setEditing(true)} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text" aria-label={`Rename ${doc.title}`} title="Rename">
            <Pencil size={14} />
          </button>
          <button type="button" onClick={onDelete} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger" aria-label={`Delete ${doc.title}`} title="Delete">
            <Trash2 size={14} />
          </button>
        </div>
        <p className="text-[10px] text-faint">Added {timeAgo(doc.createdAt)}</p>
      </div>
    </article>
  );
}
