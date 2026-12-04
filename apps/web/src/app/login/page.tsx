'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { post } from '@/lib/api';

function safeNext(v: string | null): string {
  return v && v.startsWith('/app') && !v.startsWith('//') ? v : '/app';
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'login' | 'demo' | null>(null);
  const autoDemo = useRef(false);
  const next = safeNext(params.get('next'));

  const demo = async () => {
    setBusy('demo');
    setError(null);
    try {
      await post('/api/auth/demo');
      qc.clear();
      router.replace('/app');
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  useEffect(() => {
    if (params.get('demo') === '1' && !autoDemo.current) {
      autoDemo.current = true;
      void demo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy('login');
          setError(null);
          try {
            await post('/api/auth/login', { email, password });
            qc.clear();
            router.replace(next);
          } catch (err) {
            setError((err as Error).message);
            setBusy(null);
          }
        }}
      >
        <Field label="Email">{(p) => <Input {...p} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@yourshop.in" />}</Field>
        <Field label="Password">{(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        {error && (
          <p className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" loading={busy === 'login'} disabled={!!busy}>
          Sign in
        </Button>
      </form>
      <div className="my-6 flex items-center gap-3 text-2xs font-semibold uppercase tracking-[0.14em] text-faint">
        <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
      </div>
      <Button variant="secondary" size="lg" className="w-full" loading={busy === 'demo'} disabled={!!busy} onClick={demo}>
        Explore the sample workspace
      </Button>
      <p className="mt-2 text-center text-xs text-faint">A made-up costume shop with real, working answers. No sign-up needed.</p>
      <p className="mt-8 text-center text-sm text-muted">
        New here?{' '}
        <Link href="/signup" className="font-semibold text-accent-text hover:underline">
          Create an account
        </Link>
      </p>
    </>
  );
}

export default function LoginPage() {
  return (
    <AuthShell title="Welcome back" subtitle="Sign in to your assistant’s dashboard.">
      <Suspense>
        <LoginForm />
      </Suspense>
    </AuthShell>
  );
}
