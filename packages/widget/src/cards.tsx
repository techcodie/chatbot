import { swatchBackground, type AnswerCard, type CardKind, type ContactData, type TableData } from '@sutra/shared';
import { useEffect, useState } from 'preact/hooks';
import { noticeHeading, saysNotAnswering } from './availability';
import { Icon } from './icons';
import { canSpeak } from './speak';
import type { Speaking, Turn, TurnActions } from './state';
import { reducedMotion, rowView, sameWords, segments, sourceLabel, speechOf, waitLabel } from './util';

const KIND: Record<CardKind, string> = { answer: 'Answer', faq: 'Answer', steps: 'Steps', table: 'Details', definition: 'Meaning', contact: 'Contact' };

/**
 * When each marked word's sweep starts and how long it runs, in ms: a word starts as the one before it ends, so the
 * marker reads as one pen stroke. About 22 ms a letter, the whole run in at most 900 ms.
 */
function strokes(segs: { t: string; hl: boolean }[]): { at: number; d: number }[] {
  const total = segs.reduce((n, s) => n + (s.hl ? s.t.length : 0), 0);
  const per = Math.min(22, 900 / Math.max(1, total));
  let at = 0;
  return segs.map((s) => {
    const d = s.hl ? Math.round(s.t.length * per) : 0;
    const out = { at: Math.round(at), d };
    if (s.hl) at += s.t.length * per;
    return out;
  });
}

export function Marked({ text, hl, spoken, cls = 'txt' }: { text: string; hl: [number, number] | null; spoken: [number, number] | null; cls?: string }) {
  const segs = segments(text, hl, spoken);
  const timing = strokes(segs);
  return (
    <p class={cls}>
      {segs.map((s, i) =>
        !s.hl && !s.spk ? (
          s.t
        ) : (
          <span key={i} class={`${s.hl ? `hlw${s.edge ? ` h-${s.edge}` : ''}` : ''}${s.spk ? ' spk' : ''}`} style={s.hl ? `--ha:${timing[i]?.at ?? 0}ms;--hd:${timing[i]?.d ?? 340}ms` : undefined}>
            {s.t}
          </span>
        ),
      )}
    </p>
  );
}

/** Who is speaking: the assistant's avatar and name over everything it says. */
export interface Who {
  name: string;
  logo: string | null;
}

/**
 * Hidden from screen readers: the turn is already labelled, and the live region already names the source. The name
 * shows on a chat's first reply only; after that the face alone says who is speaking, as the header names it too.
 */
export function Byline({ who, named = true }: { who: Who; named?: boolean }) {
  return (
    <p class={`by${named ? '' : ' face'}`} aria-hidden="true">
      <span class="av">{who.logo ? <img src={who.logo} alt="" /> : who.name.charAt(0).toUpperCase()}</span>
      {named && who.name}
    </p>
  );
}

/**
 * A needle stitching a line while the documents are searched. The label moves on with time so a slow
 * search still feels alive; it is hidden from screen readers, which heard "Looking through our documents" once.
 */
