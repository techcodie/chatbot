'use client';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Shell } from '@/components/dashboard/shell';
import { Stitching } from '@/components/ui/stitch';
import { api, ApiError } from '@/lib/api';
import { BotProvider, keys } from '@/lib/bot-context';
import type { Me } from '@/lib/types';

const BOT_KEY = 'sutra-bot';

function Loading() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg">
      <Stitching size="lg" label="Opening your dashboard" />
    </div>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const me = useQuery({ queryKey: keys.me, queryFn: () => api<Me>('/api/auth/me'), retry: false });
  const [botId, setBotIdState] = useState<string | null>(null);

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) router.replace(`/login?next=${encodeURIComponent(path ?? '/app')}`);
  }, [me.error, path, router]);

  useEffect(() => {
    if (!me.data) return;
    const bots = me.data.bots;
    if (!bots.length) {
      if (!path?.startsWith('/app/welcome')) router.replace('/app/welcome');
      return;
    }
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(BOT_KEY);
    } catch {
      // private mode
    }
    setBotIdState((cur) => (cur && bots.some((b) => b.id === cur) ? cur : bots.some((b) => b.id === saved) ? saved : bots[0]!.id));
  }, [me.data, path, router]);

  const setBotId = useCallback((id: string) => {
    setBotIdState(id);
    try {
      localStorage.setItem(BOT_KEY, id);
    } catch {
      // private mode
    }
  }, []);

  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-bg p-6 text-center">
        <p className="text-lg font-semibold">The dashboard could not load.</p>
        <p className="max-w-sm text-sm text-muted">{me.error.message}</p>
        <button type="button" className="mt-2 rounded-lg border border-line-strong px-4 py-2 text-sm font-semibold" onClick={() => me.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  if (!me.data) return <Loading />;
  // The onboarding wizard works without a bot (it creates the first one).
  if (path?.startsWith('/app/welcome')) return <Suspense fallback={<Loading />}>{children}</Suspense>;
  if (!botId) return <Loading />;
  return (
    <BotProvider me={me.data} botId={botId} setBotId={setBotId} fallback={<Loading />}>
      <Shell>
        <Suspense fallback={<Loading />}>{children}</Suspense>
      </Shell>
    </BotProvider>
  );
}
