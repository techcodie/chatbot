'use client';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { formatBytes } from '@/lib/api';

/**
 * Charts follow one set of mark specs: bars at most 24 px, 4 px rounded data ends, a 2 px surface gap
 * between touching segments, hairline gridlines, text in text colours (never the series colour),
 * a legend whenever there are two or more series, and a hover/focus readout on every mark.
 */

/** The answer rate: one ratio against 100%, drawn as a circular meter with the figure in the middle. */
export function RingMeter({ value, label, detail, size = 168 }: { value: number | null; label: string; detail: string; size?: number }) {
  const r = 70;
  const c = 2 * Math.PI * r;
  const pct = value === null ? 0 : Math.max(0, Math.min(1, value));
  return (
    <figure className="flex flex-col items-center gap-2" aria-label={`${label}: ${value === null ? 'no questions yet' : `${Math.round(pct * 100)}%`}. ${detail}`} role="img">
      <svg width={size} height={size} viewBox="0 0 168 168" aria-hidden="true">
        <circle cx="84" cy="84" r={r} fill="none" stroke="var(--accent-soft)" strokeWidth="12" />
        {value !== null && (
          <circle
            cx="84"
            cy="84"
            r={r}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="12"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(0.001, pct * c - (pct > 0 && pct < 1 ? 6 : 0))} ${c}`}
            transform="rotate(-90 84 84)"
          />
        )}
        <circle cx="84" cy="84" r={r - 14} fill="none" stroke="var(--line)" strokeDasharray="3 4" />
        <text x="84" y="88" textAnchor="middle" className="fill-text font-sans" style={{ fontSize: 40, fontWeight: 650 }}>
          {value === null ? '—' : `${Math.round(pct * 100)}%`}
        </text>
        <text x="84" y="112" textAnchor="middle" className="fill-faint font-sans" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em' }}>
          ANSWERED
        </text>
      </svg>
      <figcaption className="text-center text-xs text-muted">{detail}</figcaption>
    </figure>
  );
}

function niceMax(v: number): number {
  if (v <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

export interface DayPoint {
  day: string;
  total: number;
  answered: number;
}

/** Questions per day: answered (accent) under not found (context grey), stacked, with a readout per day. */
export function QuestionsChart({ data, height = 200 }: { data: DayPoint[]; height?: number }) {
  const [active, setActive] = useState<number | null>(null);
  const max = useMemo(() => niceMax(Math.max(1, ...data.map((d) => d.total))), [data]);
  const W = 640;
  const H = height;
  const padL = 32;
  const padB = 24;
  const padT = 8;
  const plotW = W - padL - 8;
  const plotH = H - padB - padT;
  const band = plotW / Math.max(1, data.length);
  const bw = Math.min(24, Math.max(4, band * 0.62));
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const labelEvery = Math.ceil(data.length / 6);
  const onKey = (e: KeyboardEvent) => {
    if (!data.length) return;
    if (e.key === 'ArrowRight') setActive((a) => Math.min(data.length - 1, (a ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? data.length) - 1));
    else if (e.key === 'Escape') setActive(null);
    else return;
    e.preventDefault();
  };
  const cur = active !== null ? data[active] : null;
  return (
    <div className="relative">
      <div className="mb-3 flex items-center gap-4 text-xs text-muted" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] bg-accent" /> Answered
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: 'var(--viz-context)' }} /> Not found
        </span>
      </div>
      <div
        tabIndex={0}
        role="group"
        aria-label="Questions per day. Use the left and right arrow keys to read each day."
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        className="rounded-lg focus-visible:outline-2"
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" onPointerLeave={() => setActive(null)} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke="var(--viz-grid)" strokeWidth="1" />
              <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="fill-faint" style={{ fontSize: 11 }}>
                {Number.isInteger(t) ? t : t.toFixed(1)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = padL + i * band + (band - bw) / 2;
            const ansH = (d.answered / max) * plotH;
            const missH = ((d.total - d.answered) / max) * plotH;
            const gap = ansH > 0 && missH > 0 ? 2 : 0;
            const r = Math.min(4, bw / 2);
            const topSeg = missH > 0 ? 'miss' : 'ans';
            const seg = (yTop: number, h: number, fill: string, rounded: boolean) =>
              h <= 0 ? null : rounded ? (
                <path d={`M${x},${yTop + h} V${yTop + Math.min(r, h)} Q${x},${yTop} ${x + Math.min(r, h)},${yTop} H${x + bw - Math.min(r, h)} Q${x + bw},${yTop} ${x + bw},${yTop + Math.min(r, h)} V${yTop + h} Z`} fill={fill} />
              ) : (
                <rect x={x} y={yTop} width={bw} height={h} fill={fill} />
              );
            const base = padT + plotH;
            return (
              <g key={d.day} opacity={active === null || active === i ? 1 : 0.55} style={{ transition: 'opacity 150ms' }}>
                {seg(base - ansH, ansH, 'var(--accent)', topSeg === 'ans')}
                {seg(base - ansH - gap - missH, missH, 'var(--viz-context)', topSeg === 'miss')}
                <rect x={padL + i * band} y={padT} width={band} height={plotH} fill="transparent" onPointerEnter={() => setActive(i)} />
                {i % labelEvery === 0 && (
                  <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-faint" style={{ fontSize: 11 }}>
                    {fmtDay(d.day)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      {cur && active !== null && (
        <div
          className="pointer-events-none absolute top-8 z-10 min-w-36 rounded-lg border border-line-strong bg-elev px-3 py-2 text-xs shadow-[var(--shadow-soft)]"
          style={{ left: `clamp(0px, calc(${((padL + active * band + band / 2) / W) * 100}% - 72px), calc(100% - 150px))` }}
          role="status"
        >
          <p className="mb-1 font-semibold text-muted">{fmtDay(cur.day)}</p>
          <p className="flex items-center gap-2">
            <span className="h-0.5 w-3 rounded bg-accent" />
            <strong className="text-text">{cur.answered}</strong> <span className="text-faint">answered</span>
          </p>
          <p className="flex items-center gap-2">
            <span className="h-0.5 w-3 rounded" style={{ background: 'var(--viz-context)' }} />
            <strong className="text-text">{cur.total - cur.answered}</strong> <span className="text-faint">not found</span>
          </p>
        </div>
      )}
    </div>
  );
}

/** A ranked list: one bar per row in a single hue, the count at the bar's tip. */
export function RankBars({ items, unit = '' }: { items: { label: string; value: number; note?: string }[]; unit?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ol className="flex flex-col gap-3">
      {items.map((it, i) => (
        <li key={`${it.label}-${i}`} className="group" title={`${it.label}: ${it.value}${unit}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-text">{it.label}</span>
            {it.note && <span className="shrink-0 text-2xs font-semibold text-faint">{it.note}</span>}
          </div>
          <div className="flex items-center gap-2">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full origin-left rounded-full bg-accent transition-transform duration-500" style={{ transform: `scaleX(${it.value / max})` }} />
            </div>
            <span className="w-8 shrink-0 text-right text-xs font-semibold tabular-nums text-muted">
              {it.value}
              {unit}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Storage: one bar for the quota, split into originals, text and search data, with a legend. */
export function StorageMeter({ parts, quota }: { parts: { label: string; value: number; slot: 1 | 2 | 3; hint?: string }[]; quota: number }) {
  const used = parts.reduce((a, p) => a + p.value, 0);
  const share = quota > 0 ? used / quota : 0;
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <p className="text-2xl font-semibold tabular-nums text-text">{formatBytes(used)}</p>
        <p className="text-xs text-faint">of {formatBytes(quota)} · {(share * 100).toFixed(share < 0.1 ? 1 : 0)}% used</p>
      </div>
      <div className="relative flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`Storage used: ${formatBytes(used)} of ${formatBytes(quota)}. ${parts.map((p) => `${p.label} ${formatBytes(p.value)}`).join(', ')}.`}>
        {parts.map((p, i) =>
          p.value > 0 ? (
            <div
              key={p.label}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              className="h-full first:rounded-l-full transition-opacity"
              style={{ width: `max(3px, ${(p.value / Math.max(quota, used)) * 100}%)`, background: `var(--viz-${p.slot})`, opacity: hover === null || hover === i ? 1 : 0.5 }}
            />
          ) : null,
        )}
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {parts.map((p) => (
          <li key={p.label} className="flex items-start gap-2 text-xs">
            <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: `var(--viz-${p.slot})` }} />
            <span>
              <span className="block font-semibold text-text">
                {p.label} <span className="font-normal tabular-nums text-muted">{formatBytes(p.value)}</span>
              </span>
              {p.hint && <span className="text-faint">{p.hint}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
