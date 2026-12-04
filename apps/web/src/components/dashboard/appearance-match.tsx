'use client';
import { paletteFromBrand, parseColor, PRODUCT_NAME, type Appearance, type BrandScan, type Palette } from '@sutra/shared';
import { Check, Globe, Moon, Sun, Type, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Switch } from '@/components/ui/field';
import { api } from '@/lib/api';

/**
 * "Match my website": reads the owner's website (POST /api/bots/:id/brand-scan) and offers its brand
 * colour, a palette built from it, its font and its logo. Nothing is saved here: "Use these colours"
 * writes them into the draft, where the preview shows them and the Save bar appears.
 */

/** What "Use these colours" writes into the draft. */
export interface WebsiteLook {
  palette: Palette;
  accent: string;
  mode: Palette['mode'];
  font?: Appearance['font'];
  logoUrl?: string;
}

/** The bot's first allowed website as an address to read. Local test sites (localhost) are served without https. */
function firstSite(domains: string[]): string {
  const host = domains[0]?.replace(/^\*\./, '');
  if (!host) return '';
  const name = host.replace(/:\d+$/, '');
  const local = name === 'localhost' || name.endsWith('.localhost') || name === '127.0.0.1';
  return `${local ? 'http' : 'https'}://${host}`;
}

/** What the owner typed, as a web address: "shop.in" becomes "https://shop.in". */
function withScheme(typed: string): string {
  const t = typed.trim();
  return !t || /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The brand colour first, then the others, each with the places on the website it was found. */
function colourChoices(scan: BrandScan): { hex: string; sources: string[] }[] {
  return [scan.brand, ...scan.alternatives].map((hex) => ({
    hex,
    sources: scan.evidence.filter((e) => e.hex.toLowerCase() === hex.toLowerCase()).map((e) => e.source),
  }));
}

/**
 * The palette for the colour the owner picked. The scan's palette is built from the brand colour;
 * another colour gets one tinted with its own hue. The background stays the page's own when the scan
 * used it, and one the scan made up for the brand's hue is made up again for the new hue.
 */
function paletteFor(scan: BrandScan, hex: string): Palette {
  const picked = parseColor(hex);
  const brand = parseColor(scan.brand);
  if (!picked || !brand || hex.toLowerCase() === scan.brand.toLowerCase()) return scan.palette;
  const madeUp = paletteFromBrand(brand, scan.mode, null).bg.toLowerCase() === scan.palette.bg.toLowerCase();
  return paletteFromBrand(picked, scan.mode, madeUp ? null : parseColor(scan.palette.bg));
}

/** One place a colour was found. A CSS variable's name is set in code type, where its two hyphens stay apart. */
function SourceName({ text }: { text: string }) {
  const cssVar = /^(--[\w-]+)(.*)$/.exec(text);
  if (!cssVar) return <>{text}</>;
  return (
    <>
      <code className="font-mono">{cssVar[1]}</code>
      {cssVar[2]}
    </>
  );
}

function ColourChoice({ hex, sources, main, on, onPick }: { hex: string; sources: string[]; main: boolean; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={`relative flex items-center gap-3 rounded-xl border p-2.5 pr-3 text-left transition-colors ${on ? 'stitched border-accent/50 bg-accent-soft' : 'border-line hover:border-line-strong'}`}
    >
      <span aria-hidden="true" className={`shrink-0 rounded-lg ${main ? 'h-12 w-12' : 'h-8 w-8'}`} style={{ background: hex, boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.14)' }} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-text">
          {main ? 'Your brand colour' : 'Also on your website'}
          <span className="font-mono text-xs font-normal text-muted">{hex.toUpperCase()}</span>
        </span>
        {sources.length > 0 && (
          <span className="mt-0.5 block break-words text-xs text-faint">
            Found in:{' '}
            {sources.map((s, i) => (
              <Fragment key={`${i}-${s}`}>
                {i > 0 && ', '}
                <SourceName text={s} />
              </Fragment>
            ))}
          </span>
        )}
      </span>
      {on && <Check size={15} className="shrink-0 text-accent-text" aria-hidden="true" />}
    </button>
  );
}

/** The website's name, else its address, as the result calls it. */
function siteOf(scan: BrandScan): string {
  return scan.siteName ?? hostOf(scan.url);
}

/**
 * What the scan found, with a choice of colour, font and logo, and the button that puts them in the
 * draft. With `takeFocus` its heading takes the keyboard focus as it appears, so the choices that
 * follow are the next stop.
 */
function ScanResult({ scan, takeFocus, onApply }: { scan: BrandScan; takeFocus: boolean; onApply: (look: WebsiteLook) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takeFocus) heading.current?.focus();
  }, [takeFocus]);
  const [chosen, setChosen] = useState(scan.brand);
  const [useFont, setUseFont] = useState(true);
  const [useLogo, setUseLogo] = useState(true);
  // A logo the website will not show to other sites is left out rather than shown broken.
  const [logoFailed, setLogoFailed] = useState(false);
  const logo = scan.logoUrl && !logoFailed ? scan.logoUrl : null;
  // The confirmation holds only while the choices are the ones that were applied.
  const choices = `${chosen} ${useFont} ${useLogo}`;
  const [applied, setApplied] = useState<string | null>(null);

  const apply = () => {
    const palette = paletteFor(scan, chosen);
    onApply({ palette, accent: chosen, mode: palette.mode, ...(scan.font && useFont ? { font: 'site' as const } : {}), ...(logo && useLogo ? { logoUrl: logo } : {}) });
    setApplied(choices);
  };

  return (
    <div className="mt-4 rounded-xl border border-line bg-elev p-4 animate-rise">
      <h4 ref={heading} tabIndex={-1} className="text-sm text-muted focus:outline-none">
        What we found on <span className="font-semibold text-text">{siteOf(scan)}</span>
      </h4>
      <p className="mt-3 text-xs font-semibold text-muted">Colour for buttons and links</p>
      <div role="radiogroup" aria-label="Colour for buttons and links" className="mt-1.5 flex flex-col gap-2">
        {colourChoices(scan).map((c, i) => (
          <ColourChoice key={c.hex} hex={c.hex} sources={c.sources} main={i === 0} on={chosen === c.hex} onPick={() => setChosen(c.hex)} />
        ))}
      </div>
      <ul className="mt-4 flex flex-col gap-3 text-sm">
        <li className="flex items-center gap-2 text-muted">
          {scan.mode === 'dark' ? <Moon size={15} className="shrink-0" aria-hidden="true" /> : <Sun size={15} className="shrink-0" aria-hidden="true" />}
          {scan.mode === 'dark' ? 'Your website is dark, so the chat will be dark too.' : 'Your website is light, so the chat will be light too.'}
        </li>
        {scan.font && (
          <li className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-muted">
              <Type size={15} className="shrink-0" aria-hidden="true" />
              <span>
                Your website uses <span className="font-semibold text-text">{scan.font.family}</span>.
              </span>
            </span>
            <label className="flex cursor-pointer items-center gap-2 text-text">
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-accent" checked={useFont} onChange={(e) => setUseFont(e.target.checked)} />
              Use my website’s font
            </label>
          </li>
        )}
        {logo && (
          <li className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt="Logo found on your website" className="h-10 w-10 shrink-0 rounded-lg border border-line object-cover" onError={() => setLogoFailed(true)} />
            <label className="flex cursor-pointer items-center gap-2 text-text">
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-accent" checked={useLogo} onChange={(e) => setUseLogo(e.target.checked)} />
              Use my logo
            </label>
          </li>
        )}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button onClick={apply} icon={<Check size={15} aria-hidden="true" />}>
          Use these colours
        </Button>
        <p className="text-xs text-muted" role="status">
          {applied === choices ? 'Added to the preview. Save to show it on your website.' : ''}
        </p>
      </div>
    </div>
  );
}

