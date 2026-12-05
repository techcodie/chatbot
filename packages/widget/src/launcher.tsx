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
 * with a small chat badge. Open, the round and logo buttons show an X; the pill keeps its shape and
 * says "Close", so the corner does not change shape under the visitor's finger.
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
      {pill && (
        <span class="ll" aria-hidden="true">
          <span class="lw">{p.label}</span>
          <span class="lw lc">Close</span>
        </span>
      )}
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
 * The greeting bubble beside the closed launcher: the assistant's face and name over the owner's words, and up to two
 * questions that open the chat and ask at once. It stays until it is dismissed or the chat opens (on a phone it also
 * steps aside by itself, see the app), so it is a labelled aside rather than a status message.
 */
export function Nudge(p: { text: string; name: string; logo: string | null; chips: string[]; onOpen(): void; onAsk(q: string): void; onDismiss(): void }) {
  return (
    <aside class="nudge" aria-label={`Message from ${p.name}`}>
      <div class="nudge-h">
        <span class="av" aria-hidden="true">
          {p.logo ? <img src={p.logo} alt="" /> : p.name.charAt(0).toUpperCase()}
        </span>
        <b>{p.name}</b>
      </div>
      <button type="button" class="nudge-t" onClick={p.onOpen}>
        <span class="nt">{p.text}</span>
        <span class="sr"> Open the chat.</span>
      </button>
      {p.chips.length > 0 && (
        <div class="nudge-c">
          {p.chips.map((q) => (
            <button key={q} type="button" class="chip" onClick={() => p.onAsk(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
      {/* After the words and the questions, so it is read and reached last; the styles place it top right. */}
      <button type="button" class="ib nudge-x" aria-label="Dismiss" title="Dismiss" onClick={p.onDismiss}>
        <Icon name="x" size={16} />
      </button>
    </aside>
  );
}
