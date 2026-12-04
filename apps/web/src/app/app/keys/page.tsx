'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpenText, Check, Copy, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { CopySnippet } from '@/components/copy-snippet';
import { PageHeader } from '@/components/dashboard/shell';
import { Button, LinkButton } from '@/components/ui/button';
import { Badge, Card, CardHeader } from '@/components/ui/card';
import { EmptyState, SkeletonRows } from '@/components/ui/empty';
import { Field, Input } from '@/components/ui/field';
import { Modal } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, del, post, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { SecretKeyRow } from '@/lib/types';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        aria-label={label}
        icon={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
          } catch {
            // The key stays visible and selectable.
          }
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to the clipboard' : ''}
      </span>
    </>
  );
}

export default function KeysPage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: keys.keys, queryFn: () => api<SecretKeyRow[]>('/api/keys') });
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [revoke, setRevoke] = useState<SecretKeyRow | null>(null);
  const [revoking, setRevoking] = useState(false);

  const origin = typeof window === 'undefined' ? 'http://localhost:4800' : window.location.origin;
  const curl = `curl ${origin}/v1/documents?botId=${bot.id} \\\n  -H "Authorization: Bearer sk_live_…"`;

  return (
    <div className="animate-rise">
      <PageHeader eyebrow="Website" title="API keys" description="Two kinds of key. Neither is an AI key: Sutra runs its own models, so there is nothing to pay anyone else." action={<LinkButton href="/docs" variant="secondary" icon={<BookOpenText size={15} aria-hidden="true" />}>API reference</LinkButton>} />

      <div className="flex flex-col gap-4">
        <Card className="p-5">
          <CardHeader
            eyebrow="Publishable key"
            title="For your website"
            description="This key goes in the snippet. It is meant to be seen in page source, and it only answers on the websites you allowed under Install."
            action={<ShieldCheck size={20} className="text-success" aria-hidden="true" />}
          />
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-line-strong bg-elev p-2 pl-3 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-text">{bot.publishableKey}</code>
            <div className="flex gap-2">
              <CopyButton value={bot.publishableKey} label="Copy the publishable key" />
              <Button size="sm" variant="quiet" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => setRotateOpen(true)}>
                Rotate
              </Button>
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <CardHeader eyebrow="Secret keys" title="For your server" description="Upload documents, manage categories and FAQs from your own systems. Keep these private: anyone with one can change this workspace." />
            <Button size="sm" className="shrink-0 self-start" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setCreateOpen(true)} disabled={(list.data?.length ?? 0) >= 10}>
              New secret key
            </Button>
          </div>
          <div className="mt-4">
            {list.isLoading ? (
              <SkeletonRows rows={2} />
            ) : list.error ? (
              <div className="flex items-center justify-between gap-3 text-sm text-muted">
                <span>{(list.error as Error).message}</span>
                <Button size="sm" variant="secondary" onClick={() => list.refetch()}>
                  Try again
                </Button>
              </div>
            ) : !list.data?.length ? (
              <EmptyState compact art="scissors" title="No secret keys yet">
                Create one when you want to add documents from your own server or another tool.
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {list.data.map((k) => (
                  <li key={k.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                    <KeyRound size={16} className="hidden shrink-0 text-faint sm:block" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-text">{k.name}</p>
                      <p className="font-mono text-xs text-faint">{k.prefix}…</p>
                    </div>
                    <p className="text-xs text-muted sm:w-40">Created {timeAgo(k.created_at)}</p>
                    <p className="text-xs text-muted sm:w-40">{k.last_used_at ? `Last used ${timeAgo(k.last_used_at)}` : <Badge>Never used</Badge>}</p>
                    <Button size="sm" variant="danger" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => setRevoke(k)} className="self-start sm:self-auto">
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {(list.data?.length ?? 0) >= 10 && <p className="mt-2 text-xs text-faint">Ten active keys is the limit. Revoke one to make another.</p>}
          </div>
        </Card>

        <Card className="p-5">
          <CardHeader title="Try it" description="List this assistant’s documents. Replace the placeholder with a secret key you created." />
          <div className="mt-4">
            <CopySnippet code={curl} label="Copy" />
          </div>
        </Card>
      </div>

      <Modal
        open={rotateOpen}
        onClose={() => setRotateOpen(false)}
        title="Rotate the publishable key?"
        description="The current key stops working straight away. Your website shows no chat until the snippet there has the new key."
        footer={
          <>
            <Button variant="quiet" onClick={() => setRotateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={rotating}
              onClick={async () => {
                setRotating(true);
                try {
                  await post(`/api/bots/${bot.id}/rotate-key`);
                  await qc.invalidateQueries({ queryKey: keys.bot(bot.id) });
                  setRotateOpen(false);
                  toast.success('New key ready', 'Update the snippet on your website with it.');
                } catch (e) {
                  toast.error('Could not rotate the key', (e as Error).message);
                } finally {
                  setRotating(false);
                }
              }}
            >
              Rotate key
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">Rotate when the key was put on a website you no longer trust. The chat page and this dashboard keep working.</p>
      </Modal>

      <Modal
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          setCreated(null);
          setName('');
        }}
        title={created ? 'Copy your secret key now' : 'New secret key'}
        description={created ? 'This is the only time it is shown. We keep a fingerprint of it, not the key itself.' : 'Name it after where it will be used.'}
        footer={
          created ? (
            <Button
              onClick={() => {
                setCreateOpen(false);
                setCreated(null);
                setName('');
              }}
            >
              I have copied it
            </Button>
          ) : (
            <>
              <Button variant="quiet" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="new-key-form"
                loading={creating}
              >
                Create key
              </Button>
            </>
          )
        }
      >
        {created ? (
          <div>
            <p className="mb-2 text-xs font-semibold text-muted">{created.name}</p>
            <div className="flex flex-col gap-2 rounded-xl border border-accent/50 bg-elev p-2 pl-3 sm:flex-row sm:items-center">
              <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-text">{created.key}</code>
              <CopyButton value={created.key} label="Copy the secret key" />
            </div>
            <p className="mt-3 rounded-lg bg-warning/10 px-3 py-2 text-xs text-text">You will not see this key again. If you lose it, revoke it and create a new one.</p>
          </div>
        ) : (
          <form
            id="new-key-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setCreating(true);
              try {
                const res = await post<{ name: string; key: string }>('/api/keys', { name: name.trim() || 'Server key' });
                setCreated({ name: res.name, key: res.key });
                await qc.invalidateQueries({ queryKey: keys.keys });
              } catch (err) {
                toast.error('Could not create the key', (err as Error).message);
              } finally {
                setCreating(false);
              }
            }}
          >
            <Field label="Key name" hint="For example: Website backend, Inventory sync.">
              {(p) => <Input {...p} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Server key" autoFocus />}
            </Field>
          </form>
        )}
      </Modal>

      <Modal
        open={!!revoke}
        onClose={() => setRevoke(null)}
        title={`Revoke “${revoke?.name ?? ''}”?`}
        description="Anything using this key stops working at once. This cannot be undone."
        footer={
          <>
            <Button variant="quiet" onClick={() => setRevoke(null)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={revoking}
              onClick={async () => {
                if (!revoke) return;
                setRevoking(true);
                try {
                  await del(`/api/keys/${revoke.id}`);
                  qc.setQueryData<SecretKeyRow[]>(keys.keys, (l) => (l ?? []).filter((k) => k.id !== revoke.id));
                  toast.success('Key revoked');
                  setRevoke(null);
                } catch (e) {
                  toast.error('Could not revoke the key', (e as Error).message);
                } finally {
                  setRevoking(false);
                }
              }}
            >
              Revoke key
            </Button>
          </>
        }
      >
        <p className="font-mono text-sm text-muted">{revoke?.prefix}…</p>
      </Modal>
    </div>
  );
}
