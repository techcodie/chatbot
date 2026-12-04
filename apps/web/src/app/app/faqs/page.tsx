'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Badge, Swatch } from '@/components/ui/card';
import { EmptyState, Skeleton } from '@/components/ui/empty';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Modal } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, del, patch, post, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category, Faq } from '@/lib/types';

const ORIGIN: Record<string, { label: string; tone: 'neutral' | 'accent' | 'info' | 'success' }> = {
  manual: { label: 'Written by you', tone: 'neutral' },
  learned: { label: 'Taught from a question', tone: 'success' },
  api: { label: 'Added through the API', tone: 'info' },
  gap: { label: 'From a knowledge gap', tone: 'accent' },
};

function FaqEditor({ open, onClose, faq, categories, initialQuestion }: { open: boolean; onClose: () => void; faq: Faq | null; categories: Category[]; initialQuestion?: string }) {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [cat, setCat] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setQuestion(faq?.question ?? initialQuestion ?? '');
    setAnswer(faq?.answer ?? '');
    setCat(faq?.category_id ?? '');
  }, [open, faq, initialQuestion]);
  const save = async () => {
    setBusy(true);
    try {
      if (faq) await patch(`/api/faqs/${faq.id}`, { question, answer, categoryId: cat || null });
      else await post(`/api/bots/${bot.id}/faqs`, { question, answer, categoryId: cat || null });
      void qc.invalidateQueries({ queryKey: keys.faqs(bot.id) });
      toast.success(faq ? 'FAQ saved' : 'FAQ added', 'Visitors asking this, in any wording, get this answer first.');
      onClose();
    } catch (e) {
      toast.error('Could not save', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={faq ? 'Edit FAQ' : 'New FAQ'}
      description="FAQs are checked before your documents. Similar wordings and small typos still match."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!question.trim() || !answer.trim()} onClick={save}>
            {faq ? 'Save' : 'Add FAQ'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Question">{(p) => <Input {...p} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Do you deliver costumes to a film set?" maxLength={300} />}</Field>
        <Field label="Answer" hint={`${answer.length} / 4000`}>
          {(p) => <Textarea {...p} value={answer} onChange={(e) => setAnswer(e.target.value)} rows={5} maxLength={4000} placeholder="Yes. Within Mumbai we deliver the same day for orders before 1 pm…" />}
        </Field>
        <Field label="Category">
          {(p) => (
            <Select {...p} value={cat} onChange={(e) => setCat(e.target.value)}>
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
    </Modal>
  );
}

export default function FaqsPage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const params = useSearchParams();
  const focus = params.get('faq');
  const faqs = useQuery({ queryKey: keys.faqs(bot.id), queryFn: () => api<Faq[]>(`/api/bots/${bot.id}/faqs`) });
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`) });
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<Faq | null>(null);
  const [open, setOpen] = useState(false);
  const focusRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus && faqs.data) focusRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focus, faqs.data]);
  const catById = useMemo(() => new Map((cats.data ?? []).map((c) => [c.id, c])), [cats.data]);
  const shown = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (faqs.data ?? []).filter((f) => !t || f.question.toLowerCase().includes(t) || f.answer.toLowerCase().includes(t));
  }, [faqs.data, text]);

  const remove = async (f: Faq) => {
    const snapshot = qc.getQueryData<Faq[]>(keys.faqs(bot.id));
    qc.setQueryData<Faq[]>(keys.faqs(bot.id), (d) => d?.filter((x) => x.id !== f.id));
    try {
      await del(`/api/faqs/${f.id}`);
      toast.undo('FAQ deleted', async () => {
        await post(`/api/faqs/${f.id}/restore`).catch(() => null);
        void qc.invalidateQueries({ queryKey: keys.faqs(bot.id) });
      });
    } catch (e) {
      if (snapshot) qc.setQueryData(keys.faqs(bot.id), snapshot);
      toast.error('Could not delete', (e as Error).message);
    }
  };

  return (
    <div className="animate-rise">
      <PageHeader
        title="FAQs"
        description="Short, exact answers to the questions you hear most. They are checked before your documents, so they are also the fastest answers."
        action={
          <Button
            icon={<Plus size={16} />}
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            New FAQ
          </Button>
        }
      />
      <div className="relative mb-4 max-w-sm">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter questions and answers" aria-label="Filter FAQs" className="pl-9" />
      </div>
      {faqs.isLoading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : !faqs.data?.length ? (
        <div className="panel p-2">
          <EmptyState art="needle" title="No FAQs yet" action={<Button onClick={() => setOpen(true)}>Write the first one</Button>}>
            Add the questions customers ask every day: hours, delivery, deposits. You can also teach answers from the Unanswered page.
          </EmptyState>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {shown.map((f) => {
            const c = f.category_id ? catById.get(f.category_id) : null;
            const o = ORIGIN[f.origin] ?? ORIGIN.manual!;
            return (
              <li key={f.id} ref={f.id === focus ? focusRef : undefined} className={`panel p-5 ${f.id === focus ? 'stitched border-accent/60' : ''}`}>
                <div className="flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-base font-semibold text-text">{f.question}</h3>
                    <p className="mt-1.5 line-clamp-3 whitespace-pre-line text-sm leading-6 text-muted">{f.answer}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-2xs text-faint">
                      <Badge tone={o.tone}>{o.label}</Badge>
                      {c && (
                        <span className="inline-flex items-center gap-1.5">
                          <Swatch id={c.swatch} size={14} /> {c.name}
                        </span>
                      )}
                      <span>Updated {timeAgo(f.updated_at)}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-0.5">
                    <button type="button"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-text"
                      aria-label={`Edit “${f.question}”`}
                      onClick={() => {
                        setEditing(f);
                        setOpen(true);
                      }}
                    >
                      <Pencil size={15} />
                    </button>
                    <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-faint hover:bg-danger/10 hover:text-danger" aria-label={`Delete “${f.question}”`} onClick={() => remove(f)}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
          {!shown.length && <li className="panel border-dashed p-6 text-center text-sm text-muted">No FAQ matches “{text}”.</li>}
        </ul>
      )}
      <FaqEditor open={open} onClose={() => setOpen(false)} faq={editing} categories={cats.data ?? []} />
    </div>
  );
}
