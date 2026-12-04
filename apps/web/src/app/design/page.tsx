'use client';
import { BookOpen, Mic, Plus, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { SWATCHES, THEME_PRESETS } from '@sutra/shared';
import { Logo, ThemeToggle } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader, Kbd, Swatch, SwatchChip } from '@/components/ui/card';
import { QuestionsChart, RankBars, RingMeter, StorageMeter } from '@/components/ui/charts';
import { DressFormArt, EmptyState, NeedleArt, ScissorsArt, Skeleton, SkeletonRows, SpoolArt } from '@/components/ui/empty';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/field';
import { Modal, Segmented, Tabs, Tooltip } from '@/components/ui/overlay';
import { Stitching, ThreadProgress } from '@/components/ui/stitch';
import { useToast } from '@/components/ui/toast';

const SCALE = [
  ['text-5xl', '3.815rem', 'Display'],
  ['text-4xl', '3.052rem', 'Hero'],
  ['text-3xl', '2.441rem', 'Page title'],
  ['text-2xl', '1.953rem', 'Section'],
  ['text-xl', '1.563rem', 'Card title'],
  ['text-lg', '1.25rem', 'Lead'],
  ['text-base', '1rem', 'Body'],
  ['text-sm', '0.875rem', 'Interface'],
  ['text-xs', '0.75rem', 'Caption'],
] as const;

const TOKENS = ['bg', 'bg-elev', 'surface', 'surface-2', 'line-strong', 'text', 'text-muted', 'text-faint', 'accent', 'accent-text', 'success', 'warning', 'danger', 'info'];

/** Example data for the chart specimens on this page only: it is labelled as such where it is shown. */
const SPECIMEN_DAYS = Array.from({ length: 14 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 1 + i));
  const total = [3, 5, 4, 8, 6, 2, 1, 7, 9, 6, 5, 8, 10, 7][i]!;
  return { day: d.toISOString().slice(0, 10), total, answered: Math.max(0, total - [1, 1, 0, 2, 1, 0, 0, 1, 2, 1, 0, 1, 2, 1][i]!) };
});

