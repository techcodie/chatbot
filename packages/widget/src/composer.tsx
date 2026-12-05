import { swatchBackground, type AskVia, type CategoryRef } from '@sutra/shared';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Api } from './api';
import { Icon } from './icons';
import { matchParts, sameWords } from './util';

export interface VoiceUi {
  phase: 'idle' | 'listening' | 'busy';
  countdown: number | null;
  n: number;
}

/**
 * "All topics": the collections (topics, to visitors) as a small listbox over the box, so they stay in reach once the welcome's
 * swatches have scrolled away. Arrow keys, Home and End move, Enter picks, Escape closes; focus returns to the chip.
 */
function Picker({ items, onPick }: { items: CategoryRef[]; onPick(c: CategoryRef): void }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const chip = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (open) list.current?.focus({ preventScroll: true });
  }, [open]);
  const close = (pick?: CategoryRef) => {
    setOpen(false);
    chip.current?.focus({ preventScroll: true });
    if (pick) onPick(pick);
  };
  const onKey = (e: KeyboardEvent) => {
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
      e.preventDefault();
      setAt((a) => (k === 'Home' ? 0 : k === 'End' ? items.length - 1 : (a + (k === 'ArrowDown' ? 1 : items.length - 1)) % items.length));
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      close(items[at]);
    } else if (k === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (k === 'Tab') setOpen(false);
  };
  return (
    <span class="pickw">
      <button
        type="button"
        ref={chip}
        class="ctxc pick"
        aria-haspopup="listbox"
        aria-expanded={open}
        // While open, a press on the chip closes the list rather than blurring it and opening it again.
        onMouseDown={(e) => open && e.preventDefault()}
        onClick={() => {
          setAt(0);
          setOpen(!open);
        }}
      >
        <Icon name="search" size={13} />
        <span>All topics</span>
        <Icon name="chev" size={13} />
      </button>
      {open && (
        <ul class="pop" role="listbox" tabIndex={-1} ref={list} aria-label="Ask about one topic" aria-activedescendant={`sutra-c${at}`} onKeyDown={onKey} onBlur={() => setOpen(false)}>
          {items.map((c, i) => (
            <li key={c.id} id={`sutra-c${i}`} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => close(c)}>
              <span class="dot" style={{ background: swatchBackground(c.swatch) }} aria-hidden="true" />
              {c.name}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

// A sine thread, two periods wider than the window so it can flow left without a seam.
const WAVE = `M0 13q9-11 18 0${'t18 0'.repeat(8)}`;
const WAVE2 = `M-9 13q9 7 18 0${'t18 0'.repeat(8)}`;

export function Composer(p: {
  api: Api;
  value: string;
  onValue(v: string): void;
  onSend(text: string, via: AskVia): void;
  onUserType(): void;
  placeholder: string;
  category: CategoryRef | null;
  onClearCategory(): void;
  /** Collections offered by the picker chip (none while the welcome's swatches are on screen, or one is chosen). */
  categories: CategoryRef[];
  onCategory(c: CategoryRef): void;
  follow: string | null;
  onClearFollow(): void;
  voice: VoiceUi;
  mic: { available: boolean; title: string };
  onMic(): void;
  inputRef: RefObject<HTMLInputElement>;
  micRef: RefObject<HTMLButtonElement>;
  levelRef: RefObject<HTMLDivElement>;
  footer: string;
  /** Set while the visitor has scrolled well above the latest answer. */
  onJump: (() => void) | null;
  /** A way to a person beside the topics, once the welcome (which shows one) has stepped aside. */
  onPerson: (() => void) | null;
  /** "Leave your question" while the assistant is paused or taking messages. */
  personLabel?: string;
  /** A short note ("Saved on this device"), drawn just above the box and whatever its context row holds. */
  toast: ComponentChildren;
}) {
  const [items, setItems] = useState<string[]>([]);
  const [dym, setDym] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [openList, setOpenList] = useState(false);
  const typed = useRef(false);
  const listening = p.voice.phase !== 'idle';

  // Type-ahead: known questions as the visitor types (never for voice captions or the typewriter).
  useEffect(() => {
    const q = p.value.trim();
    if (!typed.current || q.length < 3 || listening) {
      setItems([]);
      setDym(null);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      p.api.suggest(q, ctl.signal).then(
        (r) => {
          const lower = q.toLowerCase();
          setItems(r.items.filter((x) => x.toLowerCase() !== lower).slice(0, 5));
          setDym(r.didYouMean && !sameWords(r.didYouMean, q) ? r.didYouMean : null);
          setActive(-1);
          setOpenList(true);
        },
        () => undefined,
      );
    }, 170);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [p.value, listening]);

  const options = [...(dym ? [{ q: dym, dym: true }] : []), ...items.map((q) => ({ q, dym: false }))];
  const shown = openList && options.length > 0 && !listening;

  const send = (text: string, via: AskVia) => {
    typed.current = false;
    setOpenList(false);
    setItems([]);
    setDym(null);
    p.onSend(text, via);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' && options.length) {
      e.preventDefault();
      setOpenList(true);
      setActive((a) => (a + 1) % options.length);
    } else if (e.key === 'ArrowUp' && options.length) {
      e.preventDefault();
      setActive((a) => (a <= 0 ? options.length - 1 : a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = shown && active >= 0 ? options[active] : null;
      if (pick) send(pick.q, 'suggestion');
      else if (p.value.trim()) send(p.value, 'text');
    } else if (e.key === 'Escape' && shown) {
      e.stopPropagation();
      setOpenList(false);
    }
  };

  const status =
    p.voice.phase === 'busy'
      ? 'Turning your words into text…'
      : p.voice.countdown
        ? 'Sending in a moment… tap the mic to stop and edit'
        : p.value
          ? 'Listening…'
          : 'Listening… ask your question';

  const ctx = !!(p.category || p.follow || p.categories.length > 0 || p.onPerson);
  const jump = !!p.onJump && !shown;
  return (
    <div class={`composer${ctx && jump ? ' jump-row' : ''}`}>
      {p.toast}
      {jump && (
        <button type="button" class="jump" aria-label="Jump to the latest answer" title="Latest answer" onClick={() => p.onJump?.()}>
          <Icon name="down" size={18} />
        </button>
      )}
      {shown && (
        <ul class="ta" role="listbox" id="sutra-ta" aria-label="Suggested questions">
          {options.map((o, i) => (
            <li
              key={o.q}
              id={`sutra-o${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => send(o.q, 'suggestion')}
            >
              <Icon name={o.dym ? 'follow' : 'search'} size={15} />
              {o.dym ? (
                <span class="dym">
                  Did you mean <b>{o.q}</b>?
                </span>
              ) : (
                <span>
                  {matchParts(o.q, p.value).map((m, k) => (m.typed ? m.t : <b key={k}>{m.t}</b>))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {ctx && (
        <div class={`ctx${p.follow || p.category ? ' one' : ''}`}>
          {p.categories.length > 0 && !listening && <Picker items={p.categories} onPick={p.onCategory} />}
          {p.onPerson && !listening && (
            <button type="button" class="ctxc pp" onClick={p.onPerson}>
              <Icon name="person" size={13} />
              <span>{p.personLabel ?? 'Talk to a person'}</span>
            </button>
          )}
          {p.follow && (
            <span class="ctxc">
              <Icon name="follow" size={13} />
              <span>
                Following up on: <b>{p.follow}</b>
              </span>
              <button type="button" aria-label="Ask as a new question instead" title="Ask as a new question" onClick={p.onClearFollow}>
                <Icon name="x" size={13} />
              </button>
            </span>
          )}
          {p.category && (
            <span class="ctxc">
              <span class="dot" style={{ background: swatchBackground(p.category.swatch), width: '12px', height: '12px' }} aria-hidden="true" />
              <span>
                Searching <b>{p.category.name}</b>
              </span>
              <button type="button" aria-label={`Stop searching only ${p.category.name}`} title="Search everything" onClick={p.onClearCategory}>
                <Icon name="x" size={13} />
              </button>
            </span>
          )}
        </div>
      )}
      {listening && (
        <div class="vbar">
          <div class="wave" aria-hidden="true">
            <div class="amp" ref={p.levelRef}>
              <svg width="160" height="26" viewBox="0 0 160 26">
                <path class="b" d={WAVE2} />
                <path d={WAVE} />
              </svg>
            </div>
          </div>
          <span>{status}</span>
        </div>
      )}
      <div class="field">
        <input
          ref={p.inputRef}
          class="inp"
          type="text"
          role="combobox"
          aria-expanded={shown}
          aria-controls={shown ? 'sutra-ta' : undefined}
          aria-autocomplete="list"
          aria-activedescendant={shown && active >= 0 ? `sutra-o${active}` : undefined}
          aria-label="Your question"
          placeholder={listening ? 'Speak now' : p.placeholder}
          maxLength={500}
          autoComplete="off"
          enterKeyHint="send"
          value={p.value}
          onInput={(e) => {
            typed.current = true;
            p.onUserType();
            p.onValue((e.currentTarget as HTMLInputElement).value);
          }}
          onKeyDown={onKey}
          onBlur={() => setOpenList(false)}
          onFocus={() => options.length && setOpenList(true)}
        />
        {p.mic.available && (
          <button
            type="button"
            ref={p.micRef}
            class={`mic${listening ? ' on' : ''}`}
            aria-label={listening ? 'Stop listening' : 'Ask by voice'}
            aria-pressed={listening}
            title={p.mic.title}
            disabled={p.voice.phase === 'busy'}
            onClick={p.onMic}
          >
            {p.voice.phase === 'listening' && <span class="halo" aria-hidden="true" />}
            {p.voice.countdown && (
              <span class="ring" key={p.voice.n} style={`--d:${p.voice.countdown}ms`} aria-hidden="true">
                {Array.from({ length: 12 }, (_, k) => (
                  <i key={k} style={`--k:${k}`} />
                ))}
              </span>
            )}
            <Icon name={listening ? 'stop' : 'mic'} size={18} />
          </button>
        )}
        <button type="button" class="send" aria-label="Send question" title="Send" disabled={!p.value.trim() || p.voice.phase === 'busy'} onClick={() => send(p.value, listening ? 'voice' : 'text')}>
          <Icon name="up" size={18} />
        </button>
      </div>
      <p class="foot">{p.footer}</p>
    </div>
  );
}

export function PersonComposer({ onSend }: { onSend(text: string): Promise<void> }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    const t = v.trim();
    if (!t || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onSend(t);
      setV('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="composer">
      {err && (
        <p class="ferr" role="alert">
          {err}
        </p>
      )}
      <div class="field">
        <input
          class="inp"
          type="text"
          aria-label="Message to the team"
          placeholder="Write to the team…"
          maxLength={2000}
          value={v}
          onInput={(e) => setV((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.isComposing) {
              e.preventDefault();
              void go();
            }
          }}
        />
        <button type="button" class="send" aria-label="Send message" title="Send" disabled={!v.trim() || busy} onClick={() => void go()}>
          <Icon name="up" size={18} />
        </button>
      </div>
    </div>
  );
}
