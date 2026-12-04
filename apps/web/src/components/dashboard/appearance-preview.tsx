'use client';
import { DEFAULT_PRESET, isThemePresetId, THEME_PRESETS, type Appearance, type QuickButton } from '@sutra/shared';
import { ExternalLink, Headset, Mic, Monitor, SendHorizontal, Smartphone, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Segmented } from '@/components/ui/overlay';

/**
 * A faithful stand-in for the widget, drawn with the same colour rules the widget uses (preset + accent,
 * text colours pushed until they reach WCAG AA), so the owner sees changes on every keystroke before saving.
 */

type RGB = [number, number, number];

function hex(h: string): RGB | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = ([r, g, b]: RGB) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
function lum([r, g, b]: RGB): number {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgba = ([r, g, b]: RGB, a: number) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;
function readable(fg: RGB, bg: RGB, target: number): RGB {
  if (contrast(fg, bg) >= target) return fg;
  const toward: RGB = lum(bg) > 0.4 ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(fg, toward, t);
    if (contrast(c, bg) >= target) return c;
  }
  return toward;
}

export function widgetVars(a: Pick<Appearance, 'preset' | 'accent'>): CSSProperties {
  const p = THEME_PRESETS[isThemePresetId(a.preset) ? a.preset : DEFAULT_PRESET];
  const bg = hex(p.bg) ?? [23, 17, 28];
  const surface = hex(p.surface) ?? bg;
  const text = hex(p.text) ?? [244, 237, 225];
  const accent = hex(a.accent) ?? hex(p.accent) ?? [201, 162, 74];
  const dark = lum(bg) < 0.4;
  const accentText: RGB = contrast([26, 18, 8], accent) >= contrast([255, 255, 255], accent) ? [26, 18, 8] : [255, 255, 255];
  return {
    '--w-bg': toHex(bg),
    '--w-surface': toHex(surface),
    '--w-text': toHex(text),
    '--w-muted': toHex(readable(hex(p.muted) ?? mix(text, bg, 0.35), surface, 4.6)),
    '--w-line': p.line,
    '--w-accent': toHex(accent),
    '--w-accent-text': toHex(accentText),
    '--w-accent-strong': toHex(readable(accent, bg, 4.6)),
    '--w-accent-soft': rgba(accent, dark ? 0.14 : 0.1),
    '--w-accent-line': rgba(accent, dark ? 0.45 : 0.42),
    '--w-marker': rgba(accent, dark ? 0.32 : 0.26),
    '--w-shadow': dark ? 'rgba(5,2,8,.6)' : 'rgba(40,25,10,.22)',
    '--w-weave': rgba(text, dark ? 0.025 : 0.035),
  } as CSSProperties;
}

function Logo({ a }: { a: Appearance }) {
  const ok = a.logoUrl && /^https:\/\/|^data:image\//.test(a.logoUrl);
  if (ok) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={a.logoUrl!} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" style={{ boxShadow: '0 0 0 1px var(--w-line)' }} />;
  }
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-display text-base font-semibold" style={{ background: 'var(--w-accent)', color: 'var(--w-accent-text)' }} aria-hidden="true">
      {(a.botName.trim()[0] ?? 'S').toUpperCase()}
    </span>
  );
}

