'use client';
import { SWATCHES, swatchBackground } from '@sutra/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Swatch } from '@/components/ui/card';
import { EmptyState, Skeleton } from '@/components/ui/empty';
import { Field, Input } from '@/components/ui/field';
import { useToast } from '@/components/ui/toast';
import { api, del, patch, post } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category } from '@/lib/types';

function SwatchPicker({ value, onChange, label }: { value: string; onChange: (id: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {SWATCHES.map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={value === s.id}
          aria-label={s.name}
          title={s.name}
          onClick={() => onChange(s.id)}
          className={`rounded-lg p-0.5 transition-transform hover:scale-105 ${value === s.id ? 'ring-2 ring-accent ring-offset-2 ring-offset-[var(--surface)]' : ''}`}
        >
          <Swatch id={s.id} size={30} />
        </button>
      ))}
    </div>
  );
}

function CategoryRow({ cat, first, last, onMove }: { cat: Category; first: boolean; last: boolean; onMove: (dir: -1 | 1) => void }) {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(cat.name);
  const [description, setDescription] = useState(cat.description);
  const [swatch, setSwatch] = useState(cat.swatch);
  const setCats = (fn: (c: Category[]) => Category[]) => qc.setQueryData<Category[]>(keys.cats(bot.id), (c) => (c ? fn(c) : c));

  const save = async () => {
    const before = cat;
    setCats((c) => c.map((x) => (x.id === cat.id ? { ...x, name: name.trim() || x.name, description, swatch } : x)));
    setEditing(false);
    try {
      await patch(`/api/categories/${cat.id}`, { name, description, swatch });
      toast.success('Category saved');
    } catch (e) {
      setCats((c) => c.map((x) => (x.id === cat.id ? before : x)));
      toast.error('Could not save', (e as Error).message);
    }
  };

  const remove = async () => {
    const snapshot = qc.getQueryData<Category[]>(keys.cats(bot.id));
    setCats((c) => c.filter((x) => x.id !== cat.id));
    try {
      await del(`/api/categories/${cat.id}`);
      void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
      toast.undo(`Deleted “${cat.name}”. Its documents stay, without a category.`, async () => {
        await post(`/api/categories/${cat.id}/restore`).catch(() => null);
        void qc.invalidateQueries({ queryKey: keys.cats(bot.id) });
        void qc.invalidateQueries({ queryKey: keys.docs(bot.id) });
      }, 12);
    } catch (e) {
      if (snapshot) qc.setQueryData(keys.cats(bot.id), snapshot);
      toast.error('Could not delete', (e as Error).message);
    }
  };

  return (
    <li className="panel overflow-hidden">
      <div className="flex flex-col sm:flex-row">
        <div className="h-16 shrink-0 sm:h-auto sm:w-28" style={{ background: swatchBackground(editing ? swatch : cat.swatch) }} aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
          {editing ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={50} autoFocus />}</Field>
                <Field label="Description (optional)">{(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />}</Field>
              </div>
              <SwatchPicker value={swatch} onChange={setSwatch} label={`Swatch for ${cat.name}`} />
              <div className="flex gap-2">
                <Button type="submit" size="sm" icon={<Check size={14} />}>
                  Save
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditing(false);
                    setName(cat.name);
                    setDescription(cat.description);
                    setSwatch(cat.swatch);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-text">{cat.name}</h3>
                {cat.description && <p className="mt-0.5 text-sm text-muted">{cat.description}</p>}
                <Link href={`/app/documents`} className="mt-1 inline-block text-xs text-faint hover:text-text">
                  {cat.docs} document{cat.docs === 1 ? '' : 's'}
                </Link>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text disabled:opacity-30" onClick={() => onMove(-1)} disabled={first} aria-label={`Move ${cat.name} up`}>
                  <ArrowUp size={15} />
                </button>
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text disabled:opacity-30" onClick={() => onMove(1)} disabled={last} aria-label={`Move ${cat.name} down`}>
                  <ArrowDown size={15} />
                </button>
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text" onClick={() => setEditing(true)} aria-label={`Edit ${cat.name}`}>
                  <Pencil size={15} />
                </button>
                <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger" onClick={remove} aria-label={`Delete ${cat.name}`}>
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export default function CategoriesPage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`) });
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [swatch, setSwatch] = useState(SWATCHES[0]!.id);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await post(`/api/bots/${bot.id}/categories`, { name, description, swatch });
      setName('');
      setDescription('');
      void qc.invalidateQueries({ queryKey: keys.cats(bot.id) });
      toast.success(`Added “${name.trim()}”`);
    } catch (e) {
      toast.error('Could not add the category', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reorder = async (index: number, dir: -1 | 1) => {
    const list = [...(cats.data ?? [])];
    const j = index + dir;
    if (j < 0 || j >= list.length) return;
    [list[index], list[j]] = [list[j]!, list[index]!];
    const positioned = list.map((c, i) => ({ ...c, position: i }));
    qc.setQueryData(keys.cats(bot.id), positioned);
    try {
      await Promise.all([patch(`/api/categories/${positioned[index]!.id}`, { position: index }), patch(`/api/categories/${positioned[j]!.id}`, { position: j })]);
    } catch (e) {
      void qc.invalidateQueries({ queryKey: keys.cats(bot.id) });
      toast.error('Could not reorder', (e as Error).message);
    }
  };

  return (
    <div className="animate-rise">
      <PageHeader title="Categories" description="Group documents like fabrics on a shelf. Visitors can choose a category in the chat to narrow the answers, and each document card wears its category’s swatch." />
      <form
        className="panel mb-6 grid gap-4 p-5 lg:grid-cols-[1fr_1fr_auto] lg:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="New category">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="Bridal wear" maxLength={50} />}</Field>
        <Field label="Description (optional)">{(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Lehengas, sarees and fittings" maxLength={200} />}</Field>
        <Button type="submit" loading={busy} disabled={!name.trim()} icon={<Plus size={16} />}>
          Add
        </Button>
        <div className="lg:col-span-3">
          <p className="mb-2 text-xs font-semibold text-muted">Swatch</p>
          <SwatchPicker value={swatch} onChange={setSwatch} label="Swatch for the new category" />
        </div>
      </form>
      {cats.isLoading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : !cats.data?.length ? (
        <div className="panel p-2">
          <EmptyState art="scissors" title="No categories yet" compact>
            Categories are optional. Add one above when you have more than a handful of documents.
          </EmptyState>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {cats.data.map((c, i) => (
            <CategoryRow key={c.id} cat={c} first={i === 0} last={i === cats.data.length - 1} onMove={(dir) => reorder(i, dir)} />
          ))}
        </ul>
      )}
    </div>
  );
}
