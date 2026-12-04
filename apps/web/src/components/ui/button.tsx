'use client';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Stitching } from './stitch';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';
type Size = 'sm' | 'md' | 'lg' | 'icon';

const base =
  'inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap select-none transition-[transform,opacity,background-color,border-color,color] duration-150 ease-out active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:brightness-110 shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_1px_2px_rgb(0_0_0/0.25)]',
  secondary: 'bg-surface-2 text-text border border-line-strong hover:border-accent/60',
  ghost: 'text-text hover:bg-surface-2',
  quiet: 'text-muted hover:text-text hover:bg-surface-2',
  danger: 'bg-transparent text-danger border border-danger/40 hover:bg-danger/10',
};

const sizes: Record<Size, string> = {
  sm: 'h-8 px-3 text-xs rounded-md',
  md: 'h-10 px-4 text-sm rounded-lg',
  lg: 'h-12 px-6 text-base rounded-xl',
  icon: 'h-10 w-10 rounded-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading = false, icon, className = '', children, disabled, ...rest },
  ref,
) {
  return (
    <button ref={ref} type="button" className={`${base} ${variants[variant]} ${sizes[size]} ${className}`} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <Stitching size="sm" label="Working" /> : icon}
      {children}
    </button>
  );
});

export function LinkButton({ href, variant = 'primary', size = 'md', className = '', children, icon, ...rest }: { href: string; variant?: Variant; size?: Size; className?: string; children: ReactNode; icon?: ReactNode; target?: string; rel?: string; download?: string | boolean }) {
  return (
    <a href={href} className={`${base} ${variants[variant]} ${sizes[size]} ${className}`} {...rest}>
      {icon}
      {children}
    </a>
  );
}