/** The open chat panel. */
export function WidgetMock({ appearance: a, quickButtons, suggestions, className = '', style }: { appearance: Appearance; quickButtons: QuickButton[]; suggestions: string[]; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={`flex flex-col overflow-hidden ${className}`}
      style={{
        ...widgetVars(a),
        background: 'var(--w-bg)',
        backgroundImage: 'repeating-linear-gradient(0deg,var(--w-weave) 0 1px,transparent 1px 4px),repeating-linear-gradient(90deg,var(--w-weave) 0 1px,transparent 1px 4px)',
        color: 'var(--w-text)',
        border: '1px solid var(--w-line)',
        fontSize: 14,
        ...style,
      }}
    >
      <div className="relative flex shrink-0 items-center gap-3 py-3.5 pl-4 pr-3">
        <Logo a={a} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-[17px] font-semibold leading-tight">{a.botName || 'Your assistant'}</p>
          <p className="truncate text-[12px]" style={{ color: 'var(--w-muted)' }}>
            Answers from our own documents
          </p>
        </div>
        <span className="flex h-8 w-8 items-center justify-center rounded-full" aria-hidden="true">
          <X size={17} />
        </span>
        <span aria-hidden="true" className="absolute bottom-0 left-4 right-4" style={{ borderBottom: '1.5px dashed var(--w-accent-line)' }} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 py-4">
        {a.welcome && (
          <p className="max-w-[88%] rounded-[15px] rounded-tl-[5px] px-3.5 py-2.5 text-[13.5px] leading-snug" style={{ background: 'var(--w-surface)', border: '1px solid var(--w-line)' }}>
            {a.welcome}
          </p>
        )}
        {quickButtons.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {quickButtons.map((b) => (
              <span key={b.id} className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold" style={{ background: 'var(--w-accent-soft)', color: 'var(--w-accent-strong)', border: '1px solid var(--w-accent-line)' }}>
                {b.action === 'handoff' && <Headset size={13} aria-hidden="true" />}
                {b.action === 'link' && <ExternalLink size={12} aria-hidden="true" />}
                {b.label || 'Button'}
              </span>
            ))}
          </div>
        )}
        {suggestions.length > 0 && (
          <div>
            <p className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.1em]" style={{ color: 'var(--w-muted)' }}>
              Try asking
            </p>
            <div className="flex flex-wrap gap-2">
              {suggestions.slice(0, 3).map((s, i) => (
                <span key={`${s}-${i}`} className="max-w-full truncate rounded-full px-3 py-1.5 text-[12.5px] font-medium" style={{ background: 'var(--w-surface)', border: '1px solid var(--w-line)' }}>
                  {s}
                </span>
              ))}
            </div>
          </div>
        )}
        <p className="ml-auto max-w-[80%] rounded-[15px] rounded-tr-[5px] px-3.5 py-2 text-[13.5px] font-medium" style={{ background: 'var(--w-accent)', color: 'var(--w-accent-text)' }}>
          How should I store a velvet costume?
        </p>
        <div className="relative rounded-[15px] px-3.5 pb-2.5 pt-3" style={{ background: 'var(--w-surface)', border: '1.5px dashed var(--w-accent-line)' }}>
          <span className="absolute -top-2.5 right-3 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em]" style={{ background: 'var(--w-bg)', color: 'var(--w-muted)', border: '1px solid var(--w-line)' }}>
            Preview example
          </span>
          <p className="text-[13.5px] leading-relaxed">
            Store velvet costumes hanging, never folded,{' '}
            <mark className="rounded-[3px] px-0.5" style={{ background: 'var(--w-marker)', color: 'inherit' }}>
              and give them space so the pile is not crushed
            </mark>
            .
          </p>
          <p className="mt-2 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
            Care Handbook › Caring for velvet · page 1 ·{' '}
            <span className="font-semibold" style={{ color: 'var(--w-accent-strong)' }}>
              Open source
            </span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 px-3 pb-3 pt-1">
        <div className="flex h-11 min-w-0 flex-1 items-center rounded-full px-4 text-[13.5px]" style={{ background: 'var(--w-surface)', border: '1px solid var(--w-line)', color: 'var(--w-muted)' }}>
          <span className="truncate">Ask a question…</span>
        </div>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full" style={{ border: '1px solid var(--w-line)', background: 'var(--w-surface)' }} aria-hidden="true">
          <Mic size={17} />
        </span>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--w-accent)', color: 'var(--w-accent-text)' }} aria-hidden="true">
          <SendHorizontal size={17} />
        </span>
      </div>
    </div>
  );
}

function Launcher({ a }: { a: Appearance }) {
  return (
    <span className="relative flex h-14 w-14 items-center justify-center rounded-full" style={{ ...widgetVars(a), background: 'var(--w-accent)', color: 'var(--w-accent-text)', boxShadow: '0 14px 34px -10px var(--w-shadow)' }} aria-hidden="true">
      <span className="absolute inset-[5px] rounded-full border-[1.5px] border-dashed border-current opacity-35" />
      <X size={22} />
    </span>
  );
}

