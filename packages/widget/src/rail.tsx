import { swatchBackground, type CategoryRef, type QuickButton } from '@sutra/shared';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Chat } from './chats';
import { Icon } from './icons';
import { timeAgo } from './util';

export interface RailProps {
  name: string;
  logo: string | null;
  chats: Chat[];
  chatId: string;
  categories: CategoryRef[];
  category: CategoryRef | null;
  quick: QuickButton[];
  savedCount: number;
  contact: boolean;
  /** "Leave your question" while the assistant is paused or taking messages. */
  personLabel?: string;
  scale: number;
  /** Where "Made with Sutra" leads, when the page asked for the credit. */
  credit: string | null;
  /** In the drawer, a close button joins the brand row. */
  onClose: (() => void) | null;
  /** null while the assistant is paused: a new chat would only be the same form again. */
  onNew: (() => void) | null;
  onOpen(c: Chat): void;
  onDelete(c: Chat): void;
  onClear(): void;
  onCategory(c: CategoryRef | null): void;
  onQuick(b: QuickButton): void;
  onSaved(): void;
  onHandoff(): void;
  onScale(d: number): void;
}

/**
 * The full-page chat's left rail: the brand, a new chat, the chats kept on this device, the topics (collections) and the
 * owner's quick links, with saved answers, a person and the text size at its foot.
 */
export function Rail(p: RailProps) {
  // "Clear all" asks inline first: a confirm() box would leave the page's own look and the widget's focus.
  const [asking, setAsking] = useState(false);
  const fresh = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const clear = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // The question starts on its safe answer, so a second Enter on "Clear all" keeps the chats.
  useEffect(() => {
    if (asking) keep.current?.focus({ preventScroll: true });
  }, [asking]);
  return (
    <nav class="rail" aria-label="Chats" ref={nav} tabIndex={-1}>
      <div class="rb">
        <div class="avatar" aria-hidden="true">
          {p.logo ? <img src={p.logo} alt="" /> : p.name.charAt(0).toUpperCase()}
        </div>
        <p class="rb-t">
          <b>{p.name}</b>
        </p>
        {p.onClose && (
          <button type="button" class="ib" aria-label="Close chats" title="Close" onClick={p.onClose}>
            <Icon name="x" size={20} />
          </button>
        )}
      </div>
      {p.onNew && (
        <button type="button" class="btn gh nc" ref={fresh} onClick={p.onNew}>
          <Icon name="plus" size={17} /> New chat
        </button>
      )}
      <div class="rs">
        <p class="lbl" id="sutra-rc">
          Recent chats
        </p>
        {p.chats.length === 0 ? (
          <p class="rempty">
            <Icon name="ask" size={16} />
            Your chats will appear here.
          </p>
        ) : (
          <ul class="rl" aria-labelledby="sutra-rc">
            {p.chats.map((c) => (
              <li key={c.id} class={c.id === p.chatId ? 'on' : undefined}>
                <button type="button" class="ro" aria-current={c.id === p.chatId ? 'true' : undefined} onClick={() => p.onOpen(c)}>
                  <span class="rt">{c.title}</span>
                  <span class="rw">{timeAgo(c.at)}</span>
                </button>
                <button
                  type="button"
                  class="ib rx"
                  aria-label={`Delete chat: ${c.title}`}
                  title="Delete chat"
                  onClick={() => {
                    p.onDelete(c);
                    // The row goes with it: keep focus in the rail.
                    (fresh.current ?? nav.current)?.focus({ preventScroll: true });
                  }}
                >
                  <Icon name="trash" size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {p.chats.length > 0 &&
          (asking ? (
            <p class="keep" role="group" aria-label="Clear all chats on this device?">
              <span>Clear all chats?</span>
              <button
                key="yes"
                type="button"
                class="lnk dz"
                onClick={() => {
                  setAsking(false);
                  p.onClear();
                  (fresh.current ?? nav.current)?.focus({ preventScroll: true });
                }}
              >
                Yes, clear
              </button>
              <button
                key="keep"
                type="button"
                class="lnk"
                ref={keep}
                onClick={() => {
                  setAsking(false);
                  requestAnimationFrame(() => clear.current?.focus({ preventScroll: true }));
                }}
              >
                Keep them
              </button>
            </p>
          ) : (
            <p class="keep">
              <span>Kept only on this device ·</span>
              <button key="clear" type="button" class="lnk" ref={clear} onClick={() => setAsking(true)}>
                Clear all
              </button>
            </p>
          ))}
        {p.categories.length > 0 && (
          <>
            <p class="lbl" id="sutra-rcat">
              Topics
            </p>
            <div role="group" aria-labelledby="sutra-rcat">
              {p.categories.map((c) => {
                const on = p.category?.id === c.id;
                return (
                  <button key={c.id} type="button" class="rrow" aria-pressed={on} onClick={() => p.onCategory(on ? null : c)}>
                    <span class="dot" style={{ background: swatchBackground(c.swatch) }} aria-hidden="true" />
                    <span class="rt">{c.name}</span>
                    {on && <Icon name="check" size={15} />}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {p.quick.length > 0 && (
          <>
            <p class="lbl" id="sutra-rq">
              Quick links
            </p>
            <div role="group" aria-labelledby="sutra-rq">
              {p.quick.map((b) => (
                <button key={b.id} type="button" class="rrow" onClick={() => p.onQuick(b)}>
                  <Icon name={b.action === 'link' ? 'link' : b.action === 'handoff' ? 'person' : 'ask'} size={16} />
                  <span class="rt">{b.label}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <div class="rf">
        <button type="button" class="rrow" onClick={p.onSaved}>
          <Icon name="save" size={16} />
          <span class="rt">Saved answers{p.savedCount ? ` (${p.savedCount})` : ''}</span>
        </button>
        {p.contact && (
          <button type="button" class="rrow" onClick={p.onHandoff}>
            <Icon name="person" size={16} />
            <span class="rt">{p.personLabel ?? 'Talk to a person'}</span>
          </button>
        )}
        <div class="sizes" role="group" aria-label="Text size">
          <span>Text size</span>
          <button type="button" disabled={p.scale <= 0.9} onClick={() => p.onScale(-0.1)}>
            A−<span class="sr"> smaller text</span>
          </button>
          <button type="button" disabled={p.scale >= 1.3} onClick={() => p.onScale(0.1)}>
            A+<span class="sr"> larger text</span>
          </button>
        </div>
        {p.credit && (
          <a class="credit" href={p.credit} target="_blank" rel="noopener">
            Made with Sutra
          </a>
        )}
      </div>
    </nav>
  );
}

/**
 * The rail under 960 px: a drawer over a scrim. Tab stays inside it, Escape or the scrim closes it, and the
 * caller returns focus to the button that opened it.
 */
export function Drawer({ onClose, children }: { onClose(): void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector<HTMLElement>('.nc')?.focus({ preventScroll: true }), []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = Array.from(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]') ?? []);
    const first = all[0];
    const last = all[all.length - 1];
    const at = (box.current?.getRootNode() as ShadowRoot | Document | undefined)?.activeElement;
    if (e.shiftKey && at === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first?.focus();
    }
  };
  return (
    <>
      <div class="scrim" aria-hidden="true" onClick={onClose} />
      <div class="drawer" role="dialog" aria-modal="true" aria-label="Chats" ref={box} onKeyDown={onKey}>
        {children}
      </div>
    </>
  );
}
