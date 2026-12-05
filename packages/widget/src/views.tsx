import { swatchBackground, type AnswerCard, type CategoryRef, type QuickButton, type WidgetConfig } from '@sutra/shared';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, type Api, type LeadMessage, type SourceData } from './api';
import { Body, Byline, type Who } from './cards';
import { Icon } from './icons';
import type { Lead, SavedAnswer } from './state';
import { safeHttpUrl, sourceLabel, sourceTrouble, timeAgo } from './util';

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Could not reach the assistant. Check your connection and try again.';
}

// ------------------------------------------------------------------------------------ welcome

/** The way back to the team chat, the only place to read the owner's replies: in the welcome, above the thread once a
 *  conversation has started, and over the form while the assistant is paused. */
export function Resume({ unread, onResume }: { unread: boolean; onResume(): void }) {
  return (
    <button type="button" class="resume" onClick={onResume}>
      <span class="ci">
        <Icon name="person" size={18} />
      </span>
      <span>
        <b>{unread ? 'New reply from the team' : 'Your conversation with the team'}</b>
        <span>{unread ? 'Tap to read it' : 'Continue where you left off'}</span>
      </span>
      {unread && <span class="badge inline-badge" aria-hidden="true" />}
    </button>
  );
}

/**
 * While the assistant is taking messages or paused, it says so itself in the card its answers use: under its face and
 * name when it speaks in the thread, under the greeting in the welcome, with the way to leave a question right there.
 */
