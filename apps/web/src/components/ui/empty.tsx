import type { ReactNode } from 'react';

/** Skeleton that shimmers like silk while content loads. */
export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`relative block overflow-hidden rounded-md bg-surface-2 ${className}`}>
      <span
        className="absolute inset-0"
        style={{
          background: 'linear-gradient(100deg, transparent 20%, color-mix(in srgb, var(--accent) 10%, rgb(255 255 255 / 0.07)) 50%, transparent 80%)',
          animation: 'silk-sheen 1.8s ease-in-out infinite',
        }}
      />
    </span>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* Empty-state illustrations: drawn as thread lines in the same style (inline SVG, currentColor). */
const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function SpoolArt({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" className={className} aria-hidden="true">
      <g {...S} className="text-faint">
        <rect x="38" y="14" width="44" height="8" rx="3" />
        <rect x="38" y="74" width="44" height="8" rx="3" />
        <path d="M44 22v52M76 22v52" />
      </g>
      <g {...S} className="text-accent">
        {[28, 34, 40, 46, 52, 58, 64].map((y) => (
          <path key={y} d={`M45 ${y}c10 2 20 2 30 0`} />
        ))}
        <path d="M75 50c14 4 22 14 30 28" strokeDasharray="4 4" />
      </g>
    </svg>
  );
}

export function DressFormArt({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" className={className} aria-hidden="true">
      <g {...S} className="text-faint">
        <path d="M60 8v6M50 14h20" />
        <path d="M46 16c-6 10-4 18 2 24-6 8-8 16-6 26h36c2-10 0-18-6-26 6-6 8-14 2-24z" />
        <path d="M60 66v20M48 88h24" />
      </g>
      <g {...S} className="text-accent">
        <path d="M47 40c8 3 18 3 26 0" strokeDasharray="3 3" />
        <path d="M30 30l8 4M30 50l9-2M90 30l-8 4M90 50l-9-2" />
      </g>
    </svg>
  );
}

export function NeedleArt({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" className={className} aria-hidden="true">
      <g {...S} className="text-faint">
        <path d="M24 78L88 18" />
        <ellipse cx="84" cy="22" rx="5" ry="2.2" transform="rotate(-43 84 22)" />
      </g>
      <g {...S} className="text-accent">
        <path d="M86 20c10-8 18 2 10 10S78 40 70 52s-4 22 10 24 20-6 22-12" strokeDasharray="5 4" />
      </g>
    </svg>
  );
}

export function ScissorsArt({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" className={className} aria-hidden="true">
      <g {...S} className="text-faint">
        <circle cx="36" cy="66" r="10" />
        <circle cx="36" cy="30" r="10" />
        <path d="M45 61l50-28M45 35l50 28" />
      </g>
      <g {...S} className="text-accent">
        <path d="M14 82h92" strokeDasharray="4 5" />
      </g>
    </svg>
  );
}

export function EmptyState({ art = 'spool', title, children, action, compact = false }: { art?: 'spool' | 'dress' | 'needle' | 'scissors'; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  const Art = { spool: SpoolArt, dress: DressFormArt, needle: NeedleArt, scissors: ScissorsArt }[art];
  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-2 py-6' : 'gap-3 py-12'}`}>
      <Art className={compact ? 'h-16 w-20' : 'h-24 w-32'} />
      <h3 className="text-lg font-semibold text-text">{title}</h3>
      {children && <div className="max-w-sm text-sm text-muted">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
