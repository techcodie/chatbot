import { swatchBackground, type AnswerCard, type CardKind, type ContactData, type TableData } from '@sutra/shared';
import { useState } from 'preact/hooks';
import { Icon } from './icons';
import { canSpeak } from './speak';
import type { Speaking, Turn, TurnActions } from './state';
import { rowView, sameWords, segments, sourceLabel, speechOf } from './util';

const KIND: Record<CardKind, string> = { answer: 'Answer', faq: 'Answer', steps: 'Steps', table: 'Details', definition: 'Meaning', contact: 'Contact' };

export function Marked({ text, hl, spoken, cls = 'txt' }: { text: string; hl: [number, number] | null; spoken: [number, number] | null; cls?: string }) {
  return (
    <p class={cls}>
      {segments(text, hl, spoken).map((s, i) =>
        !s.hl && !s.spk ? (
          s.t
        ) : (
          <span key={i} class={s.hl ? (s.spk ? 'hlw spk' : 'hlw') : 'spk'} style={s.hl ? `--w:${s.w}` : undefined}>
            {s.t}
          </span>
        ),
      )}
    </p>
  );
}

/** A needle stitching a line while the documents are searched. */
export function Stitching({ label }: { label: string }) {
  return (
    <div class="stitching">
      <svg width="126" height="24" viewBox="0 0 126 24" aria-hidden="true">
        <path class="thread" d="M2 12H124" stroke-dasharray="1 3" />
        {Array.from({ length: 8 }, (_, i) => (
          <line key={i} class="d" style={`--i:${i}`} x1={4 + i * 15} y1="12" x2={13 + i * 15} y2="12" />
        ))}
        <g class="nx">
          <g class="ny">
            <path class="needle" d="M0 10.7 15.5 11.5Q18.5 12 15.5 12.5L0 13.3Q-1.4 12 0 10.7Z" />
            <ellipse class="eye" cx="3" cy="12" rx="1.7" ry=".5" />
          </g>
        </g>
      </svg>
      <span>{label}</span>
    </div>
  );
}