export function Notice({ who, heading, text, onLeave }: { who?: Who | undefined; heading: string; text: string; onLeave?: (() => void) | undefined }) {
  return (
    <div class="notice">
      {who && <Byline who={who} />}
      <div class="none">
        <h3 class="nh">
          <Icon name="spool" size={20} />
          {heading}
        </h3>
        <p>{text}</p>
        {onLeave && (
          <div class="row">
            <button type="button" class="btn pri" onClick={onLeave}>
              <Icon name="person" size={16} /> Leave your question
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The first screen, shown until the first question, made to fit above the box on a phone: the greeting, the shop's
 * quick links with a way to a person beside them, three questions to start with, the topics as one sideways row of
 * fabric chips, and earlier questions. In the full-page chat it is a centred hero, and the topics and quick links
 * live in the rail beside it (unless the rail is folded into its drawer). Visitors read "topic"; the owner's
 * dashboard calls the same thing a collection. While the assistant is taking messages, its notice sits under the
 * greeting, and the questions to start with are ones it still answers.
 */
export function Welcome(p: {
  config: WidgetConfig;
  name: string;
  logo: string | null;
  hero: boolean;
  rail: boolean;
  chips: string[];
  recent: string[];
  category: CategoryRef | null;
  lead: Lead | null;
  unread: boolean;
  contact: boolean;
  onAsk(q: string, via: 'suggestion' | 'button'): void;
  onCategory(c: CategoryRef | null): void;
  onQuick(b: QuickButton): void;
  onHandoff(): void;
  onResume(): void;
  /** Shown while the assistant is taking messages: the chips below are common questions it still answers. */
  notice?: string | null;
  noticeHeading?: string;
  /** While taking messages: the notice promises the visitor can leave their question, so this button does it. */
  onLeaveQuestion?: () => void;
}) {
  const { config } = p;
  // The header already shows the face in the bubble: the welcome carries it only as the full page's hero.
  const starters = p.hero && p.rail ? p.chips : p.chips.slice(0, 3);
  const quick = p.rail ? [] : config.quickButtons;
  // A way to a person stays in sight, unless one of the owner's quick links already is one, or the notice offers to
  // leave a question.
  const person = !p.rail && p.contact && !p.lead && !p.onLeaveQuestion && !quick.some((b) => b.action === 'handoff');
  const startersEl = starters.length > 0 && (
    <>
      <p class="lbl" id="sutra-try">
        {p.notice ? 'Common questions' : 'Try asking'}
      </p>
      <div class="starters" role="group" aria-labelledby="sutra-try">
        {starters.map((q, i) => (
          <button key={q} type="button" class="starter" style={`--i:${i}`} onClick={() => p.onAsk(q, 'suggestion')}>
            <Icon name="ask" size={16} />
            <span>{q}</span>
            <Icon name="next" size={15} />
          </button>
        ))}
      </div>
    </>
  );
  return (
    <div class={`view welcome${p.hero ? ' hero' : ''}`}>
      <div class="wh">
        {p.hero && (
          <div class="avatar" aria-hidden="true">
            {p.logo ? <img src={p.logo} alt="" /> : p.name.charAt(0).toUpperCase()}
          </div>
        )}
        <p class="greet">{config.appearance.welcome || `Hello! Ask me anything about ${p.name}.`}</p>
        <p class="greet-sub">Every answer shows where it came from.</p>
      </div>
      {p.lead && <Resume unread={p.unread} onResume={p.onResume} />}
      {p.notice && <Notice heading={p.noticeHeading ?? ''} text={p.notice} onLeave={p.onLeaveQuestion} />}
      {p.notice && startersEl}
      {(quick.length > 0 || person) && (
        <div class="qbs" role="group" aria-label="Quick links">
          {quick.map((b) => (
            <button key={b.id} type="button" class="qb" onClick={() => p.onQuick(b)}>
              <Icon name={b.action === 'link' ? 'link' : b.action === 'handoff' ? 'person' : 'ask'} size={15} />
              {b.label}
            </button>
          ))}
          {person && (
            <button type="button" class="qb qp" onClick={p.onHandoff}>
              <Icon name="person" size={15} />
              Talk to a person
            </button>
          )}
        </div>
      )}
      {!p.notice && startersEl}
      {!p.rail && config.categories.length > 0 && (
        <>
          <p class="lbl" id="sutra-cats">
            Ask about one topic
          </p>
          <div class="tops" role="group" aria-labelledby="sutra-cats">
            {config.categories.map((c) => {
              const on = p.category?.id === c.id;
              return (
                <button key={c.id} type="button" class="top" aria-pressed={on} onClick={() => p.onCategory(on ? null : c)}>
                  <span class="dot" style={{ background: swatchBackground(c.swatch) }} aria-hidden="true" />
                  {c.name}
                  {on && <Icon name="check" size={13} />}
                </button>
              );
            })}
          </div>
        </>
      )}
      {!p.rail && p.recent.length > 0 && (
        <>
          <p class="lbl" id="sutra-recent">
            You asked before
          </p>
          <ul class="recent" aria-labelledby="sutra-recent">
            {p.recent.map((q) => (
              <li key={q}>
                <button type="button" onClick={() => p.onAsk(q, 'suggestion')}>
                  <Icon name="clock" size={15} />
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Page and inline modes when the assistant cannot load: a calm state with a way to try again. */
export function Down({ reason, onRetry }: { reason: string; onRetry(): void }) {
  return (
    <div class="down" role="alert">
      <Icon name="spool" size={30} />
      <h3 class="intro">The assistant is not available just now</h3>
      <p>{reason}</p>
      <button type="button" class="btn pri" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------------ source view

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Marks `needle` inside `text`, tolerant of spacing and case. */
function MarkIn({ text, needle }: { text: string; needle: string | null }) {
  if (needle) {
    const words = needle.trim().split(/\s+/).slice(0, 40).map(escapeRe);
    if (words.length) {
      const m = new RegExp(words.join('\\s+'), 'i').exec(text);
      if (m) {
        return (
          <>
            {text.slice(0, m.index)}
            <mark>{m[0]}</mark>
            {text.slice(m.index + m[0].length)}
          </>
        );
      }
    }
  }
  return <>{text}</>;
}

const KIND_NAME: Record<string, string> = { pdf: 'PDF', docx: 'Word document', txt: 'Text file', md: 'Document', html: 'Web page', csv: 'Spreadsheet', xlsx: 'Spreadsheet', url: 'Web page' };

/**
 * The source behind an answer. It opens at once with what the answer card already holds (the document's title, the
 * place in it and the passage, highlighted), then fills in the passages around it from the document. If the
 * document cannot be fetched, the card's passage stays, with one quiet line about the document and a way to retry.
 */
export function SourceView({ api, token, card, pane = false, onBack }: { api: Api; token: string; card: AnswerCard | null; pane?: boolean; onBack(): void }) {
  const [data, setData] = useState<SourceData | null>(null);
  const [err, setErr] = useState<{ text: string; retry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);
  // Try again goes away while the document is fetched again: focus waits on the back button rather than falling to the page.
  const retry = () => {
    back.current?.focus({ preventScroll: true });
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    let live = true;
    setErr(null);
    api.source(token).then(
      (d) => live && setData(d),
      (e) => live && setErr(sourceTrouble(e)),
    );
    return () => {
      live = false;
    };
  }, [token, attempt]);
  // Open at the marked passage: scroll the section list only, never the page around the widget.
  useEffect(() => {
    if (!data) return;
    title.current?.focus({ preventScroll: true });
    const box = list.current;
    const at = box?.querySelector<HTMLElement>('mark') ?? box?.querySelector<HTMLElement>('.sec.target');
    if (!box || !at) return;
    const t = setTimeout(() => {
      const top = at.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 56;
      box.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    }, 40);
    return () => clearTimeout(t);
  }, [data]);
  const doc = data?.document;
  const pageUrl = safeHttpUrl(doc?.url);
  const t = data?.target;
  // Until the document arrives (or when it cannot), the card speaks for it.
  const own = !data && card ? sourceLabel(card.source) : null;
  const ownMark = card?.highlight ? card.text.slice(card.highlight[0], card.highlight[1]) : null;
  return (
    <div class="view sv">
      <div class="sv-top">
        {pane ? (
          <button type="button" class="ib sv-x" ref={back} aria-label="Close source" title="Close" onClick={onBack}>
            <Icon name="x" size={20} />
          </button>
        ) : (
          <button type="button" class="back" ref={back} onClick={onBack}>
            <Icon name="back" size={16} /> Back to the answer
          </button>
        )}
        {data && doc && t && (
          <>
            <h3 class="sv-t" tabIndex={-1} ref={title}>
              {doc.title}
            </h3>
            <p class="sv-m">
              {KIND_NAME[doc.kind] ?? 'Document'}
              {t.page ? ` · page ${t.page}${t.pageEnd && t.pageEnd !== t.page ? `–${t.pageEnd}` : ''}${doc.pageCount ? ` of ${doc.pageCount}` : ''}` : ''} · the passage behind the answer is marked
            </p>
            {(doc.hasOriginal || pageUrl) && (
              <div class="sv-acts">
                {doc.hasOriginal && (
                  <a class="btn gh" href={api.viewerUrl(token)} target="_blank" rel="noopener">
                    <Icon name="doc" size={15} /> View original page
                  </a>
                )}
                {pageUrl && (
                  <a class="btn gh" href={pageUrl} target="_blank" rel="noopener noreferrer">
                    <Icon name="globe" size={15} /> Open the web page
                  </a>
                )}
              </div>
            )}
          </>
        )}
        {own && card && (
          <>
            <h3 class="sv-t">{own.title}</h3>
            <p class="sv-m">
              {own.rest ? `${own.rest} · ` : ''}
              {ownMark ? 'the passage behind the answer is marked' : 'the passage behind the answer'}
            </p>
          </>
        )}
      </div>
      {own && card && (
        <div class="sv-list" aria-busy={!err}>
          <div class="sec target">
            <MarkIn text={card.text} needle={ownMark} />
          </div>
          {/* One live region that stays in place, so the line is read out when its words arrive. */}
          <div class={err ? 'sv-err' : undefined} role="status">
            {err && (
              <>
                <Icon name="info" size={15} />
                <span>{err.text}</span>
                {err.retry && (
                  <button type="button" class="lnk" onClick={retry}>
                    Try again
                  </button>
                )}
              </>
            )}
          </div>
          {!err && (
            <div class="sv-wait">
              <span class="sr">Opening the full document…</span>
              <div class="sk" style={{ width: '92%' }} />
              <div class="sk" style={{ width: '76%' }} />
              <div class="sk" style={{ width: '84%' }} />
            </div>
          )}
        </div>
      )}
      {!data && !card && !err && (
        <div aria-busy="true" aria-label="Opening the source">
          <div class="sk" style={{ width: '62%', height: '20px' }} />
          <div class="sk" style={{ width: '40%' }} />
          <div class="sk" style={{ height: '90px', marginTop: '18px' }} />
          <div class="sk" style={{ height: '60px' }} />
        </div>
      )}
      {!data && !card && err && (
        <div class="note" role="alert">
          <Icon name="info" size={16} />
          <span>{err.text}</span>
          {err.retry && (
            <button type="button" class="lnk" onClick={retry}>
              Try again
            </button>
          )}
        </div>
      )}
      {data && t && (
        <div class="sv-list" ref={list} tabIndex={0} role="region" aria-label="Passages from the document">
          {data.sections.map((s) => (
            <div key={s.chunkId} class={`sec${s.target ? ' target' : ''}`}>
              {(s.heading || s.page) && (
                <h4>
                  {s.heading ?? ''}
                  {s.heading && s.page ? ' · ' : ''}
                  {s.page ? `p. ${s.page}` : ''}
                </h4>
              )}
              {s.target ? <MarkIn text={s.text} needle={t.highlight || t.excerpt} /> : s.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ talk to a person

export interface LeadForm {
  name: string;
  email: string;
  phone: string;
  message: string;
  consent: boolean;
}

/** variant 'question': "Leave your question", while the assistant is paused or taking messages. canGoBack is false
 *  when paused, because there is no chat to go back to. */
export function HandoffView(p: {
  name: string;
  prompt: string;
  message: string;
  onSubmit(f: LeadForm): Promise<void>;
  onBack(): void;
  variant?: 'person' | 'question';
  canGoBack?: boolean;
  /** While paused the form is the whole chat: the assistant's notice opens it, under its face and name. */
  notice?: { who: Who; heading: string; text: string } | null;
  /** False where the form is the home screen (paused): it must not take focus from the host page as it loads. */
  autoFocus?: boolean;
}) {
  const asking = p.variant === 'question';
  const [f, setF] = useState<LeadForm>({ name: '', email: '', phone: '', message: p.message, consent: false });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.autoFocus !== false) first.current?.focus({ preventScroll: true });
  }, []);
  const set = (k: keyof LeadForm) => (e: Event) => {
    const el = e.currentTarget as HTMLInputElement;
    setF((x) => ({ ...x, [k]: k === 'consent' ? el.checked : el.value }));
  };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!f.name.trim()) return setErr('Please tell us your name.');
    if (!f.email.trim() && !f.phone.trim()) return setErr('Leave an email or a phone number so we can reply.');
    if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) return setErr('That email address does not look right.');
    if (!f.consent) return setErr('Please tick the box so we may contact you.');
    if (asking && !f.message.trim()) return setErr('Please write your question.');
    setErr(null);
    setBusy(true);
    try {
      await p.onSubmit(f);
    } catch (x) {
      setErr(errorText(x));
      setBusy(false);
    }
  };
  return (
    <form class="view form" onSubmit={submit} noValidate>
      {p.canGoBack !== false && (
        <button type="button" class="back" onClick={p.onBack}>
          <Icon name="back" size={16} /> Back
        </button>
      )}
      {p.notice && <Notice who={p.notice.who} heading={p.notice.heading} text={p.notice.text} />}
      <h3 class="intro">{asking ? 'Leave your question' : 'Talk to a person'}</h3>
      {!p.notice && <p class="greet-sub">{p.prompt || `Leave your details and someone from ${p.name} will reply here, usually within a day.`}</p>}
      <label for="sutra-n">Your name</label>
      <input id="sutra-n" ref={first} type="text" autoComplete="name" maxLength={80} value={f.name} onInput={set('name')} required />
      <div class="two">
        <div>
          <label for="sutra-e">Email</label>
          <input id="sutra-e" type="email" autoComplete="email" maxLength={200} value={f.email} onInput={set('email')} aria-describedby="sutra-one" />
        </div>
        <div>
          <label for="sutra-p">Phone</label>
          <input id="sutra-p" type="tel" autoComplete="tel" maxLength={30} value={f.phone} onInput={set('phone')} aria-describedby="sutra-one" />
        </div>
      </div>
      <p class="hint" id="sutra-one">
        Email or phone: one is enough.
      </p>
      <label for="sutra-m">{asking ? 'Your question' : 'How can we help?'}</label>
      <textarea id="sutra-m" maxLength={asking ? 500 : 2000} value={f.message} onInput={set('message')} required={asking} />
      <label class="consent">
        <input type="checkbox" checked={f.consent} onChange={set('consent')} />
        <span>You may contact me about this question. My details are used only to reply.</span>
      </label>
      {err && (
        <p class="ferr" role="alert">
          {err}
        </p>
      )}
      <div class="go">
        <button type="submit" class="btn pri wide" disabled={busy}>
          {busy ? 'Sending…' : asking ? 'Send your question' : 'Send to the team'}
        </button>
      </div>
    </form>
  );
}

function useLanding() {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return ref;
}

/** onBack is null while paused: there are no answers to go back to. */
export function PersonView({ lead, messages, onBack, onNew }: { lead: Lead; messages: LeadMessage[]; onBack: (() => void) | null; onNew(): void }) {
  const h = useLanding();
  return (
    <div class="view">
      {onBack && (
        <button type="button" class="back" onClick={onBack}>
          <Icon name="back" size={16} /> Back to answers
        </button>
      )}
      <h3 class="intro" tabIndex={-1} ref={h}>
        You and the team
      </h3>
      <div class="note">
        <Icon name="info" size={16} />
        <span>Thanks, {lead.name.split(' ')[0]}. Replies appear here as soon as someone answers, and we will also contact you directly.</span>
      </div>
      {messages.length === 0 && <p class="empty">Your message has been sent.</p>}
      {messages.map((m) =>
        m.sender === 'owner' ? (
          <div key={m.id} class="pm o">
            <p class="by">
              <span class="av">
                <Icon name="person" size={13} />
              </span>
              The team
            </p>
            <div class="b">{m.body}</div>
            <span class="who">{timeAgo(new Date(m.created_at).getTime())}</span>
          </div>
        ) : (
          <div key={m.id} class="pm v">
            <div class="b">{m.body}</div>
            <span class="who">You · {timeAgo(new Date(m.created_at).getTime())}</span>
          </div>
        ),
      )}
      <button type="button" class="lnk" onClick={onNew}>
        Start a new request
      </button>
    </div>
  );
}

export function SavedView({ saved, onRemove, onBack }: { saved: SavedAnswer[]; onRemove(id: string): void; onBack(): void }) {
  const h = useLanding();
  return (
    <div class="view">
      <button type="button" class="back" onClick={onBack}>
        <Icon name="back" size={16} /> Back
      </button>
      <h3 class="intro" tabIndex={-1} ref={h}>
        Saved answers
      </h3>
      <p class="greet-sub">Kept only in this browser, on this device.</p>
      {saved.length === 0 ? (
        <div class="empty">
          <Icon name="save" size={26} />
          Tap the bookmark on any answer to keep it here.
        </div>
      ) : (
        <ul class="saved">
          {saved.map((s) => (
            <li key={s.id}>
              <p class="sq">{s.q}</p>
              {s.card ? (
                <div class="st sb">
                  <Body card={s.card} spoken={null} />
                </div>
              ) : (
                <p class="st">{s.text}</p>
              )}
              <div class="ss">
                <span>
                  {s.source} · {timeAgo(s.at)}
                </span>
                <button type="button" class="ib" aria-label="Remove saved answer" title="Remove" onClick={() => onRemove(s.id)}>
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ sheets and menu

export function VoiceSheet({ engine, onStart, onCancel }: { engine: 'browser' | 'server'; onStart(): void; onCancel(): void }) {
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => go.current?.focus({ preventScroll: true }), []);
  return (
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sutra-vs">
      <h3 id="sutra-vs">Ask with your voice</h3>
      <p>Tap the microphone, ask your question, then pause. It sends itself after a moment of quiet. Tap the microphone again to stop.</p>
      <p>
        {engine === 'browser'
          ? 'Your browser turns your speech into text. Some browsers, such as Chrome, send the audio to their own speech service to do this.'
          : 'Your speech is turned into text on our own server. The recording is not kept.'}{' '}
        Your browser will now ask to use the microphone.
      </p>
      <div class="row">
        <button type="button" class="btn gh" onClick={onCancel}>
          Not now
        </button>
        <button type="button" class="btn pri" ref={go} onClick={onStart}>
          <Icon name="mic" size={16} /> Start speaking
        </button>
      </div>
    </div>
  );
}

export function DeniedSheet({ onClose }: { onClose(): void }) {
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => ok.current?.focus({ preventScroll: true }), []);
  return (
    <div class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="sutra-ds" aria-describedby="sutra-dd">
      <h3 id="sutra-ds">The microphone is blocked</h3>
      <p id="sutra-dd">To ask by voice, allow the microphone for this website:</p>
      <ol>
        <li>Click the lock or settings icon next to the web address.</li>
        <li>Find Microphone and choose Allow.</li>
        <li>Reload the page, then tap the microphone again.</li>
      </ol>
      <div class="row">
        <button type="button" class="btn pri" ref={ok} onClick={onClose}>
          Type instead
        </button>
      </div>
    </div>
  );
}

export function Menu(p: {
  scale: number;
  onScale(d: number): void;
  savedCount: number;
  canDownload: boolean;
  contact: boolean;
  hasTurns: boolean;
  /** The owner's quick links: in the menu once the welcome that shows them has stepped aside. */
  quick: QuickButton[];
  onQuick(b: QuickButton): void;
  onSaved(): void;
  onDownload(): void;
  onHandoff(): void;
  /** Null while paused: a new chat would only wipe the paused form. */
  onRestart: (() => void) | null;
  menuRef: RefObject<HTMLDivElement>;
  /** "Leave your question" while the assistant is paused or taking messages. */
  handoffLabel?: string;
}) {
  useEffect(() => {
    p.menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const items = Array.from(p.menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
    const root = p.menuRef.current?.getRootNode() as ShadowRoot | Document | undefined;
    const i = items.indexOf((root?.activeElement as HTMLElement) ?? document.body);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[n]?.focus();
  };
  return (
    <div class="menu" role="menu" aria-label="Options" ref={p.menuRef} onKeyDown={onKey}>
      <div class="sizes" role="group" aria-label="Text size">
        <span>Text size</span>
        <button type="button" role="menuitem" disabled={p.scale <= 0.9} onClick={() => p.onScale(-0.1)}>
          A−<span class="sr"> smaller text</span>
        </button>
        <button type="button" role="menuitem" disabled={p.scale >= 1.3} onClick={() => p.onScale(0.1)}>
          A+<span class="sr"> larger text</span>
        </button>
      </div>
      <button type="button" class="mi" role="menuitem" onClick={p.onSaved}>
        <Icon name="save" size={17} /> Saved answers{p.savedCount ? ` (${p.savedCount})` : ''}
      </button>
      <button type="button" class="mi" role="menuitem" disabled={!p.canDownload} onClick={p.onDownload}>
        <Icon name="download" size={17} /> Download conversation (PDF)
      </button>
      {p.contact && (
        <button type="button" class="mi" role="menuitem" onClick={p.onHandoff}>
          <Icon name="person" size={17} /> {p.handoffLabel ?? 'Talk to a person'}
        </button>
      )}
      {p.onRestart && (
        <button type="button" class="mi" role="menuitem" disabled={!p.hasTurns} onClick={p.onRestart}>
          <Icon name="plus" size={17} /> New chat
        </button>
      )}
      {p.hasTurns && p.quick.length > 0 && (
        <div class="mg" role="group" aria-labelledby="sutra-mq">
          <p class="mh" id="sutra-mq">
            Quick links
          </p>
          {p.quick.map((b) => (
            <button key={b.id} type="button" class="mi" role="menuitem" onClick={() => p.onQuick(b)}>
              <Icon name={b.action === 'link' ? 'link' : b.action === 'handoff' ? 'person' : 'ask'} size={17} /> {b.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
