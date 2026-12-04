import type { ReactNode } from 'react';
import { Logo, ThemeToggle } from '@/components/brand';
import { DressFormArt } from '@/components/ui/empty';

/** Two-panel frame for sign-in and sign-up: the form, and a quiet note about how answers work. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle: ReactNode; children: ReactNode }) {
  return (
    <div className="woven grid min-h-dvh lg:grid-cols-[1fr_1fr]">
      <div className="flex flex-col px-5 py-6 sm:px-10">
        <div className="flex items-center justify-between">
          <Logo />
          <ThemeToggle />
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-2 text-sm text-muted">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>
      </div>
      <div className="relative hidden overflow-hidden border-l border-line bg-elev lg:flex lg:flex-col lg:justify-center lg:px-14">
        <DressFormArt className="pointer-events-none absolute right-6 bottom-6 h-48 w-auto opacity-25" />
        <div className="relative max-w-md">
          <p className="eyebrow">Every answer has a source</p>
          <blockquote className="mt-4 font-display text-3xl font-medium leading-snug text-text">
            “Store velvet costumes hanging, never folded, and give them space so the pile is not crushed by neighbouring garments.”
          </blockquote>
          <p className="mt-4 text-sm text-muted">
            From the sample <span className="font-semibold text-text">Costume Care and Rental Handbook</span>, page 1, highlighted where it says so. If your documents do not say it, Sutra says it does not know.
          </p>
        </div>
      </div>
    </div>
  );
}
