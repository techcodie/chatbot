import type { HTMLAttributes, ReactNode } from 'react';
import { swatchBackground, swatchById } from '@sutra/shared';

export function Card({ active = false, className = '', children, ...rest }: HTMLAttributes<HTMLDivElement> & { active?: boolean }) {
  return (
    <div className={`panel ${active ? 'stitched border-accent/40' : ''} ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, description, action, eyebrow }: { title: ReactNode; description?: ReactNode; action?: ReactNode; eyebrow?: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-1.5">{eyebrow}</p>}
        <h3 className="text-lg font-semibold text-text">{title}</h3>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** A fabric swatch: the colour and weave of a category. */
export function Swatch({ id, size = 28, className = '', title }: { id: string; size?: number; className?: string; title?: string }) {
  const s = swatchById(id);
  return (
    <span
      aria-hidden={title ? undefined : true}
      title={title}
      className={`inline-block shrink-0 rounded-[5px] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12),0_1px_2px_rgb(0_0_0/0.3)] ${className}`}
      style={{ width: size, height: size, background: swatchBackground(s.id) }}
    />
  );
}

export function SwatchChip({ swatch, label, selected = false, onClick, count, className = '' }: { swatch: string; label: string; selected?: boolean; onClick?: () => void; count?: number; className?: string }) {
  const inner = (
    <>
      <Swatch id={swatch} size={22} />
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="ml-auto pl-1 text-2xs font-bold text-faint">{count}</span>}
    </>
  );
  const cls = `inline-flex max-w-full items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm font-medium transition-[border-color,background-color] duration-150 ${
    selected ? 'border-accent bg-accent-soft text-text' : 'border-line-strong bg-surface text-muted hover:border-accent/50 hover:text-text'
  } ${className}`;
  return onClick ? (
    <button type="button" onClick={onClick} aria-pressed={selected} className={cls}>
      {inner}
    </button>
  ) : (
    <span className={cls}>{inner}</span>
  );
}

export function Badge({ tone = 'neutral', children, className = '' }: { tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info'; children: ReactNode; className?: string }) {
  const tones = {
    neutral: 'bg-surface-2 text-muted',
    accent: 'bg-accent-soft text-accent-text',
    success: 'bg-success/12 text-success',
    warning: 'bg-warning/14 text-warning',
    danger: 'bg-danger/12 text-danger',
    info: 'bg-info/12 text-info',
  } as const;
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-bold tracking-wide ${tones[tone]} ${className}`}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-muted">{children}</kbd>;
}