export function MatchWebsiteCard({ botId, domains, follow, onFollow, onApply }: { botId: string; domains: string[]; follow: boolean; onFollow: (v: boolean) => void; onApply: (look: WebsiteLook) => void }) {
  const [address, setAddress] = useState(() => firstSite(domains));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ scan: BrandScan; run: number; takeFocus: boolean } | null>(null);
  const runs = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Leaving the page stops a scan that is still running.
  useEffect(() => () => inFlight.current?.abort(), []);

  // Focus still in the form, or dropped to the page when the button was disabled while reading, moves on with the outcome.
  const focusIsHere = () => {
    const el = document.activeElement;
    return !el || el === document.body || !!form.current?.contains(el);
  };

  const read = async (e: FormEvent) => {
    e.preventDefault();
    const url = withScheme(address);
    if (!url || busy) return;
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const scan = await api<BrandScan>(`/api/bots/${botId}/brand-scan`, { method: 'POST', body: { url }, signal: ctrl.signal });
      setResult({ scan, run: ++runs.current, takeFocus: focusIsHere() });
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError((err as Error).message);
      if (focusIsHere()) input.current?.focus();
    } finally {
      if (inFlight.current === ctrl) inFlight.current = null;
      setBusy(false);
    }
  };

  // Heard by screen readers as the reading starts and ends; an error is announced by its own alert.
  const status = busy ? 'Reading your website’s colours, font and logo. This takes a few seconds.' : result ? `Found the colours on ${siteOf(result.scan)}. Pick one, then choose Use these colours.` : '';

  return (
    <Card className="p-5">
      <CardHeader title="Match my website" description={`${PRODUCT_NAME} reads your website’s colours, font and logo, and dresses the chat to match. Nothing changes on your website until you save.`} />
      <form ref={form} className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={read}>
        <Field label="Your website" className="min-w-0 flex-1">
          {/* Read-only rather than disabled while reading, so focus stays in the field after Enter. */}
          {(p) => <Input {...p} ref={input} type="text" inputMode="url" autoComplete="url" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://your-website.in" readOnly={busy} className={busy ? 'opacity-60' : ''} />}
        </Field>
        <Button type="submit" loading={busy} disabled={!address.trim()} icon={<Globe size={15} aria-hidden="true" />}>
          Read my website
        </Button>
      </form>
      <div aria-live="polite">{status && <p className={busy ? 'mt-2 text-xs text-muted' : 'sr-only'}>{status}</p>}</div>
      {error && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text" role="alert">
          <X size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" /> {error}
        </p>
      )}
      {result && <ScanResult key={result.run} scan={result.scan} takeFocus={result.takeFocus} onApply={onApply} />}
      <div className="mt-5 border-t border-line pt-4">
        <Switch
          checked={follow}
          onChange={onFollow}
          label="Follow each page’s colours"
          description="For websites with a dark mode or different colours per page. The assistant reads the page’s colours as it opens and falls back to the look below."
        />
      </div>
    </Card>
  );
}
