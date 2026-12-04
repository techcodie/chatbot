/**
 * Needle-and-thread loader: a needle travels along a seam while stitches appear behind it.
 * Only transform and opacity are animated; reduced motion shows a still seam.
 */
export function Stitching({ size = 'md', label = 'Searching' }: { size?: 'sm' | 'md' | 'lg'; label?: string }) {
  const scale = size === 'sm' ? 0.5 : size === 'lg' ? 1.25 : 0.8;
  const w = 64 * scale;
  const h = 22 * scale;
  return (
    <span role="status" aria-label={label} className="relative inline-block shrink-0 overflow-hidden align-middle" style={{ width: w, height: h }}>
      <span className="absolute left-0 top-0 origin-top-left" style={{ transform: `scale(${scale})`, width: 64, height: 22 }}>
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className="absolute top-[12px] h-[2px] w-[8px] origin-left rounded-full bg-accent"
            style={{ left: 6 + i * 12, animation: `stitch-in 1.6s ${i * 0.4}s infinite var(--ease-out-soft)` }}
          />
        ))}
        <span className="absolute left-[2px] top-[2px] block" style={{ animation: 'needle 1.6s infinite linear' }}>
          <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden="true">
            <path d="M1 5 L18 3.6 Q21 5 18 6.4 Z" fill="currentColor" className="text-text" />
            <ellipse cx="16.2" cy="5" rx="1.6" ry="0.7" fill="var(--surface)" />
          </svg>
        </span>
      </span>
    </span>
  );
}

/** Progress bar with a thread weaving across it while work continues. */
export function ThreadProgress({ value, label, busy = true }: { value: number | null; label: string; busy?: boolean }) {
  const pct = value === null ? null : Math.max(0, Math.min(100, value));
  return (
    <div className="w-full">
      <div
        className="relative h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={pct === null ? 'Working' : `${Math.round(pct)}%`}
      >
        <div
          className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-accent transition-transform duration-500 ease-out"
          style={{ transform: `scaleX(${pct === null ? 0.35 : pct / 100})` }}
        />
        {busy && (
          <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
            <div
              className="h-full w-[200%]"
              style={{
                backgroundImage: 'repeating-linear-gradient(115deg, transparent 0 10px, rgb(255 255 255 / 0.22) 10px 13px, transparent 13px 22px)',
                animation: 'weave 1.4s linear infinite',
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
