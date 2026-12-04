'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Modal } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { patch, post } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Category, Faq } from '@/lib/types';

export interface FaqValues {
  question: string;
  answer: string;
  categoryId: string | null;
}

/**
 * New or edit FAQ. By default it saves through the FAQ routes; `onSubmit` replaces that (the Unanswered
 * page saves a knowledge gap's FAQ through its own route) and then shows its own confirmation.
 */
export function FaqEditor({
  open,
  onClose,
  faq,
  categories,
  initialQuestion,
  title,
  description,
  submitLabel,
  onSubmit,
  canSave = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  faq: Faq | null;
  categories: Category[];
  initialQuestion?: string;
  title?: string;
  description?: ReactNode;
  submitLabel?: string;
  onSubmit?: (values: FaqValues) => Promise<void>;
  /** An extra condition for saving, on top of a question and an answer. */
  canSave?: boolean;
  /** Shown below the fields. */
  children?: ReactNode;
}) {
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
      if (onSubmit) {
        await onSubmit({ question: question.trim(), answer: answer.trim(), categoryId: cat || null });
      } else {
        if (faq) await patch(`/api/faqs/${faq.id}`, { question, answer, categoryId: cat || null });
        else await post(`/api/bots/${bot.id}/faqs`, { question, answer, categoryId: cat || null });
        void qc.invalidateQueries({ queryKey: keys.faqs(bot.id) });
        toast.success(faq ? 'FAQ saved' : 'FAQ added', 'Visitors asking this, in any wording, get this answer first.');
      }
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
      title={title ?? (faq ? 'Edit FAQ' : 'New FAQ')}
      description={description ?? 'FAQs are checked before your documents. Similar wordings and small typos still match.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!question.trim() || !answer.trim() || !canSave} onClick={save}>
            {submitLabel ?? (faq ? 'Save' : 'Add FAQ')}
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
        {children}
      </div>
    </Modal>
  );
}
