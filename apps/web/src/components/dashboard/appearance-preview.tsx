'use client';
import { bandTokens, CORNER_RADII, patternLayers, swatchBackground, SYSTEM_FONT, themeTokens, type Appearance, type Corners, type FontChoice, type Pattern, type QuickButton } from '@sutra/shared';
import { ArrowUp, ArrowUpRight, Ellipsis, MessageSquare, Mic, Monitor, Smartphone, User, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Segmented } from '@/components/ui/overlay';

/**
 * A faithful stand-in for the widget, drawn with the widget's own rules from @sutra/shared: its colour
 * tokens (a fabric or the website's palette, the accent, text pushed until it reaches WCAG AA), the
 * header band's colours, the corner radii, the printed patterns and the font choice. The owner sees
 * each change as it is made, before saving.
 */

type Vars = Record<string, string>;

/** The widget's custom properties renamed --w-*, so they cannot clash with the dashboard's own. */
function renamed(vars: Vars): CSSProperties {
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.replace(/^--/, '--w-'), v])) as CSSProperties;
}

/** The widget's colour tokens, as --w-*. */
export function widgetVars(a: Pick<Appearance, 'preset' | 'accent' | 'palette'>): CSSProperties {
  return renamed(themeTokens(a, null));
}

/** A pattern as background declarations in `ink`, from the same layers the widget prints. */
export function patternStyle(pattern: Pattern, ink: string): CSSProperties {
  const l = patternLayers(pattern, ink);
  return { backgroundImage: l.image, backgroundSize: l.size, backgroundPosition: l.position };
}

/** The radii the widget sets for a corners option; bubbles are a little rounder than cards, as in its stylesheet. */
function radiusVars(corners: Corners): Vars {
  const r = CORNER_RADII[corners] ?? CORNER_RADII.soft;
  return { '--r-panel': r.panel, '--r-card': r.card, '--r-btn': r.btn, '--r-pill': r.pill, '--r-launch': r.launch, '--r-bub': `calc(${r.card} + 2px)` };
}

/**
 * Faces for headings and text. 'brand' is the dashboard's own Fraunces and Manrope and 'system' the
 * device's font. A website's font cannot be loaded here, so for 'site' the dashboard's sans stands in
 * (the caption says so), used for headings and text alike as the widget does.
 */
function fontVars(font: FontChoice): Vars {
  if (font === 'system') return { '--serif': SYSTEM_FONT, '--sans': SYSTEM_FONT };
  if (font === 'site') return { '--serif': 'var(--font-sans)', '--sans': 'var(--font-sans)' };
  return { '--serif': 'var(--font-display)', '--sans': 'var(--font-sans)' };
}

/** Everything the mock draws with, worked out as the widget works it out. */
function lookVars(a: Appearance): CSSProperties {
  const colours = themeTokens(a, null);
  return renamed({ ...colours, ...(a.header === 'band' ? bandTokens(colours) : {}), ...radiusVars(a.corners), ...fontVars(a.font) });
}

/** The widget shows http(s) logos only; anything else gets the first letter of the name. */
function logoOf(a: Appearance): string | null {
  const u = a.logoUrl?.trim();
  return u && /^https?:\/\/\S+$/i.test(u) ? u : null;
}

function initialOf(a: Appearance): string {
  return (a.botName.trim()[0] ?? 'S').toUpperCase();
}

/** The widget's own chat glyph (packages/widget/src/icons.tsx), so the button looks as visitors see it. */
function ChatGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="block shrink-0">
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M8 12h.01M12 12h.01M16 12h.01" strokeWidth={2.6} />
    </svg>
  );
}

// ------------------------------------------------------------------ the open panel

/** The pinking-shears edge under the colour band: the widget's own mask. */
const PINKED = 'conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/12px 100%';

