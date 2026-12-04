import Link from 'next/link';
import { Logo } from '@/components/brand';
import { ScissorsArt } from '@/components/ui/empty';

export default function NotFound() {
  return (
    <div className="woven flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <Logo />
      <ScissorsArt className="h-28 w-28 text-accent/40" />
      <h1 className="text-3xl font-semibold">This page was cut from the pattern</h1>
      <p className="max-w-sm text-sm text-muted">The link may be old, or the chat page may have been renamed.</p>
      <Link href="/" className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent hover:brightness-110">
        Go to the home page
      </Link>
    </div>
  );
}