export function Stitching({ start, scope }: { start: number; scope: string }) {
  const [, tick] = useState(0);
  const still = reducedMotion();
  const ms = still ? 900 : Date.now() - start;
  useEffect(() => {
    if (still || ms >= 2400) return;
    const t = setTimeout(() => tick((n) => n + 1), (ms < 900 ? 900 : 2400) - ms);
    return () => clearTimeout(t);
  });
  return (
    <div class="stitching">
      <svg width="90" height="24" viewBox="0 0 90 24" aria-hidden="true">
        <path class="thread" d="M2 12H88" stroke-dasharray="1 3" />
        {Array.from({ length: 6 }, (_, i) => (
          <line key={i} class="d" style={`--i:${i}`} x1={4 + i * 15} y1="12" x2={13 + i * 15} y2="12" />
        ))}
        <g class="nx">
          <g class="ny">
            <path class="needle" d="M0 10.7 15.5 11.5Q18.5 12 15.5 12.5L0 13.3Q-1.4 12 0 10.7Z" />
            <ellipse class="eye" cx="3" cy="12" rx="1.7" ry=".5" />
          </g>
        </g>
      </svg>
      <span aria-hidden="true">{waitLabel(ms, scope)}</span>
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

/**
 * The passage under a contact card, shown only while it is read aloud: its numbers and addresses are already the
 * rows above, and the source chip opens the document at that passage, highlighted.
 */
function Passage({ card, spoken }: { card: AnswerCard; spoken: [number, number] | null }) {
  if (!spoken) return null;
  return (
    <div class="psg">
      <Marked text={card.text} hl={card.highlight} spoken={spoken} />
    </div>
  );
}

function shift(r: [number, number] | null, by: number): [number, number] | null {
  return r ? [r[0] - by, r[1] - by] : null;
}

export function Body({ card, spoken }: { card: AnswerCard; spoken: [number, number] | null }) {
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
        <ContactBody c={card.contact} />
        <Passage card={card} spoken={spoken} />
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

/**
 * Where the card came from, as a citation; a button when the source can be opened. "From <title>" stays in the
 * card's text, and the button's name is "Open source: From <title> · p. 3", so it still contains what is seen.
 */
function SourceChip({ card, onOpen }: { card: AnswerCard; onOpen(): void }) {
  const src = sourceLabel(card.source);
  const open = openLabel(card);
  const inner = (
    <>
      {open && <span class="sr">{open}: </span>}
      <span class="dot" style={{ background: swatchBackground(card.source.category?.swatch ?? 'linen') }} aria-hidden="true" />
      <span class="where">
        <span class="wt">
          From <b>{src.title}</b>
        </span>
        {src.rest && <span class="wp">{`\u00a0· ${src.rest}`}</span>}
      </span>
      {open && <Icon name={card.source.viewerToken ? 'chev' : 'ext'} size={13} />}
    </>
  );
  return open ? (
    <button type="button" class="sc" title={open} onClick={onOpen}>
      {inner}
    </button>
  ) : (
    <span class="sc">{inner}</span>
  );
}

/** Was this answer helpful: two quiet thumbs at the end of the card's action row, named as a group. */
export interface Thumbs {
  value: 1 | -1 | 0;
  set(v: 1 | -1): void;
}

/**
 * One answer: its body, then one foot row. The source is the card's signature on the left; copy, read aloud, save and
 * the thumbs sit on the right as quiet icons. On a narrow card the source keeps a line of its own and the icons share
 * the line under it, so an answer never carries more than two rows of controls.
 */
function CardView(p: {
  card: AnswerCard;
  i: number;
  active: boolean;
  alt: boolean;
  spoken: [number, number] | null;
  speaking: boolean;
  /** Read aloud only with voices on the visitor's own device. */
  localOnly?: boolean;
  saved: boolean;
  thumbs: Thumbs | null;
  onCopy(): void;
  onSpeak(): void;
  onSave(): void;
  onOpen(): void;
}) {
  const { card, thumbs } = p;
  const [copied, setCopied] = useState(false);
  return (
    // Focusable by a tap (not by Tab), so on a touch screen tapping an older answer brings back its actions.
    <section class={`card${p.active ? ' active' : ''}${p.alt ? ' alt' : ''}`} style={`--i:${p.i}`} tabIndex={-1} aria-label={`${kindLabel(card)} from ${sourceLabel(card.source).title}`}>
      <div class="bd">
        <p class="kind">{kindLabel(card)}</p>
        <Body card={card} spoken={p.speaking ? p.spoken : null} />
      </div>
      <div class="cf">
        <SourceChip card={card} onOpen={p.onOpen} />
        {/* On an older answer the actions step back: a quiet tag beside the source says it is saved (the bookmark says it to screen readers). */}
        {p.saved && (
          <span class="svd" aria-hidden="true">
            <Icon name="saved" size={12} /> Saved
          </span>
        )}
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
          {thumbs && (
            <div class="fb" role="group" aria-label="Was this answer helpful?" title="Helpful?">
              <button type="button" class="ib" aria-pressed={thumbs.value === 1} aria-label="Yes, helpful" title="Helpful" onClick={() => thumbs.set(1)}>
                <Icon name="up1" size={15} />
              </button>
              <button type="button" class="ib" aria-pressed={thumbs.value === -1} aria-label="No, not helpful" title="Not helpful" onClick={() => thumbs.set(-1)}>
                <Icon name="down1" size={15} />
              </button>
            </div>
          )}
        </div>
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

/** who and first: the assistant's face, and its name on a chat's first reply. localOnly: read aloud only with voices on
 *  the visitor's device. handoffLabel: the button on a reply that says the assistant is paused or taking messages.
 *  personLabel: the way to a person on a reply, which leaves a question instead while the assistant is not answering. */
export function TurnView({
  turn,
  who,
  first,
  speaking,
  savedIds,
  contact,
  on,
  localOnly = false,
  handoffLabel = 'Leave your question',
  personLabel = 'Talk to a person',
}: {
  turn: Turn;
  who: Who;
  first: boolean;
  speaking: Speaking | null;
  savedIds: Set<string>;
  contact: boolean;
  on: TurnActions;
  localOnly?: boolean;
  handoffLabel?: string;
  personLabel?: string;
}) {
  const [more, setMore] = useState(false);
  // Only an answer that arrives while this view is open animates in; one restored or revisited is simply there.
  const [fresh] = useState(turn.status === 'loading');
  const res = turn.res;
  const cards = res?.cards ?? [];
  // Paused, or the plan's answers are used up: say so plainly, and always offer to pass the question on.
  const notAnswering = saysNotAnswering(res);
  const summary = (res as { summary?: Summary } | null)?.summary ?? null;
  // A correction worth offering, not just the same words in another form.
  const dym = res?.didYouMean && !sameWords(res.didYouMean, turn.q) ? res.didYouMean : null;
  // A summary that cites later cards shows them too.
  const shown = more || summary?.citations.some((n) => n > 1) ? cards : cards.slice(0, 1);
  return (
    <article class={`turn${fresh ? ' fresh' : ''}`} id={`t-${turn.id}`} aria-label={`Question: ${turn.q}`}>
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
      <Byline who={who} named={first} />
      {turn.status === 'loading' && <Stitching start={turn.at} scope={turn.category?.name ?? 'the documents'} />}
      {turn.status === 'error' && (
        <div class="none" role="alert">
          <p class="nh">
            <Icon name="warn" size={18} />
            {turn.error}
          </p>
          <div class="row">
            <button type="button" class="btn pri" onClick={() => on.retry(turn)}>
              <Icon name="restart" size={15} /> Try again
            </button>
          </div>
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
            // The common questions it still answers follow in the row under the card.
            <div class="none">
              <h3 class="nh">
                <Icon name="spool" size={20} />
                {noticeHeading(res.availability === 'paused' ? 'paused' : 'limited', res.suggestions.length > 0)}
              </h3>
              <p>{res.message}</p>
              <div class="row">
                <button type="button" class="btn pri" onClick={() => on.handoff(turn)}>
                  <Icon name="person" size={16} /> {handoffLabel}
                </button>
              </div>
            </div>
          ) : res.confidence === 'none' ? (
            <div class="none">
              <h3 class="nh">
                <Icon name="spool" size={20} />I could not find that in our documents
              </h3>
              <p>I only answer from what is written there, so I would rather not guess.</p>
              <div class="row">
                {dym && (
                  <button type="button" class="btn gh" onClick={() => on.ask(dym, 'suggestion')}>
                    Did you mean “{dym}”?
                  </button>
                )}
                {contact && (
                  <button type="button" class="btn pri" onClick={() => on.handoff(turn)}>
                    <Icon name="person" size={16} /> {personLabel}
                  </button>
                )}
                <button type="button" class="btn gh" onClick={() => on.rephrase(turn)}>
                  Rephrase
                </button>
              </div>
            </div>
          ) : (
            <>
              {dym && (
                <p class="msg">
                  Showing answers for <b>{dym}</b>
                </p>
              )}
              {/* "Here is what I found." says nothing the card does not: an answer that is a card opens with the card. */}
              {res.message && res.confidence !== 'partial' && <p class="msg">{res.message}</p>}
              {summary && <SummaryView s={summary} cards={cards} />}
              {shown.map((card, i) => (
                <CardView
                  key={`${card.id}-${i}`}
                  card={card}
                  i={i}
                  active={i === 0}
                  alt={i > 0}
                  spoken={speaking?.turnId === turn.id && speaking.card === i ? speaking.range : null}
                  speaking={speaking?.turnId === turn.id && speaking.card === i}
                  localOnly={localOnly}
                  saved={savedIds.has(card.id)}
                  thumbs={i === 0 ? { value: turn.fb, set: (v) => on.feedback(turn, v) } : null}
                  onCopy={() => on.copy(card)}
                  onSpeak={() => on.speak(turn, i)}
                  onSave={() => on.save(turn, card)}
                  onOpen={() => on.open(card)}
                />
              ))}
              {cards.length > shown.length && (
                <button type="button" class="lnk also" onClick={() => setMore(true)}>
                  Also found in {cards.length - 1} more {cards.length === 2 ? 'place' : 'places'}
                  <Icon name="chev" size={14} />
                </button>
              )}
              {turn.fb === 1 && (
                <p class="thanks">
                  <Icon name="check" size={14} /> Thank you!
                </p>
              )}
              {turn.fb === -1 && (
                <div class="sorry">
                  <span>Sorry about that.</span>
                  {contact && (
                    <button type="button" class="lnk" onClick={() => on.handoff(turn)}>
                      {personLabel}
                    </button>
                  )}
                  <button type="button" class="lnk" onClick={() => on.rephrase(turn)}>
                    Rephrase my question
                  </button>
                </div>
              )}
            </>
          )}
          {res.suggestions.length > 0 && (
            <div class="more" role="group" aria-label={notAnswering ? 'Common questions' : 'Related questions'}>
              <p class="lbl" aria-hidden="true">
                {notAnswering ? 'Common questions' : 'Related'}
              </p>
              {res.suggestions.slice(0, 3).map((s) => (
                <button key={s} type="button" class="chip" onClick={() => on.ask(s, 'suggestion')}>
                  {s}
                  <Icon name="next" size={14} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  );
}