function MockHeader({ a, name }: { a: Appearance; name: string }) {
  const band = a.header === 'band';
  const logo = logoOf(a);
  // The widget's button reset gives its icon buttons the text colour (accent-text on the band), so these inherit it too.
  const button = 'flex h-9 w-9 shrink-0 items-center justify-center';
  return (
    <div className="relative z-[2] flex shrink-0 items-center gap-3 pb-3.5 pl-[18px] pr-3 pt-[15px]" style={band ? { backgroundColor: 'var(--w-accent)', color: 'var(--w-accent-text)', ...patternStyle(a.pattern, 'var(--w-band-ink)') } : undefined}>
      <span
        aria-hidden="true"
        className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden text-[19px] font-semibold leading-none"
        style={{
          borderRadius: 'calc(var(--w-r-btn) + 1px)',
          background: band ? 'var(--w-accent-text)' : 'var(--w-accent)',
          color: band ? 'var(--w-accent)' : 'var(--w-accent-text)',
          fontFamily: 'var(--w-serif)',
          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.18),0 6px 14px -8px var(--w-shadow)',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logo ? <img src={logo} alt="" className="h-full w-full object-cover" /> : initialOf(a)}
        <span className="pointer-events-none absolute inset-[3px] border border-dashed border-current opacity-35" style={{ borderRadius: 'calc(var(--w-r-btn) - 2px)' }} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[17.5px] font-semibold leading-[1.2]" style={{ fontFamily: 'var(--w-serif)' }}>
          {name}
        </p>
        <p className="truncate text-[12px]" style={{ color: band ? 'var(--w-band-sub)' : 'var(--w-muted)' }}>
          Answers from our documents
        </p>
      </div>
      <span aria-hidden="true" className={button}>
        <Ellipsis size={20} />
      </span>
      <span aria-hidden="true" className={button}>
        <X size={20} />
      </span>
      {band ? (
        <span aria-hidden="true" className="absolute inset-x-0 -bottom-[7px] h-2" style={{ background: 'var(--w-accent)', WebkitMask: PINKED, mask: PINKED }} />
      ) : (
        <span aria-hidden="true" className="absolute bottom-0 left-[18px] right-[18px]" style={{ borderBottom: '1.5px dashed var(--w-accent-line)' }} />
      )}
    </div>
  );
}

/** A label above a group, as the widget draws it: small capitals with a dashed rule running on. */
function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <p className="mb-[11px] mt-5 flex items-center gap-2.5 text-[10.5px] font-bold uppercase leading-none tracking-[0.16em]" style={{ color: 'var(--w-muted)' }}>
      {children}
      <span aria-hidden="true" className="flex-1" style={{ borderTop: '1px dashed var(--w-line)' }} />
    </p>
  );
}

function QuickIcon({ action }: { action: QuickButton['action'] }) {
  if (action === 'link') return <ArrowUpRight size={15} aria-hidden="true" className="shrink-0" />;
  if (action === 'handoff') return <User size={15} aria-hidden="true" className="shrink-0" />;
  return <MessageSquare size={15} aria-hidden="true" className="shrink-0" />;
}