function TableBody({ t }: { t: TableData }) {
  const r = rowView(t);
  if (r) {
    let big = false;
    return (
      <>
        {r.title && <p class="row-t">{r.title}</p>}
        <dl class="kv">
          {r.pairs.map((p) => {
            const isBig = p.money && !big;
            if (isBig) big = true;
            return [<dt key={`k${p.k}`}>{p.k}</dt>, <dd key={`v${p.k}`} class={isBig ? 'big' : undefined}>{p.v}</dd>];
          })}
        </dl>
      </>
    );
  }
  return (
    <div class="tbl" tabIndex={0} role="region" aria-label="Table">
      <table>
        <thead>
          <tr>
            {t.columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.rows.slice(0, 12).map((row, i) => (
            <tr key={i}>
              {t.columns.map((_, j) => (
                <td key={j}>{row[j] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ContactBody({ c }: { c: ContactData }) {
  return (
    <ul class="contact">
      {c.phones.map((p) => (
        <li key={p}>
          <a href={`tel:${p.replace(/[^\d+]/g, '')}`}>
            <span class="ci">
              <Icon name="phone" size={15} />
            </span>
            {p}
          </a>
        </li>
      ))}
      {c.emails.map((e) => (
        <li key={e}>
          <a href={`mailto:${e}`}>
            <span class="ci">
              <Icon name="mail" size={15} />
            </span>
            {e}
          </a>
        </li>
      ))}
      {c.addresses.map((a) => (
        <li key={a}>
          <span>
            <span class="ci">
              <Icon name="pin" size={15} />
            </span>
            {a}
          </span>
        </li>
      ))}
    </ul>
  );
}

function shift(r: [number, number] | null, by: number): [number, number] | null {
  return r ? [r[0] - by, r[1] - by] : null;
}

function Body({ card, spoken }: { card: AnswerCard; spoken: [number, number] | null }) {
  if (card.kind === 'steps' && card.steps?.length) {
    const { starts } = speechOf(card);
    const on = spoken ? starts.reduce((acc, s, i) => (spoken[0] >= s ? i : acc), -1) : -1;
    return (
      <ol class="steps">
        {card.steps.map((s, i) => (
          <li key={i} class={i === on ? 'on' : undefined}>
            {s}
          </li>
        ))}
      </ol>
    );
  }
  if (card.kind === 'table' && card.table) return <TableBody t={card.table} />;
  if (card.kind === 'definition' && card.definition) {
    const { term, meaning } = card.definition;
    const off = term.length + 2;
    const at = card.text.indexOf(meaning);
    const extra = at >= 0 ? card.text.slice(at + meaning.length).replace(/^[\s.;:,]+/, '').trim() : '';
    return (
      <>
        <p class={`def-t${spoken && spoken[0] < term.length ? ' spk' : ''}`}>{term}</p>
        <Marked text={meaning.charAt(0).toUpperCase() + meaning.slice(1)} hl={null} spoken={shift(spoken, off)} cls="def-m" />
        {extra.length > 24 && extra.toLowerCase().includes(term.toLowerCase()) && <p class="def-x">{extra}</p>}
      </>
    );
  }
  if (card.kind === 'contact' && card.contact) {
    return (
      <>
        <Marked text={card.text} hl={card.highlight} spoken={spoken} />
        <ContactBody c={card.contact} />
      </>
    );
  }
  return <Marked text={card.text} hl={card.highlight} spoken={spoken} />;
}

function kindLabel(card: AnswerCard): string {
  if (card.kind === 'table' && card.table && rowView(card.table)?.pairs.some((p) => p.money)) return 'Price';
  return KIND[card.kind] ?? 'Answer';
}

export function openLabel(card: AnswerCard): string | null {
  if (card.source.kind === 'faq') return null;
  if (card.source.viewerToken) return 'Open source';
  if (card.source.url) return 'Open page';
  return null;
}

function CardView(p: {
  card: AnswerCard;
  i: number;
  active: boolean;
  spoken: [number, number] | null;
  speaking: boolean;
  /** Read aloud only with voices on the visitor's own device. */
  localOnly?: boolean;
  saved: boolean;
  onCopy(): void;
  onSpeak(): void;
  onSave(): void;
  onOpen(): void;
}) {
  const { card } = p;
  const [copied, setCopied] = useState(false);
  const src = sourceLabel(card.source);
  const open = openLabel(card);
  return (
    <section class={`card${p.active ? ' active' : ''}`} style={`--i:${p.i}`} aria-label={`${kindLabel(card)} from ${src.title}`}>
      <p class="kind">{kindLabel(card)}</p>
      <Body card={card} spoken={p.speaking ? p.spoken : null} />
      <div class="src">
        <span class="dot" style={{ background: swatchBackground(card.source.category?.swatch ?? 'linen') }} aria-hidden="true" />
        <span class="where">
          From <b>{src.title}</b>
          {src.rest ? ` · ${src.rest}` : ''}
        </span>
      </div>
      <div class="acts">
        <button
          type="button"
          class="ib"
          aria-label={copied ? 'Copied' : 'Copy answer'}
          title="Copy"
          onClick={() => {
            p.onCopy();
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} size={16} />
        </button>
        {canSpeak(p.localOnly) && (
          <button type="button" class="ib" aria-pressed={p.speaking} aria-label={p.speaking ? 'Stop reading aloud' : 'Read aloud'} title={p.speaking ? 'Stop' : 'Read aloud'} onClick={p.onSpeak}>
            <Icon name={p.speaking ? 'stop' : 'speak'} size={16} />
          </button>
        )}
        <button type="button" class="ib" aria-pressed={p.saved} aria-label={p.saved ? 'Saved on this device. Remove' : 'Save on this device'} title={p.saved ? 'Saved' : 'Save'} onClick={p.onSave}>
          <Icon name={p.saved ? 'saved' : 'save'} size={16} />
        </button>
        {open && (
          <button type="button" class="open" onClick={p.onOpen}>
            <Icon name={card.source.viewerToken ? 'doc' : 'ext'} size={14} />
            {open}
          </button>
        )}
      </div>
    </section>
  );
}

/** Only when the server's optional AI plugin is on (it is off by default): the cards rewritten into a short answer citing them as [n]. */
interface Summary {
  text: string;
  citations: number[];
}

function SummaryView({ s, cards }: { s: Summary; cards: AnswerCard[] }) {
  // "[1][2] Title" once per source document.
  const bySource = new Map<string, number[]>();
  for (const n of s.citations) {
    const c = cards[n - 1];
    if (c) bySource.set(sourceLabel(c.source).title, [...(bySource.get(sourceLabel(c.source).title) ?? []), n]);
  }
  return (
    <section class="sum" aria-label="Summary written by AI">
      <p class="sum-l">
        <Icon name="info" size={13} /> Summary written by AI from the sources below
      </p>
      <p class="sum-t">{s.text}</p>
      {bySource.size > 0 && (
        <p class="sum-s">
          {[...bySource].map(([title, ns]) => `${ns.map((n) => `[${n}]`).join('')} ${title}`).join(' · ')}
        </p>
      )}
    </section>
  );
}

/** localOnly: read aloud only with voices on the visitor's device. handoffLabel: the button on a reply that says the
 *  assistant is paused or taking messages. personLabel: the button on a "Not in our documents" reply, which also
 *  leaves a question while the assistant is not answering. */
export function TurnView({
  turn,
  speaking,
  savedIds,
  contact,
  on,
  localOnly = false,
  handoffLabel = 'Leave your question',
  personLabel = 'Talk to a person',
}: {
  turn: Turn;
  speaking: Speaking | null;
  savedIds: Set<string>;
  contact: boolean;
  on: TurnActions;
  localOnly?: boolean;
  handoffLabel?: string;
  personLabel?: string;
}) {
  const [more, setMore] = useState(false);
  const res = turn.res;
  const cards = res?.cards ?? [];
  // Paused, or the plan's answers are used up: say so plainly, and always offer to pass the question on.
  const notAnswering = !!res && (res.availability === 'limited' || res.availability === 'paused') && cards.length === 0;
  const summary = (res as { summary?: Summary } | null)?.summary ?? null;
  // A correction worth offering, not just the same words in another form.
  const dym = res?.didYouMean && !sameWords(res.didYouMean, turn.q) ? res.didYouMean : null;
  // A summary that cites later cards shows them too.
  const shown = more || summary?.citations.some((n) => n > 1) ? cards : cards.slice(0, 1);
  return (
    <article class="turn" id={`t-${turn.id}`} aria-label={`Question: ${turn.q}`}>
      <div class="q">
        <div class="qb-b">{turn.q}</div>
        {(turn.via === 'voice' || turn.category) && (
          <div class="qmeta">
            {turn.via === 'voice' && (
              <>
                <Icon name="mic" size={12} /> Spoken
              </>
            )}
            {turn.via === 'voice' && turn.category && ' · '}
            {turn.category && (
              <>
                <span class="dot" style={{ background: swatchBackground(turn.category.swatch), width: '10px', height: '10px' }} aria-hidden="true" />
                {turn.category.name}
              </>
            )}
          </div>
        )}
      </div>
      {turn.status === 'loading' && <Stitching label="Looking through our documents…" />}
      {turn.status === 'error' && (
        <div class="none" role="alert">
          <p class="err-line">{turn.error}</p>
          <button type="button" class="btn gh" onClick={() => on.retry(turn)}>
            <Icon name="restart" size={15} /> Try again
          </button>
        </div>
      )}
      {turn.status === 'done' && res && (
        <>
          {res.followUpOf && (
            <p class="followed">
              <Icon name="follow" size={14} /> Following up on “{res.followUpOf}”
            </p>
          )}
          {notAnswering ? (
            <div class="none">
              <span class="spool">
                <Icon name="spool" size={28} />
              </span>
              <h3>Not answering right now</h3>
              <p>{res.message}</p>
              <div class="chips">
                {res.suggestions.slice(0, 3).map((q) => (
                  <button key={q} type="button" class="chip" onClick={() => on.ask(q, 'suggestion')}>
                    {q}
                  </button>
                ))}
                <button type="button" class="btn pri" onClick={() => on.handoff(turn)}>
                  <Icon name="person" size={16} /> {handoffLabel}
                </button>
              </div>
            </div>
          ) : res.confidence === 'none' ? (
            <div class="none">
              <span class="spool">
                <Icon name="spool" size={28} />
              </span>
              <h3>Not in our documents</h3>
              <p>{res.message || 'I could not find that in the documents I have.'} I only answer from what is written there, so I would rather not guess.</p>
              <div class="chips">
                {dym && (
                  <button type="button" class="chip" onClick={() => on.ask(dym, 'suggestion')}>
                    Did you mean “{dym}”?
                  </button>
                )}
                {contact && (
                  <button type="button" class="btn pri" onClick={() => on.handoff(turn)}>
                    <Icon name="person" size={16} /> {personLabel}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {dym && (
                <p class="msg">
                  Showing answers for <b>{dym}</b>
                </p>
              )}
              {res.message && <p class="msg">{res.message}</p>}
              {summary && <SummaryView s={summary} cards={cards} />}
              {shown.map((card, i) => (
                <CardView
                  key={`${card.id}-${i}`}
                  card={card}
                  i={i}
                  active={i === 0}
                  spoken={speaking?.turnId === turn.id && speaking.card === i ? speaking.range : null}
                  speaking={speaking?.turnId === turn.id && speaking.card === i}
                  localOnly={localOnly}
                  saved={savedIds.has(card.id)}
                  onCopy={() => on.copy(card)}
                  onSpeak={() => on.speak(turn, i)}
                  onSave={() => on.save(turn, card)}
                  onOpen={() => on.open(card)}
                />
              ))}
              {cards.length > shown.length && (
                <button type="button" class="chip" onClick={() => setMore(true)}>
                  Also found in {cards.length - 1} more {cards.length === 2 ? 'place' : 'places'}
                </button>
              )}
              <div class="fb" role="group" aria-label="Was this answer helpful?">
                <span>Helpful?</span>
                <button type="button" class="ib" aria-pressed={turn.fb === 1} aria-label="Yes, helpful" title="Helpful" onClick={() => on.feedback(turn, 1)}>
                  <Icon name="up1" size={16} />
                </button>
                <button type="button" class="ib" aria-pressed={turn.fb === -1} aria-label="No, not helpful" title="Not helpful" onClick={() => on.feedback(turn, -1)}>
                  <Icon name="down1" size={16} />
                </button>
                {turn.fb === 1 && <span class="thanks">Thank you!</span>}
                {turn.fb === -1 &&
                  (contact ? (
                    <button type="button" class="lnk" onClick={() => on.handoff(turn)}>
                      Ask a person instead
                    </button>
                  ) : (
                    <span class="thanks">Thanks, noted.</span>
                  ))}
              </div>
            </>
          )}
          {res.suggestions.length > 0 && (
            <div class="more" role="group" aria-label="Related questions">
              {res.suggestions.slice(0, 3).map((s) => (
                <button key={s} type="button" class="chip" onClick={() => on.ask(s, 'suggestion')}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  );
}