/** A neutral page skeleton standing in for the owner's website. */
function SiteSkeleton({ narrow }: { narrow: boolean }) {
  const block = 'rounded-md bg-[#1e1626]/10';
  return (
    <div className="absolute inset-0 bg-[#f7f2e9] p-5" aria-hidden="true">
      <div className="flex items-center justify-between">
        <span className={`${block} h-5 w-24`} />
        {!narrow && (
          <span className="flex gap-3">
            <span className={`${block} h-3 w-12`} />
            <span className={`${block} h-3 w-12`} />
            <span className={`${block} h-3 w-12`} />
          </span>
        )}
      </div>
      <div className={`mt-6 grid gap-4 ${narrow ? '' : 'grid-cols-[1.1fr_1fr]'}`}>
        <div className="flex flex-col gap-2.5">
          <span className={`${block} h-6 w-4/5`} />
          <span className={`${block} h-6 w-3/5`} />
          <span className={`${block} mt-2 h-3 w-full`} />
          <span className={`${block} h-3 w-11/12`} />
          <span className={`${block} h-3 w-2/3`} />
          <span className="mt-3 h-8 w-28 rounded-md bg-[#1e1626]/20" />
        </div>
        <span className={`${block} ${narrow ? 'h-32' : 'h-40'}`} />
      </div>
      <div className={`mt-6 grid gap-3 ${narrow ? 'grid-cols-2' : 'grid-cols-4'}`}>
        {Array.from({ length: narrow ? 2 : 4 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <span className={`${block} h-20`} />
            <span className={`${block} h-2.5 w-3/4`} />
            <span className={`${block} h-2.5 w-1/2`} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Scales a fixed-size drawing to the width it is given. */
function Scaled({ width, height, children }: { width: number; height: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, (e?.contentRect.width ?? width) / width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  return (
    <div ref={ref} className="w-full">
      <div className="relative mx-auto overflow-hidden" style={{ width: width * scale, height: height * scale }}>
        <div className="absolute left-0 top-0 origin-top-left" style={{ width, height, transform: `scale(${scale})` }}>
          {children}
        </div>
      </div>
    </div>
  );
}

export function AppearancePreview({ appearance, quickButtons, suggestions }: { appearance: Appearance; quickButtons: QuickButton[]; suggestions: string[] }) {
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  // On a phone the phone preview is the readable one.
  useEffect(() => {
    if (window.matchMedia('(max-width: 640px)').matches) setDevice('phone');
  }, []);
  const left = appearance.position === 'left';
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-xs font-semibold text-muted">Live preview</p>
        <Segmented
          label="Preview device"
          value={device}
          onChange={setDevice}
          options={[
            { id: 'desktop', label: 'Desktop', icon: <Monitor size={13} aria-hidden="true" /> },
            { id: 'phone', label: 'Phone', icon: <Smartphone size={13} aria-hidden="true" /> },
          ]}
        />
      </div>
      {device === 'desktop' ? (
        <Scaled width={860} height={770}>
          <div className="h-full w-full overflow-hidden rounded-2xl border border-line-strong bg-white shadow-[var(--shadow-soft)]">
            <div className="flex h-9 items-center gap-2 border-b border-black/10 bg-[#ece6dc] px-3" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-[#e5484d]/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#f5a524]/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#30a46c]/70" />
              <span className="ml-3 h-5 flex-1 rounded-md bg-white/70 px-2 text-[11px] leading-5 text-[#6b6070]">your-website.in</span>
            </div>
            <div className="relative h-[calc(100%-36px)]">
              <SiteSkeleton narrow={false} />
              <WidgetMock appearance={appearance} quickButtons={quickButtons} suggestions={suggestions} className={`absolute bottom-[92px] w-[360px] rounded-[22px] ${left ? 'left-5' : 'right-5'}`} style={{ height: 600, boxShadow: '0 36px 90px -24px var(--w-shadow), 0 12px 30px -14px var(--w-shadow)' }} />
              <div className={`absolute bottom-5 ${left ? 'left-5' : 'right-5'}`}>
                <Launcher a={appearance} />
              </div>
            </div>
          </div>
        </Scaled>
      ) : (
        <Scaled width={390} height={760}>
          <div className="relative h-full w-full overflow-hidden rounded-[44px] border-[10px] border-[#1b1420] bg-[#1b1420] shadow-[var(--shadow-soft)]">
            <span aria-hidden="true" className="absolute left-1/2 top-2 z-10 h-6 w-28 -translate-x-1/2 rounded-full bg-[#1b1420]" />
            <div className="relative h-full overflow-hidden rounded-[34px]">
              <WidgetMock appearance={appearance} quickButtons={quickButtons} suggestions={suggestions} className="absolute inset-0 border-0 pt-7" />
            </div>
          </div>
        </Scaled>
      )}
      <p className="mt-3 text-xs text-faint">On phones the chat opens full screen. The answer card above is an example; real answers come from your documents.</p>
    </div>
  );
}