function Section({ id, title, children, note }: { id: string; title: string; children: React.ReactNode; note?: string }) {
  return (
    <section id={id} className="scroll-mt-24">
      <div className="mb-5 flex items-baseline justify-between gap-4">
        <h2 className="text-2xl font-semibold">{title}</h2>
        {note && <p className="text-xs text-faint">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export default function DesignPage() {
  const [tab, setTab] = useState<'documents' | 'faqs' | 'questions'>('documents');
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [modal, setModal] = useState(false);
  const [on, setOn] = useState(true);
  const [picked, setPicked] = useState('velvet');
  const toast = useToast();
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-4">
            <Logo />
            <span className="hidden text-sm text-faint sm:inline">Design system</span>
          </div>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto flex max-w-6xl flex-col gap-16 px-6 py-12">
        <div className="max-w-2xl">
          <p className="eyebrow">Sutra design system</p>
          <h1 className="mt-3 text-4xl font-semibold leading-tight">A film-costume atelier, in tokens and parts.</h1>
          <p className="mt-4 text-base text-muted">
            A deep backstage base, brass thread and ivory type. Fraunces for headings, Manrope for the interface, an 8-point grid, one icon set (Lucide), and textile details: thread lines, stitched borders and fabric swatches. Motion moves only transform and opacity, and stops under reduced motion.
          </p>
        </div>

        <Section id="colour" title="Colour" note="Switch the theme at the top right: both themes use the same tokens.">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {TOKENS.map((t) => (
              <div key={t} className="overflow-hidden rounded-xl border border-line">
                <div className="h-16" style={{ background: `var(--${t})` }} />
                <p className="bg-surface px-3 py-2 font-mono text-2xs text-muted">--{t}</p>
              </div>
            ))}
          </div>
          <div className="thread-line my-8" />
          <h3 className="mb-3 text-lg font-semibold">Widget presets</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Object.values(THEME_PRESETS).map((p) => (
              <div key={p.id} className="overflow-hidden rounded-xl border border-line" style={{ background: p.bg, color: p.text }}>
                <div className="p-4">
                  <p className="font-display text-lg font-semibold">{p.name}</p>
                  <p className="mt-1 text-xs" style={{ color: p.muted }}>
                    {p.description}
                  </p>
                  <span className="mt-3 inline-block rounded-full px-3 py-1 text-xs font-bold" style={{ background: p.accent, color: p.accentText }}>
                    Ask a question
                  </span>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section id="type" title="Type scale" note="One scale, ratio 1.25. Headings in Fraunces, interface in Manrope.">
          <div className="panel divide-y divide-line">
            {SCALE.map(([cls, size, use], i) => (
              <div key={cls} className="flex items-baseline gap-6 px-5 py-3">
                <span className="w-24 shrink-0 font-mono text-2xs text-faint">
                  {cls}
                  <br />
                  {size}
                </span>
                <span className={`${cls} ${i < 6 ? 'font-display' : ''} truncate font-semibold`}>{use}: Silk, velvet and zari</span>
              </div>
            ))}
          </div>
        </Section>

        <Section id="spacing" title="Spacing and icons" note="8-point grid · Lucide icons at 16–20 px, 1.75 stroke">
          <div className="flex flex-wrap items-end gap-4">
            {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
              <div key={n} className="flex flex-col items-center gap-2">
                <div className="rounded bg-accent/70" style={{ width: n * 8, height: n * 8 }} />
                <span className="font-mono text-2xs text-faint">{n * 8}px</span>
              </div>
            ))}
            <div className="ml-auto flex gap-3 text-muted">
              {[Search, Upload, Mic, BookOpen, Sparkles, Trash2].map((I, i) => (
                <I key={i} size={20} strokeWidth={1.75} aria-hidden="true" />
              ))}
            </div>
          </div>
        </Section>

        <Section id="buttons" title="Buttons">
          <div className="flex flex-wrap items-center gap-3">
            <Button icon={<Plus size={16} />}>New assistant</Button>
            <Button variant="secondary" icon={<Upload size={16} />}>
              Upload
            </Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="quiet">Skip for now</Button>
            <Button variant="danger" icon={<Trash2 size={16} />}>
              Delete
            </Button>
            <Button loading>Saving</Button>
            <Button size="sm">Small</Button>
            <Button size="lg">Large</Button>
            <Button size="icon" variant="secondary" aria-label="Speak">
              <Mic size={18} />
            </Button>
          </div>
        </Section>

        <Section id="inputs" title="Inputs">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Assistant name" hint="Shown at the top of the chat.">
              {(p) => <Input {...p} placeholder="Costume Atelier" defaultValue="Atelier Assistant" />}
            </Field>
            <Field label="Email" error="That email address does not look right.">
              {(p) => <Input {...p} invalid={p.invalid} defaultValue="meera@atelier" />}
            </Field>
            <Field label="Voice language">
              {(p) => (
                <Select {...p} defaultValue="en-IN">
                  <option value="en-IN">English (India)</option>
                  <option value="en-US">English (US)</option>
                  <option value="en-GB">English (UK)</option>
                </Select>
              )}
            </Field>
            <Field label="Welcome line">{(p) => <Textarea {...p} defaultValue="Namaste! Ask me about costumes, fabrics, fittings or rentals." />}</Field>
            <div className="sm:col-span-2">
              <Switch checked={on} onChange={setOn} label="Read answers aloud after a spoken question" description="Hands-free mode for visitors who asked by voice." />
            </div>
          </div>
        </Section>

        <Section id="cards" title="Cards, swatches and badges">
          <div className="grid gap-4 md:grid-cols-3">
            <Card className="p-6">
              <CardHeader eyebrow="Card" title="A quiet surface" description="Thread-thin border, soft corners." />
              <div className="pt-4 text-sm text-muted">Use for every grouped piece of content.</div>
            </Card>
            <Card active className="p-6">
              <CardHeader eyebrow="Active card" title="Stitched border" description="An inset dashed seam marks the selected card." />
              <div className="pt-4 text-sm text-muted">Like a seam allowance, 5 px in from the edge.</div>
            </Card>
            <Card className="p-6">
              <p className="eyebrow mb-3">Badges</p>
              <div className="flex flex-wrap gap-2">
                <Badge tone="success">Ready</Badge>
                <Badge tone="warning">Reading</Badge>
                <Badge tone="danger">Failed</Badge>
                <Badge tone="accent">Library</Badge>
                <Badge tone="info">Scanned pages</Badge>
                <Badge>Draft</Badge>
              </div>
              <p className="mt-4 text-xs text-faint">
                Search anywhere with <Kbd>/</Kbd>
              </p>
            </Card>
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            {SWATCHES.map((s) => (
              <SwatchChip key={s.id} swatch={s.id} label={s.name} selected={picked === s.id} onClick={() => setPicked(s.id)} />
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {SWATCHES.map((s) => (
              <Swatch key={s.id} id={s.id} size={44} title={s.name} />
            ))}
          </div>
        </Section>

        <Section id="tabs" title="Tabs and segmented controls">
          <Tabs
            label="Content"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'documents', label: 'Documents' },
              { id: 'faqs', label: 'FAQs' },
              { id: 'questions', label: 'Questions' },
            ]}
          />
          <p className="py-4 text-sm text-muted">Selected: {tab}. Use the arrow keys to move between tabs.</p>
          <Segmented
            label="Preview device"
            value={device}
            onChange={setDevice}
            options={[
              { id: 'desktop', label: 'Desktop' },
              { id: 'phone', label: 'Phone' },
            ]}
          />
        </Section>

        <Section id="overlays" title="Modal, toast and tooltip">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={() => setModal(true)}>
              Open modal
            </Button>
            <Button variant="secondary" onClick={() => toast.success('Saved', 'Your assistant now uses the new welcome line.')}>
              Show toast
            </Button>
            <Button variant="secondary" onClick={() => toast.undo('Document deleted', () => toast.success('Restored'))}>
              Delete with undo
            </Button>
            <Tooltip content="Your browser may send the audio to its own speech service to turn it into text.">
              <Button size="icon" variant="secondary" aria-label="Speak a question">
                <Mic size={18} />
              </Button>
            </Tooltip>
          </div>
          <Modal
            open={modal}
            onClose={() => setModal(false)}
            title="Delete “Price List”?"
            description="Visitors will stop getting answers from it. You can undo for a minute."
            footer={
              <>
                <Button variant="ghost" onClick={() => setModal(false)}>
                  Keep it
                </Button>
                <Button variant="danger" onClick={() => setModal(false)}>
                  Delete
                </Button>
              </>
            }
          >
            <p className="text-sm text-muted">Esc closes this dialog. Focus stays inside while it is open.</p>
          </Modal>
        </Section>

        <Section id="loading" title="Loading and progress">
          <div className="grid gap-6 md:grid-cols-2">
            <Card className="p-6">
              <p className="eyebrow mb-4">While Sutra searches</p>
              <div className="flex items-center gap-4">
                <Stitching size="lg" />
                <span className="text-sm text-muted">Looking through your documents…</span>
              </div>
              <div className="mt-6">
                <ThreadProgress value={62} label="Reading Encyclopedia of Needlework" />
                <p className="mt-2 text-xs text-faint">Reading page 124 of 200</p>
              </div>
            </Card>
            <Card className="p-6">
              <p className="eyebrow mb-4">Skeletons shimmer like silk</p>
              <SkeletonRows rows={3} />
              <Skeleton className="mt-4 h-20 w-full rounded-xl" />
            </Card>
          </div>
        </Section>

        <Section id="empty" title="Empty states" note="Inline SVG, drawn in thread lines">
          <div className="grid gap-4 md:grid-cols-2">
            <Card className="px-6">
              <EmptyState art="spool" title="No documents yet" action={<Button icon={<Upload size={16} />}>Upload a document</Button>}>
                Drop in a price list, a care guide or your FAQ. Sutra reads it and answers from it.
              </EmptyState>
            </Card>
            <Card className="px-6">
              <EmptyState art="dress" title="No questions this week">
                When visitors ask something your documents cannot answer, it shows up here.
              </EmptyState>
            </Card>
          </div>
          <div className="mt-4 flex flex-wrap gap-6 text-muted">
            <SpoolArt className="h-20 w-24" />
            <DressFormArt className="h-20 w-24" />
            <NeedleArt className="h-20 w-24" />
            <ScissorsArt className="h-20 w-24" />
          </div>
        </Section>

        <Section id="charts" title="Charts" note="Specimens with example values, for this page only. The dashboard shows real data.">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="flex items-center justify-center p-6">
              <RingMeter value={0.86} label="Answer rate" detail="Example: 74 of 86 questions answered" />
            </Card>
            <Card className="p-6 lg:col-span-2">
              <p className="eyebrow mb-3">Questions per day (example)</p>
              <QuestionsChart data={SPECIMEN_DAYS} height={180} />
            </Card>
            <Card className="p-6">
              <p className="eyebrow mb-4">Top questions (example)</p>
              <RankBars
                items={[
                  { label: 'Price of a silk dupatta', value: 12 },
                  { label: 'What are your store hours?', value: 9 },
                  { label: 'How do I book a fitting?', value: 6 },
                ]}
              />
            </Card>
            <Card className="p-6 lg:col-span-2">
              <p className="eyebrow mb-4">Storage (example)</p>
              <StorageMeter
                quota={1024 * 1024 * 1024}
                parts={[
                  { label: 'Original files', value: 42_000_000, slot: 1 },
                  { label: 'Text', value: 6_400_000, slot: 2 },
                  { label: 'Search data', value: 11_800_000, slot: 3 },
                ]}
              />
            </Card>
          </div>
        </Section>
      </main>
    </div>
  );
}
