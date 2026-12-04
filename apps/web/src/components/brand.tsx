'use client';
import { Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PRODUCT_NAME } from '@sutra/shared';

/** The mark: a needle's eye with a running stitch. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--surface-2)" />
      <path d="M6 21c4-7 7 3 11-4s5-6 8-3" fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="3.2 2.6" />
      <circle cx="25" cy="9.5" r="2.6" fill="none" stroke="var(--text)" strokeWidth="1.6" />
    </svg>
  );
}

export function Logo({ href = '/', size = 28 }: { href?: string; size?: number }) {
  return (
    <Link href={href} className="inline-flex items-center gap-2.5 rounded-lg" aria-label={`${PRODUCT_NAME} home`}>
      <LogoMark size={size} />
      <span className="font-display text-[1.35rem] font-semibold tracking-tight text-text">{PRODUCT_NAME}</span>
    </Link>
  );
}

export function useTheme(): ['dark' | 'light', (t: 'dark' | 'light') => void] {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  }, []);
  const set = (t: 'dark' | 'light') => {
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem('sutra-theme', t);
    } catch {
      // private mode
    }
    setTheme(t);
  };
  return [theme, set];
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, setTheme] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button"
      onClick={() => setTheme(next)}
      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-text ${className}`}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
    >
      {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  );
}
