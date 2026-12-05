'use client';
import { patternLayers, themeTokens, type Appearance, type CategoryRef, type Pattern, type QuickButton } from '@sutra/shared';
import { Monitor, PanelsTopLeft, Smartphone } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Segmented } from '@/components/ui/overlay';
import { frameDocument, previewConfig, type PreviewView } from '@/lib/widget-preview';

/**
 * The live preview on the Appearance page. It is the real widget, the same /widget.js visitors load, running in
 * a frame with the owner's unsaved settings and an example conversation (see lib/widget-preview.ts). Colours,
 * fabric, chat button, corners, background, header band, name and logo restyle it at once, without reloading
 * it; a change to what it offers (the welcome line, questions, quick buttons) loads it again behind the one on
 * show, so nothing flashes.
 */

/** The widget's colour tokens renamed --w-*, so they cannot clash with the dashboard's own (the style tiles use them). */
export function widgetVars(a: Pick<Appearance, 'preset' | 'accent' | 'palette'>): CSSProperties {
  return Object.fromEntries(Object.entries(themeTokens(a, null)).map(([k, v]) => [k.replace(/^--/, '--w-'), v])) as CSSProperties;
}

/** A pattern as background declarations in `ink`, from the same layers the widget prints. */
export function patternStyle(pattern: Pattern, ink: string): CSSProperties {
  const l = patternLayers(pattern, ink);
  return { backgroundImage: l.image, backgroundSize: l.size, backgroundPosition: l.position };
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

/**
 * The desktop browser. With the chat open, the page is drawn at its real size and cut from the left, so the chat
 * reads at the size visitors see it, not shrunk with an 858 px page into a narrow column; with the chat closed the
 * whole page is scaled down to fit, to show where the button and the greeting sit. Either way the frame stays in
 * the same place in the tree, so switching views never reloads it.
 */
function DesktopBrowser({ address, crop, children }: { address: string; crop: boolean; children: ReactNode }) {
  const W = 858;
  const H = 732;
  const ref = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(W + 2);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setAvail(e?.contentRect.width ?? W + 2));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Too narrow to hold the open chat at its real size (the panel and its margin): scale the page as for the closed view.
  const real = crop && avail >= 440;
  const scale = real ? 1 : Math.min(1, (avail - 2) / W);
  const width = Math.min(avail, W * scale + 2);
  return (
    <div ref={ref} className="w-full">
      <div className="mx-auto overflow-hidden rounded-2xl border border-line-strong bg-white shadow-[var(--shadow-soft)]" style={{ width }}>
        <div className="flex h-9 items-center gap-2 border-b border-black/10 bg-[#ece6dc] px-3" aria-hidden="true">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#e5484d]/70" />
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#f5a524]/70" />
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#30a46c]/70" />
          <span className="ml-3 h-5 min-w-0 flex-1 truncate rounded-md bg-white/70 px-2 text-[11px] leading-5 text-[#6b6070]">{address}</span>
        </div>
        <div className="relative overflow-hidden" style={{ height: H * scale }}>
          <div className="absolute right-0 top-0 origin-top-right" style={{ width: W, height: H, transform: scale === 1 ? undefined : `scale(${scale})` }}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

const VIEWS: { id: PreviewView; label: string }[] = [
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
function useView(a: Appearance, quickButtons: QuickButton[], suggestions: string[]): [PreviewView, (v: PreviewView) => void] {
  const [view, setView] = useState<PreviewView>('welcome');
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
function captions(a: Appearance, view: PreviewView, device: 'desktop' | 'phone' | 'page', voice: boolean, suggestions: number): string[] {
  const page = device === 'page';
  const lines = [
    page
      ? view === 'answer'
        ? 'Your chat page, for the link in your bio or the QR code at the counter, after a question and a follow-up. The answers are examples.'
        : 'Your chat page, for the link in your bio or the QR code at the counter. Visitors’ chats are kept beside it, on their own device.'
      : view === 'welcome'
      ? 'The real chat, as visitors see it when they open it. On phones it fills the screen.'
      : view === 'answer'
        ? 'The real chat after a question and a follow-up. The answers are examples; real answers come from your documents. Tap the source to see it open.'
        : a.nudge.trim()
          ? device === 'phone'
            ? 'The greeting bubble pops up a few seconds after a visitor arrives. On a phone it steps aside by itself after 8 seconds, or as soon as they scroll.'
            : 'The greeting bubble pops up a few seconds after a visitor arrives, and stays until they open the chat or close the bubble.'
          : 'Until visitors open the chat, they see only the chat button.',
  ];
  // The widget puts first the suggested questions that share words with the page it is on; the stand-in page has none.
  if (view === 'welcome' && suggestions > 1) lines.push('On your website, the suggested questions that match the page a visitor is on come first; here they keep your order.');
  // The preview gives the widget no microphone, so it never listens, and the mic button stays out of it.
  if (voice && view !== 'closed') lines.push('The mic button for voice questions shows on your website; the preview never listens.');
  if (a.font === 'site') lines.push('On your website the chat uses your website’s font; the preview shows a stand-in.');
  if (a.follow) lines.push('With “Follow each page’s colours” on, the chat takes the colours of the page it opens on; this is the look it falls back to.');
  return lines;
}

/** What the widget's live look is made of: everything window.Sutra.setAppearance can change without a reload. */
function liveLook(a: Appearance): Partial<Appearance> {
  return { ...a, follow: false };
}

interface SutraWindow extends Window {
  Sutra?: { setAppearance(a: Partial<Appearance>): void };
}

/** The widget has drawn its chat button or its panel: the frame can go on show. */
function drawn(frame: HTMLIFrameElement | null): boolean {
  const root = frame?.contentDocument?.querySelector('sutra-widget')?.shadowRoot;
  return !!root?.querySelector('.launcher, .panel');
}

/**
 * The frame on show, and the next one loading behind it. A new document (another view, device or offer) loads
 * hidden and takes over once the widget has drawn itself; the look is passed to whichever frames are up.
 */
function LiveFrame({ doc, look, width, height }: { doc: string; look: Partial<Appearance>; width: number; height: number }) {
  const [frames, setFrames] = useState<{ id: number; doc: string }[]>(() => [{ id: 0, doc }]);
  const [shown, setShown] = useState(0);
  const refs = useRef(new Map<number, HTMLIFrameElement>());
  const lookRef = useRef(look);
  lookRef.current = look;

  // A new document: load it beside the one on show (replacing any still loading).
  useEffect(() => {
    setFrames((fs) => {
      const top = fs.find((f) => f.id === shown) ?? fs[0];
      if (top && top.doc === doc) return fs.length === 1 ? fs : fs.filter((f) => f.id === top.id);
      const id = Math.max(...fs.map((f) => f.id)) + 1;
      return [...(top ? [top] : []), { id, doc }];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const apply = (frame: HTMLIFrameElement | undefined | null) => {
    try {
      (frame?.contentWindow as SutraWindow | null)?.Sutra?.setAppearance(lookRef.current);
    } catch {
      // the frame is going away
    }
  };

  useEffect(() => {
    refs.current.forEach((f) => apply(f));
  }, [look]);

  const onLoad = (id: number) => {
    let tries = 0;
    const settle = () => {
      const frame = refs.current.get(id);
      if (!frame) return;
      if (!drawn(frame) && tries++ < 60) {
        setTimeout(settle, 50);
        return;
      }
      apply(frame);
      setShown(id);
      setFrames((fs) => fs.filter((f) => f.id >= id));
    };
    settle();
  };

  return (
    <div className="relative" style={{ width, height }}>
      {frames.map((f) => {
        const on = f.id === shown;
        return (
          <iframe
            key={f.id}
            ref={(el) => {
              if (el) refs.current.set(f.id, el);
              else refs.current.delete(f.id);
            }}
            title={on ? 'Live preview of your chat' : 'Preview loading'}
            srcDoc={f.doc}
            // No microphone or camera, whatever the dashboard's own policy allows: the preview never listens.
            allow="microphone 'none'; camera 'none'"
            onLoad={() => onLoad(f.id)}
            inert={!on}
            aria-hidden={!on || undefined}
            className="absolute inset-0 block border-0"
            style={{ width, height, opacity: on ? 1 : 0, pointerEvents: on ? 'auto' : 'none', colorScheme: 'normal' }}
          />
        );
      })}
    </div>
  );
}

export interface PreviewProps {
  appearance: Appearance;
  quickButtons: QuickButton[];
  suggestions: string[];
  /** The bot's collections, as the welcome lists them. */
  categories: CategoryRef[];
  /** "Talk to a person" is set up. */
  contact: boolean;
  /** Voice questions are on. */
  voice: boolean;
  /** The bot's website, shown in the stand-in address bar. */
  domain: string | null;
  /** The chat page's slug, for its address in the chat page view. */
  slug: string;
}

export function AppearancePreview({ appearance, quickButtons, suggestions, categories, contact, voice, domain, slug }: PreviewProps) {
  const [device, setDevice] = useState<'desktop' | 'phone' | 'page'>('desktop');
  const [chosen, setView] = useView(appearance, quickButtons, suggestions);
  // The chat page is always open: there it has no closed view, and the welcome stands in for it.
  const page = device === 'page';
  const view: PreviewView = page && chosen === 'closed' ? 'welcome' : chosen;
  const [host, setHost] = useState('');
  useEffect(() => setHost(window.location.host), []);
  // On a phone the phone preview is the readable one.
  useEffect(() => {
    if (window.matchMedia('(max-width: 640px)').matches) setDevice('phone');
  }, []);

  // What the frame is built from. The look itself is passed live; only what the widget reads once
  // (the welcome line, whether there is a greeting at all, the offers) loads a new frame, a moment after typing stops.
  const a = appearance;
  // On a phone the greeting bubble steps aside after 8 s, so there a new greeting loads the frame again to show it.
  const offer = JSON.stringify([a.welcome.trim(), device === 'phone' ? a.nudge.trim() : !!a.nudge.trim(), quickButtons, suggestions, categories, contact, voice]);
  const [settled, setSettled] = useState(offer);
  useEffect(() => {
    if (offer === settled) return;
    const t = setTimeout(() => setSettled(offer), 450);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer]);
  // The website's own colours paint the page behind the chat, so the owner sees it on a page like theirs.
  const site = a.palette ? { bg: a.palette.bg, ink: a.palette.text, accent: a.accent, logo: a.logoUrl?.trim() || null } : null;
  const siteKey = site ? `${site.bg}${site.ink}${site.accent}${site.logo ?? ''}` : '';
  const doc = useMemo(
    () => frameDocument({ config: previewConfig({ appearance: a, quickButtons, suggestions, categories, contact, voice }), view, mode: page ? 'page' : 'bubble', site, now: Date.now() }),
    // Built from the settled offer; the look reaches the frame live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, page, settled, siteKey],
  );
  const look = useMemo(() => liveLook(a), [a]);
  const address = domain?.replace(/^\*\./, '') || 'your-website.in';

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-muted">Live preview</p>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="What the preview shows" value={view} onChange={setView} options={page ? VIEWS.filter((v) => v.id !== 'closed') : VIEWS} />
          <Segmented
            label="Preview device"
            value={device}
            onChange={setDevice}
            options={[
              { id: 'desktop', label: 'Desktop', icon: <Monitor size={13} aria-hidden="true" /> },
              { id: 'phone', label: 'Phone', icon: <Smartphone size={13} aria-hidden="true" /> },
              { id: 'page', label: 'Chat page', icon: <PanelsTopLeft size={13} aria-hidden="true" /> },
            ]}
          />
        </div>
      </div>
      {page ? (
        <Scaled width={1280} height={800}>
          <div className="h-full w-full overflow-hidden rounded-2xl border border-line-strong bg-white shadow-[var(--shadow-soft)]">
            <div className="flex h-9 items-center gap-2 border-b border-black/10 bg-[#ece6dc] px-3" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-[#e5484d]/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#f5a524]/70" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#30a46c]/70" />
              <span className="ml-3 h-5 flex-1 truncate rounded-md bg-white/70 px-2 text-[11px] leading-5 text-[#6b6070]">{`${host}/b/${slug}`}</span>
            </div>
            <LiveFrame key="page" doc={doc} look={look} width={1278} height={762} />
          </div>
        </Scaled>
      ) : device === 'desktop' ? (
        <DesktopBrowser address={address} crop={view !== 'closed'}>
          <LiveFrame key="desktop" doc={doc} look={look} width={858} height={732} />
        </DesktopBrowser>
      ) : (
        <Scaled width={410} height={780}>
          <div className="relative h-full w-full overflow-hidden rounded-[44px] border-[10px] border-[#1b1420] bg-[#1b1420] shadow-[var(--shadow-soft)]">
            <span aria-hidden="true" className="absolute left-1/2 top-2 z-10 h-6 w-28 -translate-x-1/2 rounded-full bg-[#1b1420]" />
            <div className="relative flex h-full flex-col overflow-hidden rounded-[34px] bg-white">
              <div className="flex h-[52px] shrink-0 items-end justify-center border-b border-black/10 bg-[#ece6dc] pb-1.5" aria-hidden="true">
                <span className="h-5 max-w-[220px] truncate rounded-md bg-white/70 px-3 text-center text-[11px] leading-5 text-[#6b6070]">{address}</span>
              </div>
              <LiveFrame key="phone" doc={doc} look={look} width={390} height={708} />
            </div>
          </div>
        </Scaled>
      )}
      <p className="mt-3 text-xs text-faint">{captions(appearance, view, device, voice, suggestions.filter((q) => q.trim()).length).join(' ')}</p>
    </div>
  );
}