/** One question and its answer card, so the bubbles, cards and the accent's text colours can be seen. */
function ExampleTurn() {
  return (
    <div className="mb-5 mt-6">
      <div className="mb-2.5 flex justify-end">
        <p className="max-w-[85%] break-words px-3.5 py-[9px] text-[14px]" style={{ background: 'var(--w-accent-soft)', border: '1px solid var(--w-accent-line)', borderRadius: 'var(--w-r-bub) var(--w-r-bub) calc(var(--w-r-card) / 3) var(--w-r-bub)' }}>
          How should I store a velvet costume?
        </p>
      </div>
      <div className="relative px-[13.5px] pb-[7.5px] pt-[12.5px]" style={{ background: 'var(--w-surface)', border: '1.5px dashed var(--w-accent-line2)', borderRadius: 'var(--w-r-card)' }}>
        <span className="absolute -top-2.5 right-3 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em]" style={{ background: 'var(--w-bg)', color: 'var(--w-muted)', border: '1px solid var(--w-line)' }}>
          Preview example
        </span>
        <p className="mb-[9px] flex items-center gap-[7px] text-[10px] font-bold uppercase leading-none tracking-[0.16em]" style={{ color: 'var(--w-accent-strong)' }}>
          <span aria-hidden="true" className="w-4" style={{ borderTop: '1.5px dashed currentColor' }} />
          Answer
        </p>
        <p className="text-[14.5px] leading-[1.62]">
          Store velvet costumes hanging, never folded,{' '}
          <mark className="rounded-[3px]" style={{ background: 'var(--w-marker)', color: 'inherit' }}>
            and give them space so the pile is not crushed
          </mark>
          .
        </p>
        <div className="mt-[11px] flex items-center gap-2 pt-[9px] text-[12px]" style={{ borderTop: '1px dashed var(--w-line)', color: 'var(--w-muted)' }}>
          <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded" style={{ background: swatchBackground('velvet'), boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.18)' }} />
          <span className="min-w-0 flex-1 truncate">
            From{' '}
            <b className="font-semibold" style={{ color: 'var(--w-text)' }}>
              Care Handbook
            </b>{' '}
            · page 1
          </span>
          <span className="shrink-0 px-2.5 py-1.5 text-[12.5px] leading-none" style={{ border: '1px solid var(--w-accent-line)', color: 'var(--w-accent-strong)', borderRadius: 'calc(var(--w-r-btn) - 2px)', fontWeight: 650 }}>
            Open source
          </span>
        </div>
      </div>
    </div>
  );
}

function MockComposer({ name }: { name: string }) {
  const square = 'flex h-10 w-10 shrink-0 items-center justify-center';
  return (
    <div className="shrink-0 px-3 pb-3 pt-2.5" style={{ background: 'linear-gradient(to bottom,transparent,var(--w-bg) 14px)' }}>
      <div className="flex items-center gap-1.5 py-[5px] pl-[15px] pr-[5px]" style={{ background: 'var(--w-surface)', border: '1px solid var(--w-line)', borderRadius: 'var(--w-r-bub)' }}>
        <span className="min-w-0 flex-1 truncate py-[9px] text-[14.5px] leading-[1.4]" style={{ color: 'var(--w-muted)' }}>
          Ask a question…
        </span>
        {/* In the text colour, as the widget's button reset draws the mic. */}
        <span aria-hidden="true" className={square} style={{ borderRadius: 'calc(var(--w-r-btn) + 1px)' }}>
          <Mic size={18} />
        </span>
        <span aria-hidden="true" className={square} style={{ borderRadius: 'calc(var(--w-r-btn) + 1px)', background: 'var(--w-accent)', color: 'var(--w-accent-text)' }}>
          <ArrowUp size={18} />
        </span>
      </div>
      <p className="mt-2 text-center text-[10.5px] tracking-[0.02em]" style={{ color: 'var(--w-muted)' }}>
        Answers only from {name}’s documents
      </p>
    </div>
  );
}

/**
 * The open chat panel: the welcome as a visitor first sees it, or with `answer` the chat after one
 * question. The widget then hides the suggestions and scrolls the new answer into view, as far as it
 * can; here, when the content is taller than the panel, its top is cut off instead, as if scrolled.
 * Content that fits starts at the top either way.
 */
