'use client';
import { PATTERNS, PRODUCT_NAME, type Appearance, type Corners, type FontChoice, type HeaderStyle, type LauncherStyle, type Pattern } from '@sutra/shared';
import { useId } from 'react';
import { patternStyle, widgetVars } from '@/components/dashboard/appearance-preview';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/field';
import { Segmented } from '@/components/ui/overlay';

/** The "Style" card: the touches beyond colour. Every option starts at the original look, so nothing changes until the owner picks one. */

const LAUNCHERS: { id: LauncherStyle; label: string }[] = [
  { id: 'round', label: 'Round' },
  { id: 'pill', label: 'Pill with words' },
  { id: 'avatar', label: 'Logo' },
];

const CORNERS: { id: Corners; label: string }[] = [
  { id: 'soft', label: 'Soft' },
  { id: 'round', label: 'Round' },
  { id: 'square', label: 'Square' },
];

const HEADERS: { id: HeaderStyle; label: string }[] = [
  { id: 'plain', label: 'Plain' },
  { id: 'band', label: 'Colour band' },
];

const FONTS: { id: FontChoice; label: string }[] = [
  { id: 'brand', label: `${PRODUCT_NAME}’s` },
  { id: 'site', label: 'Your website’s' },
  { id: 'system', label: 'System' },
];

const HEADER_HINT: Record<HeaderStyle, string> = {
  plain: 'Your name on the chat’s own background.',
  band: 'A band of your accent colour across the top, with a zig-zag edge.',
};

const FONT_HINT: Record<FontChoice, string> = {
  brand: 'A bookish typeface for headings and a clean, simple one for text.',
  site: 'The font your website already uses, so the chat matches your pages.',
  system: 'Each visitor’s own device font: plain and familiar.',
};

const PATTERN_NAME: Record<Pattern, string> = { weave: 'Weave', bandhani: 'Bandhani', block: 'Block print', ikat: 'Ikat', none: 'None' };

/** The panel prints its pattern almost invisibly; the swatches print it stronger so its shape can be seen. */
const SWATCH_INK = 'color-mix(in srgb, var(--w-text) 32%, transparent)';

function launcherHint(a: Appearance): string {
  if (a.launcher === 'pill') return 'A few words beside the chat icon, so the button is easier to notice.';
  if (a.launcher === 'avatar') return a.logoUrl?.trim() ? 'Your logo, with a small chat badge.' : 'Your logo with a small chat badge, or your first letter until you add a logo below.';
  return 'The round chat button.';
}

/** A labelled set of options with a one-line hint underneath, which screen readers hear with the choice. */
function Choice<T extends string>({ label, value, options, hint, onChange }: { label: string; value: T; options: { id: T; label: string }[]; hint: string; onChange: (v: T) => void }) {
  const hintId = useId();
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="text-xs font-semibold text-muted">{label}</span>
      <Segmented label={label} value={value} onChange={onChange} options={options} describedBy={hintId} />
      <span id={hintId} className="text-xs text-faint">
        {hint}
      </span>
    </div>
  );
}

/** The five patterns as small swatches, printed with the widget's own layers on the chat's background. */
function PatternPicker({ a, onChange }: { a: Appearance; onChange: (p: Partial<Appearance>) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-xs font-semibold text-muted">
        Pattern
      </span>
      <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`} className="flex flex-wrap gap-2" style={widgetVars(a)}>
        {PATTERNS.map((p) => {
          const on = a.pattern === p;
          return (
            <button
              type="button"
              key={p}
              role="radio"
              aria-checked={on}
              onClick={() => onChange({ pattern: p })}
              className={`flex w-[76px] flex-col items-stretch gap-1 rounded-lg border p-1.5 text-center text-2xs font-semibold transition-colors ${on ? 'border-accent bg-accent-soft text-text' : 'border-line text-muted hover:border-line-strong hover:text-text'}`}
            >
              <span aria-hidden="true" className="block h-10 rounded-md" style={{ backgroundColor: 'var(--w-bg)', ...patternStyle(p, SWATCH_INK), boxShadow: 'inset 0 0 0 1px var(--w-line)' }} />
              {PATTERN_NAME[p]}
            </button>
          );
        })}
      </div>
      <span id={`${id}-hint`} className="text-xs text-faint">
        Printed faintly behind the messages, so the words stay easy to read.
      </span>
    </div>
  );
}

export function StyleCard({ a, onChange }: { a: Appearance; onChange: (p: Partial<Appearance>) => void }) {
  return (
    <Card className="p-5">
      <CardHeader title="Style" description="Small touches that make the chat feel like part of your shop. The preview shows each one as you choose it." />
      <div className="mt-4 grid gap-5">
        <div className="grid gap-3">
          <Choice label="Chat button" value={a.launcher} options={LAUNCHERS} hint={launcherHint(a)} onChange={(launcher) => onChange({ launcher })} />
          {a.launcher === 'pill' && (
            <Field label="Words on the button" className="sm:max-w-xs" hint={`${a.launcherLabel.length}/24`} error={a.launcherLabel.trim() ? null : 'Write a few words for the button.'}>
              {(p) => <Input {...p} value={a.launcherLabel} maxLength={24} onChange={(e) => onChange({ launcherLabel: e.target.value })} placeholder="Ask us" />}
            </Field>
          )}
        </div>
        <Field label="Greeting bubble" hint={`Pops up beside the chat button after a few seconds; leave it empty for none. Phones show about the first 60 characters, so put the point first. ${a.nudge.length}/90`}>
          {(p) => <Input {...p} value={a.nudge} maxLength={90} onChange={(e) => onChange({ nudge: e.target.value })} placeholder="Need an outfit for Saturday? Ask me!" />}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Choice label="Corners" value={a.corners} options={CORNERS} hint="Shapes the chat window, messages and buttons together." onChange={(corners) => onChange({ corners })} />
          <Choice label="Header" value={a.header} options={HEADERS} hint={HEADER_HINT[a.header]} onChange={(header) => onChange({ header })} />
        </div>
        <PatternPicker a={a} onChange={onChange} />
        <Choice label="Font" value={a.font} options={FONTS} hint={FONT_HINT[a.font]} onChange={(font) => onChange({ font })} />
      </div>
    </Card>
  );
}
