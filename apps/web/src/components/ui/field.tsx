'use client';
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

const control =
  'w-full rounded-lg border border-line-strong bg-elev px-3 text-sm text-text placeholder:text-faint transition-[border-color,box-shadow] duration-150 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function Input({ className = '', invalid, ...rest }, ref) {
  return <input ref={ref} className={`${control} h-10 ${invalid ? 'border-danger' : ''} ${className}`} aria-invalid={invalid || undefined} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(function Textarea({ className = '', invalid, ...rest }, ref) {
  return <textarea ref={ref} className={`${control} min-h-24 py-2 leading-relaxed ${invalid ? 'border-danger' : ''} ${className}`} aria-invalid={invalid || undefined} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }>(function Select({ className = '', children, invalid, ...rest }, ref) {
  return (
    <select ref={ref} aria-invalid={invalid || undefined} className={`${control} h-10 ${invalid ? 'border-danger' : ''} appearance-none bg-[length:12px] bg-[right_12px_center] bg-no-repeat pr-8 ${className}`} style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%23998' stroke-width='1.6' fill='none'/%3E%3C/svg%3E\")" }} {...rest}>
      {children}
    </select>
  );
});

/** Label + control + hint/error, wired for screen readers. */
export function Field({ label, hint, error, children, className = '' }: { label: string; hint?: ReactNode; error?: string | null; children: (props: { id: string; 'aria-describedby'?: string; invalid: boolean }) => ReactNode; className?: string }) {
  const id = useId();
  const hintId = hint || error ? `${id}-hint` : undefined;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-xs font-semibold text-muted">
        {label}
      </label>
      {children({ id, 'aria-describedby': hintId, invalid: !!error })}
      {(error || hint) && (
        <p id={hintId} className={`text-xs ${error ? 'text-danger' : 'text-faint'}`} role={error ? 'alert' : undefined}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function Switch({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <label htmlFor={id} className="text-sm font-semibold text-text">
          {label}
        </label>
        {description && <p className="mt-0.5 text-xs text-faint">{description}</p>}
      </div>
      <button type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors duration-200 ${checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-2'}`}
      >
        <span className={`absolute top-0.5 left-0.5 h-[18px] w-[18px] rounded-full shadow transition-transform duration-200 ease-out ${checked ? 'translate-x-5 bg-on-accent' : 'translate-x-0 bg-muted'}`} />
      </button>
    </div>
  );
}
