'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { post } from '@/lib/api';

export default function SignupPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', email: '', password: '', workspace: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const short = form.password.length > 0 && form.password.length < 8;
  return (
    <AuthShell title="Create your assistant" subtitle="Free to start. No AI key needed, now or later.">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (form.password.length < 8) return setError('Use at least 8 characters for the password.');
          setBusy(true);
          setError(null);
          try {
            await post('/api/auth/signup', form);
            qc.clear();
            router.replace('/app/welcome');
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <Field label="Your name">{(p) => <Input {...p} autoComplete="name" required value={form.name} onChange={set('name')} placeholder="Meera Iyer" />}</Field>
        <Field label="Email">{(p) => <Input {...p} type="email" autoComplete="email" required value={form.email} onChange={set('email')} placeholder="you@yourshop.in" />}</Field>
        <Field label="Password" hint="At least 8 characters." error={short ? 'At least 8 characters, please.' : null}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" required value={form.password} onChange={set('password')} />}
        </Field>
        <Field label="Shop or team name (optional)">{(p) => <Input {...p} value={form.workspace} onChange={set('workspace')} placeholder="Meera’s Costume House" />}</Field>
        {error && (
          <p className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" loading={busy}>
          Create account
        </Button>
      </form>
      <p className="mt-8 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link href="/login" className="font-semibold text-accent-text hover:underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
