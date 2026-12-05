'use client';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** Modal on the native <dialog>: focus trap, Esc to close and inert background come from the browser. */
export function Modal({ open, onClose, title, description, children, footer, wide = false }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; children?: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl border border-line-strong bg-surface p-0 text-text shadow-[var(--shadow-lift)] backdrop:bg-black/55 backdrop:backdrop-blur-[2px] open:animate-pop`}
    >
      {open && (
        <div className="flex max-h-[85dvh] flex-col">
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
            <div>
              <h2 id={titleId} className="text-xl font-semibold">
                {title}
              </h2>
              {description && <p className="mt-1 text-sm text-muted">{description}</p>}
            </div>
            <button type="button" onClick={onClose} className="-mr-2 rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-text" aria-label="Close">
              <X size={18} />
            </button>
          </div>
          <div className="overflow-y-auto px-6 py-5">{children}</div>
          {/* Wraps on narrow screens, so a long label never pushes the safe choice out of the dialog. */}
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** Tooltip on hover and keyboard focus, described to screen readers. */
export function Tooltip({ content, children, side = 'top' }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' }) {
  const id = useId();
  const [show, setShow] = useState(false);
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
      onFocus={() => setShow(true)}
      onBlur={() => setShow(false)}
      onKeyDown={(e: KeyboardEvent) => e.key === 'Escape' && setShow(false)}
      aria-describedby={id}
    >
      {children}
      <span
        id={id}
        role="tooltip"
        className={`pointer-events-none absolute left-1/2 z-50 w-max max-w-64 -translate-x-1/2 rounded-lg border border-line-strong bg-elev px-3 py-2 text-xs leading-snug text-text shadow-[var(--shadow-soft)] transition-[opacity,transform] duration-150 ${
          side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'
        } ${show ? 'opacity-100' : 'translate-y-1 opacity-0'}`}
      >
        {content}
      </span>
    </span>
  );
}

/** Tabs with a thread underline; arrow keys move between tabs. */
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 border-b border-line">
      {tabs.map((t, i) => (
        <button type="button"
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
              onChange(next.id);
              (e.currentTarget.parentElement?.children[tabs.indexOf(next)] as HTMLElement | undefined)?.focus();
            }
          }}
          className={`relative -mb-px px-3 py-2.5 text-sm font-semibold transition-colors ${value === t.id ? 'text-text' : 'text-faint hover:text-muted'}`}
        >
          {t.label}
          <span
            aria-hidden="true"
            className={`absolute inset-x-2 -bottom-px h-[2px] origin-center rounded-full bg-accent transition-transform duration-300 ease-out ${value === t.id ? 'scale-x-100' : 'scale-x-0'}`}
          />
        </button>
      ))}
    </div>
  );
}

/** Segmented control for small choices (theme, device). `describedBy` names the hint that explains the choice. It
 *  follows the radio group pattern: one tab stop, arrow keys (wrapping), Home and End move the choice and the focus. */
export function Segmented<T extends string>({ options, value, onChange, label, describedBy }: { options: { id: T; label: ReactNode; icon?: ReactNode }[]; value: T; onChange: (v: T) => void; label: string; describedBy?: string }) {
  const group = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = options.findIndex((o) => o.id === value);
    const last = options.length - 1;
    const keys: Record<string, number> = { ArrowRight: i >= last ? 0 : i + 1, ArrowDown: i >= last ? 0 : i + 1, ArrowLeft: i <= 0 ? last : i - 1, ArrowUp: i <= 0 ? last : i - 1, Home: 0, End: last };
    const to = keys[e.key];
    const next = to === undefined ? undefined : options[to];
    if (to === undefined || !next) return;
    e.preventDefault();
    onChange(next.id);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} aria-describedby={describedBy} onKeyDown={onKeyDown} className="inline-flex rounded-lg border border-line-strong bg-elev p-0.5">
      {options.map((o) => (
        <button type="button"
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          tabIndex={value === o.id ? 0 : -1}
          onClick={() => onChange(o.id)}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${value === o.id ? 'bg-surface-2 text-text shadow-sm' : 'text-faint hover:text-text'}`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}
