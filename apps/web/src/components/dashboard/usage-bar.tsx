import type { ReactNode } from 'react';

/** One usage meter on Plan and billing. The numbers are always in words too, so colour is never the only signal. */
export function UsageBar({ label, used, limit, text, children }: { label: string; used: number; limit: number; text: string; children?: ReactNode }) {
  const share = limit > 0 ? used / limit : used > 0 ? 1 : 0;
  // Percentages shown to people are floored, so nothing reads 80% before the 80% alert.
  const percent = Math.floor(Math.min(1, share) * 100);
  const tone = share >= 1 ? 'bg-warning' : 'bg-accent';
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-semibold text-text">{label}</p>
        <p className="text-sm tabular-nums text-muted">
          {text}
          {share >= 1 ? ' · full' : share >= 0.8 ? ` · ${percent}% used` : ''}
        </p>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.max(limit, 1)}
        aria-valuenow={Math.min(used, Math.max(limit, 1))}
        aria-valuetext={text}
        className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={`h-full origin-left rounded-full ${tone}`} style={{ transform: `scaleX(${Math.min(1, Math.max(0.01, share))})` }} />
      </div>
      {children && <div className="mt-2 space-y-1 text-xs text-muted">{children}</div>}
    </div>
  );
}
