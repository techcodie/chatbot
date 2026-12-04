'use client';
import type { AnswerCard, AskResponse } from '@sutra/shared';
import { ExternalLink, FileText, Mail, MapPin, Phone, Sparkles } from 'lucide-react';
import { Badge, Swatch } from '@/components/ui/card';

/** The answer exactly as a visitor would get it: the message, the cards and what to ask next. */

function Highlighted({ text, highlight }: { text: string; highlight: [number, number] | null }) {
  if (!highlight || highlight[0] >= highlight[1] || highlight[1] > text.length) return <>{text}</>;
  return (
    <>
      {text.slice(0, highlight[0])}
      <mark className="rounded-[3px] bg-accent/25 px-0.5 text-text">{text.slice(highlight[0], highlight[1])}</mark>
      {text.slice(highlight[1])}
    </>
  );
}

function SourceLine({ card }: { card: AnswerCard }) {
  const s = card.source;
  const where = [s.heading, s.page ? `page ${s.page}` : null].filter(Boolean).join(' · ');
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-3 text-xs">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted">
        {s.category ? <Swatch id={s.category.swatch} size={14} title={s.category.name} /> : <FileText size={14} className="shrink-0 text-faint" aria-hidden="true" />}
        <span className="truncate font-semibold text-text">{s.kind === 'faq' ? 'FAQ' : s.title}</span>
        {where && <span className="truncate text-faint">› {where}</span>}
      </span>
      {s.viewerToken && (
        <a href={`/source/${s.viewerToken}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent-text hover:underline">
          Open source <ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
      {!s.viewerToken && s.url && (
        <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent-text hover:underline">
          Open page <ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
      <span className="ml-auto inline-flex items-center gap-1.5 text-faint" title="How strongly this passage matched the question">
        <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-2">
          <span className="block h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, card.score))})` }} />
        </span>
        <span className="tabular-nums">{Math.round(card.score * 100)}%</span>
      </span>
    </div>
  );
}

const KIND_LABEL: Record<AnswerCard['kind'], string> = {
  answer: 'Passage',
  steps: 'Steps',
  table: 'Table row',
  definition: 'Definition',
  contact: 'Contact',
  faq: 'FAQ',
};

export function CardView({ card, index }: { card: AnswerCard; index: number }) {
  const structured =
    (card.kind === 'definition' && !!card.definition) || (card.kind === 'steps' && !!card.steps?.length) || (card.kind === 'table' && !!card.table) || (card.kind === 'contact' && !!card.contact);
  return (
    <article className={`rounded-xl border bg-elev p-4 ${index === 0 ? 'border-accent/45' : 'border-line'}`} aria-label={`${KIND_LABEL[card.kind]} from ${card.source.title}`}>
      <div className="mb-2 flex items-center gap-2">
        <Badge tone={index === 0 ? 'accent' : 'neutral'}>{KIND_LABEL[card.kind]}</Badge>
        {index === 0 && <span className="text-2xs font-semibold text-faint">Shown first</span>}
      </div>
      {card.kind === 'definition' && card.definition ? (
        <div>
          <p className="font-display text-xl font-semibold text-text">{card.definition.term}</p>
          <p className="mt-1 text-sm leading-6 text-muted">{card.definition.meaning}</p>
        </div>
      ) : card.kind === 'steps' && card.steps?.length ? (
        <ol className="flex flex-col gap-2">
          {card.steps.map((s, i) => (
            <li key={i} className="flex gap-3 text-sm leading-6 text-text">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-2xs font-bold text-accent-text">{i + 1}</span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
      ) : card.kind === 'table' && card.table ? (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-2 text-2xs uppercase tracking-[0.08em] text-faint">
              <tr>
                {card.table.columns.map((c, i) => (
                  <th key={i} scope="col" className="px-3 py-2 font-bold">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {card.table.rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  {r.map((v, j) => (
                    <td key={j} className="px-3 py-2 text-text">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : card.kind === 'contact' && card.contact ? (
        <ul className="flex flex-col gap-2 text-sm">
          {card.contact.phones.map((p) => (
            <li key={p} className="flex items-center gap-2">
              <Phone size={14} className="text-faint" aria-hidden="true" />
              <a href={`tel:${p.replace(/[^\d+]/g, '')}`} className="font-semibold text-accent-text hover:underline">
                {p}
              </a>
            </li>
          ))}
          {card.contact.emails.map((e) => (
            <li key={e} className="flex items-center gap-2">
              <Mail size={14} className="text-faint" aria-hidden="true" />
              <a href={`mailto:${e}`} className="font-semibold text-accent-text hover:underline">
                {e}
              </a>
            </li>
          ))}
          {card.contact.addresses.map((a) => (
            <li key={a} className="flex items-start gap-2 text-text">
              <MapPin size={14} className="mt-1 shrink-0 text-faint" aria-hidden="true" />
              {a}
            </li>
          ))}
        </ul>
      ) : null}
      {!structured && (
        <p className="text-sm leading-6 text-text">
          <Highlighted text={card.text} highlight={card.highlight} />
        </p>
      )}
      <SourceLine card={card} />
    </article>
  );
}

const VERDICT: Record<AskResponse['confidence'], { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  sure: { label: 'Sure', tone: 'success' },
  partial: { label: 'Partly sure', tone: 'warning' },
  none: { label: 'Not found', tone: 'neutral' },
};

export function AnswerPreview({ res, onAsk }: { res: AskResponse; onAsk: (q: string) => void }) {
  const v = VERDICT[res.confidence];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={v.tone}>{v.label}</Badge>
        {res.cached && <Badge tone="info">From the answer cache</Badge>}
        {res.handoff && <Badge tone="accent">Offers “Talk to a person”</Badge>}
        <span className="text-xs tabular-nums text-faint">{Math.round(res.ms)} ms on the server</span>
      </div>
      {res.didYouMean && (
        <p className="text-sm text-muted">
          Did you mean{' '}
          <button type="button" className="font-semibold text-accent-text underline-offset-2 hover:underline" onClick={() => onAsk(res.didYouMean!)}>
            {res.didYouMean}
          </button>
          ?
        </p>
      )}
      <div className="flex gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text" aria-hidden="true">
          <Sparkles size={15} />
        </span>
        <p className="rounded-2xl rounded-tl-md border border-line bg-surface-2 px-4 py-3 text-sm leading-6 text-text">{res.message}</p>
      </div>
      {res.cards.length > 0 && (
        <div className="flex flex-col gap-3">
          {res.cards.map((c, i) => (
            <CardView key={`${c.id}-${i}`} card={c} index={i} />
          ))}
        </div>
      )}
      {res.suggestions.length > 0 && (
        <div>
          <p className="mb-2 text-2xs font-bold uppercase tracking-[0.12em] text-faint">Suggested next</p>
          <div className="flex flex-wrap gap-2">
            {res.suggestions.map((s) => (
              <button type="button" key={s} onClick={() => onAsk(s)} className="rounded-full border border-line-strong px-3 py-1.5 text-xs font-semibold text-text transition-colors hover:border-accent/60 hover:bg-accent-soft">
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