export function WidgetMock({ appearance: a, quickButtons, suggestions, answer = false, className = '', style }: { appearance: Appearance; quickButtons: QuickButton[]; suggestions: string[]; answer?: boolean; className?: string; style?: CSSProperties }) {
  const name = a.botName.trim() || 'Your assistant';
  const chips = answer ? [] : suggestions.slice(0, 4);
  return (
    <div
      className={`flex flex-col overflow-hidden ${className}`}
      style={{
        ...lookVars(a),
        backgroundColor: 'var(--w-bg)',
        ...patternStyle(a.pattern, 'var(--w-weave)'),
        color: 'var(--w-text)',
        border: '1px solid var(--w-line)',
        borderRadius: 'var(--w-r-panel)',
        fontFamily: 'var(--w-sans)',
        fontSize: 14.5,
        lineHeight: 1.5,
        ...style,
      }}
    >
      <MockHeader a={a} name={name} />
      <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${answer ? 'justify-end' : ''}`}>
        <div className="min-h-full shrink-0 px-[18px] pb-2.5 pt-[18px]">
          <p className="mb-1.5 mt-0.5 text-[23px] font-medium leading-[1.22] tracking-[-0.01em]" style={{ fontFamily: 'var(--w-serif)' }}>
            {a.welcome.trim() || `Hello! Ask me anything about ${name}.`}
          </p>
          <p className="mb-1 text-[13px]" style={{ color: 'var(--w-muted)' }}>
            Answers come only from {name}’s own documents, and each one shows where it came from.
          </p>
          {chips.length > 0 && (
            <>
              <GroupLabel>Try asking</GroupLabel>
              <div className="flex flex-wrap gap-2">
                {chips.map((s, i) => (
                  <span key={`${s}-${i}`} className="max-w-full break-words px-3.5 py-2 text-[13px] leading-[1.35]" style={{ background: 'var(--w-surface)', border: '1px solid var(--w-line)', borderRadius: 'var(--w-r-pill)', fontWeight: 550 }}>
                    {s}
                  </span>
                ))}
              </div>
            </>
          )}
          {quickButtons.length > 0 && (
            <>
              <GroupLabel>Quick links</GroupLabel>
              <div className="flex flex-wrap gap-2">
                {quickButtons.map((b) => (
                  <span
                    key={b.id}
                    className="inline-flex max-w-full items-center gap-[7px] px-[13px] py-2 text-[13px] leading-[1.2]"
                    style={{ background: 'var(--w-accent-soft)', color: 'var(--w-accent-strong)', border: '1px solid var(--w-accent-line)', borderRadius: 'var(--w-r-btn)', fontWeight: 650 }}
                  >
                    <QuickIcon action={b.action} />
                    <span className="min-w-0 break-words">{b.label || 'Button'}</span>
                  </span>
                ))}
              </div>
            </>
          )}
          {answer && <ExampleTurn />}
        </div>
      </div>
      <MockComposer name={name} />
    </div>
  );
}

// ------------------------------------------------------------------ the launcher and the greeting bubble

const LAUNCHER_SHADOW = '0 14px 34px -10px var(--w-shadow),0 2px 6px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.25)';

/** What the closed launcher shows: the chat glyph, or for 'avatar' the logo; like the widget, a logo that fails to load gives way to the first letter. */
function LauncherFace({ a }: { a: Appearance }) {
  const [failed, setFailed] = useState<string | null>(null);
  const logo = logoOf(a);
  if (a.launcher !== 'avatar') return <ChatGlyph size={a.launcher === 'pill' ? 22 : 26} />;
  return (
    <span className="flex h-full w-full items-center justify-center overflow-hidden" style={{ borderRadius: 'inherit' }}>
      {logo && logo !== failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt="" className="h-full w-full object-cover" onError={() => setFailed(logo)} />
      ) : (
        <b className="text-[26px] font-semibold leading-none" style={{ fontFamily: 'var(--w-serif)' }}>
          {initialOf(a)}
        </b>
      )}
    </span>
  );
}

/** The chat button: round, a pill with words, or the logo with a small chat badge. Open, all three show the X (the pill shrinks to a circle). */
function LauncherMock({ a, open }: { a: Appearance; open: boolean }) {
  const pill = a.launcher === 'pill';
  const words = pill && !open;
  const shape = words ? 'h-[52px] grid-cols-[auto_auto] gap-x-2 pl-4 pr-5' : pill ? 'h-[52px] w-[52px]' : 'h-[60px] w-[60px]';
  return (
    <span aria-hidden="true" className={`relative grid shrink-0 place-items-center ${shape}`} style={{ borderRadius: 'var(--w-r-launch)', background: 'var(--w-accent)', color: 'var(--w-accent-text)', boxShadow: LAUNCHER_SHADOW }}>
      {open ? <X size={24} /> : <LauncherFace a={a} />}
      {words && (
        <span className="whitespace-nowrap text-[15px] leading-none" style={{ fontWeight: 650 }}>
          {a.launcherLabel.trim().slice(0, 24) || 'Ask us'}
        </span>
      )}
      <span className="pointer-events-none absolute inset-[5px] border-[1.5px] border-dashed border-current opacity-35" style={{ borderRadius: 'calc(var(--w-r-launch) - 5px)' }} />
      {a.launcher === 'avatar' && !open && (
        <span className="absolute -bottom-[3px] -right-[3px] flex h-[22px] w-[22px] items-center justify-center rounded-full" style={{ background: 'var(--w-accent)', color: 'var(--w-accent-text)', boxShadow: '0 0 0 2px var(--w-surface)' }}>
          <ChatGlyph size={13} />
        </span>
      )}
    </span>
  );
}

/** The greeting bubble; its sharp corner points at the launcher. */
function NudgeMock({ text, left, className = '' }: { text: string; left: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`flex max-w-[260px] items-start ${className}`}
      style={{
        background: 'var(--w-surface)',
        color: 'var(--w-text)',
        border: '1px solid var(--w-line)',
        borderRadius: left ? 'var(--w-r-card) var(--w-r-card) var(--w-r-card) 5px' : 'var(--w-r-card) var(--w-r-card) 5px var(--w-r-card)',
        boxShadow: '0 18px 44px -18px var(--w-shadow),0 4px 14px -8px var(--w-shadow)',
      }}
    >
      <span className="min-w-0 flex-1 break-words pb-3 pl-3.5 pr-0.5 pt-[11px] text-[14px] font-medium leading-[1.45]">{text}</span>
      <span className="mr-1.5 mt-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full" style={{ color: 'var(--w-muted)' }}>
        <X size={16} />
      </span>
    </span>
  );
}

/** The launcher, with the greeting bubble beside it while the chat is closed (above it on a phone), docked as the widget docks them. */
function Dock({ a, open, phone }: { a: Appearance; open: boolean; phone: boolean }) {
  const left = a.position === 'left';
  const nudge = open ? '' : a.nudge.trim().slice(0, 90);
  const flow = phone ? `flex-col-reverse ${left ? 'items-start' : 'items-end'}` : `items-end ${left ? 'flex-row' : 'flex-row-reverse'}`;
  return (
    <div className={`absolute bottom-5 flex gap-3 ${left ? 'left-5' : 'right-5'} ${flow}`} style={{ ...lookVars(a), color: 'var(--w-text)', fontFamily: 'var(--w-sans)', fontSize: 14.5, lineHeight: 1.5 }}>
      <LauncherMock a={a} open={open} />
      {nudge && <NudgeMock text={nudge} left={left} className={phone ? '' : 'mb-1'} />}
    </div>
  );
}

// ------------------------------------------------------------------ the page around it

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
function Scaled({ width, height, children }: { width: number; height: number; children: ReactNode }) {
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

/** What the preview shows: the chat as it opens, the chat after one question, or the page with the chat closed. */
type View = 'welcome' | 'answer' | 'closed';

const VIEWS: { id: View; label: string }[] = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'answer', label: 'An answer' },
  { id: 'closed', label: 'Closed' },
];

/**
 * Which view the preview shows. Each change switches to a view where it can be seen: the launcher's
 * words and the greeting bubble show only while the chat is closed, the suggestions only before the
 * first question, and the rest of the panel in either open view. Compared as drawn (trimmed), so a
 * stray space, or the trimmed copy that comes back after saving, does not switch views.
 */
function useView(a: Appearance, quickButtons: QuickButton[], suggestions: string[]): [View, (v: View) => void] {
  const [view, setView] = useState<View>('welcome');
  const dock = [a.launcher, a.launcherLabel.trim(), a.nudge.trim()].join('\n');
  const chips = suggestions.map((s) => s.trim()).join('\n');
  const panel = [a.pattern, a.header, a.welcome.trim(), ...quickButtons.map((b) => `${b.action} ${b.label.trim()}`)].join('\n');
  const last = useRef({ dock, chips, panel });
  useEffect(() => {
    const was = last.current;
    last.current = { dock, chips, panel };
    const changed = [was.dock !== dock, was.chips !== chips, was.panel !== panel];
    // Several at once is a whole new look (another bot, or the changes discarded): the view stays.
    if (changed.filter(Boolean).length !== 1) return;
    if (changed[0]) setView('closed');
    else if (changed[1]) setView('welcome');
    else setView((v) => (v === 'closed' ? 'welcome' : v));
  }, [dock, chips, panel]);
  return [view, setView];
}

/** The lines under the preview: what it shows, and what it cannot show. */
function captions(a: Appearance, view: View): string[] {
  const lines = [
    view === 'welcome'
      ? 'What visitors see when they open the chat. On phones it fills the screen.'
      : view === 'answer'
        ? 'The chat after one question. The answer is an example; real answers come from your documents.'
        : a.nudge.trim()
          ? 'The greeting bubble pops up a few seconds after a visitor arrives, and stays until they open the chat or close the bubble.'
          : 'Until visitors open the chat, they see only the chat button.',
  ];
  if (a.font === 'site') lines.push('On your website the chat uses your website’s font; the preview shows a stand-in.');
  if (a.follow) lines.push('With “Follow each page’s colours” on, the chat takes the colours of the page it opens on; this is the look it falls back to.');
  return lines;
}

const PANEL_SHADOW = '0 36px 90px -24px var(--w-shadow), 0 12px 30px -14px var(--w-shadow)';

export function AppearancePreview({ appearance, quickButtons, suggestions }: { appearance: Appearance; quickButtons: QuickButton[]; suggestions: string[] }) {
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [view, setView] = useView(appearance, quickButtons, suggestions);
  // On a phone the phone preview is the readable one.
  useEffect(() => {
    if (window.matchMedia('(max-width: 640px)').matches) setDevice('phone');
  }, []);
  const left = appearance.position === 'left';
  const open = view !== 'closed';
  const answer = view === 'answer';
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-muted">Live preview</p>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="What the preview shows" value={view} onChange={setView} options={VIEWS} />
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
              {open && <WidgetMock appearance={appearance} quickButtons={quickButtons} suggestions={suggestions} answer={answer} className={`absolute bottom-[92px] w-[380px] ${left ? 'left-5' : 'right-5'}`} style={{ height: 600, boxShadow: PANEL_SHADOW }} />}
              <Dock a={appearance} open={open} phone={false} />
            </div>
          </div>
        </Scaled>
      ) : (
        <Scaled width={390} height={760}>
          <div className="relative h-full w-full overflow-hidden rounded-[44px] border-[10px] border-[#1b1420] bg-[#1b1420] shadow-[var(--shadow-soft)]">
            <span aria-hidden="true" className="absolute left-1/2 top-2 z-10 h-6 w-28 -translate-x-1/2 rounded-full bg-[#1b1420]" />
            <div className="relative flex h-full flex-col overflow-hidden rounded-[34px] bg-white">
              <div className="flex h-[60px] shrink-0 items-end justify-center border-b border-black/10 bg-[#ece6dc] pb-1.5" aria-hidden="true">
                <span className="h-5 w-40 rounded-md bg-white/70 text-center text-[11px] leading-5 text-[#6b6070]">your-website.in</span>
              </div>
              <div className="relative min-h-0 flex-1">
                {/* On a phone the open chat fills the screen, square-cornered, and the launcher steps aside. */}
                {open ? (
                  <WidgetMock appearance={appearance} quickButtons={quickButtons} suggestions={suggestions} answer={answer} className="absolute inset-0" style={{ border: 0, borderRadius: 0 }} />
                ) : (
                  <>
                    <SiteSkeleton narrow />
                    <Dock a={appearance} open={false} phone />
                  </>
                )}
              </div>
            </div>
          </div>
        </Scaled>
      )}
      <p className="mt-3 text-xs text-faint">{captions(appearance, view).join(' ')}</p>
    </div>
  );
}
