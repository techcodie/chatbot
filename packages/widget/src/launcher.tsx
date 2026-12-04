import type { LauncherStyle } from '@sutra/shared';
import type { RefObject } from 'preact';
import { useState } from 'preact/hooks';
import { Icon } from './icons';

/** What the closed launcher shows: the chat glyph, or for 'avatar' the shop's logo (else its initial). */
function Face({ kind, logo, name }: { kind: LauncherStyle; logo: string | null; name: string }) {
  // A logo that fails to load falls back to the initial rather than an empty circle.
  const [failed, setFailed] = useState<string | null>(null);
  if (kind !== 'avatar') return <Icon name="chat" size={kind === 'pill' ? 22 : 26} />;
  if (logo && logo !== failed) return <img src={logo} alt="" onError={() => setFailed(logo)} />;
  return <b class="li">{name.charAt(0).toUpperCase()}</b>;
}

/**
 * The button that opens the chat: the original round button, a pill with words, or the shop's logo
 * with a small chat badge. Open, all three show the same X.
 */
export function Launcher(p: {
  kind: LauncherStyle;
  label: string;
  name: string;
  logo: string | null;
  open: boolean;
  unread: boolean;
  launcherRef: RefObject<HTMLButtonElement>;
  onClick(): void;
}) {
  const pill = p.kind === 'pill';
  // The pill's own words start its name, so people who steer by voice can say what they see (WCAG 2.5.3).
  const label = p.open ? 'Close chat' : `${pill ? `${p.label}: ` : ''}Open chat with ${p.name}`;
  return (
    <button type="button" ref={p.launcherRef} class={`launcher l-${p.kind}`} aria-label={label} aria-expanded={p.open} aria-controls="sutra-panel" onClick={p.onClick}>
      <span class="glyph chat">
        <Face kind={p.kind} logo={p.logo} name={p.name} />
      </span>
      <span class="glyph x">
        <Icon name="x" size={24} />
      </span>
      {pill && <span class="ll">{p.label}</span>}
      {p.kind === 'avatar' && (
        <span class="lb" aria-hidden="true">
          <Icon name="chat" size={13} />
        </span>
      )}
      {p.unread && !p.open && <span class="badge" aria-hidden="true" />}
    </button>
  );
}

/**
 * The greeting bubble beside the closed launcher. It stays until it is dismissed or the chat opens,
 * so it is a labelled aside rather than a status message; clicking its words opens the chat.
 */
export function Nudge(p: { text: string; name: string; onOpen(): void; onDismiss(): void }) {
  return (
    <aside class="nudge" aria-label={`Message from ${p.name}`}>
      <button type="button" class="nudge-t" onClick={p.onOpen}>
        {p.text}
        <span class="sr"> Open the chat.</span>
      </button>
      <button type="button" class="ib nudge-x" aria-label="Dismiss" title="Dismiss" onClick={p.onDismiss}>
        <Icon name="x" size={16} />
      </button>
    </aside>
  );
}
