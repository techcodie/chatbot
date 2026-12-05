'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, ExternalLink, Globe, Plus, Printer, Send, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { CopySnippet } from '@/components/copy-snippet';
import { PageHeader } from '@/components/dashboard/shell';
import { Button, LinkButton } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/empty';
import { Field, Input, Select } from '@/components/ui/field';
import { Tabs } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, patch, post } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import { withStyleDefaults } from '@/lib/appearance';
import { drawCounterCard } from '@/lib/counter-card';
import type { Bot } from '@/lib/types';

interface InstallInfo {
  snippet: string;
  shareUrl: string;
  steps: Record<string, string[]>;
}

const PLATFORMS = [
  { id: 'html', label: 'HTML' },
  { id: 'wordpress', label: 'WordPress' },
  { id: 'shopify', label: 'Shopify' },
  { id: 'wix', label: 'Wix' },
  { id: 'react', label: 'React / Next.js' },
] as const;
type Platform = (typeof PLATFORMS)[number]['id'];

/** Same rule the server applies: host[:port], optionally "*." for every subdomain. */
function normalize(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/\/.*$/, '');
}
const VALID = /^(\*\.)?[a-z0-9.-]+(:\d+)?$/;

function Step({ n, title, description, done, last, children }: { n: number; title: string; description: ReactNode; done?: boolean; last?: boolean; children: ReactNode }) {
  return (
    <li className="relative grid grid-cols-[40px_minmax(0,1fr)] gap-x-4 pb-10 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute bottom-0 left-[19px] top-11 border-l-2 border-dashed border-accent/35" />}
      <span className={`relative z-10 flex h-10 w-10 items-center justify-center rounded-full border-2 font-display text-lg font-semibold ${done ? 'border-accent bg-accent text-on-accent' : 'border-accent/60 bg-surface text-accent-text'}`} aria-hidden="true">
        {done ? <Check size={18} strokeWidth={3} /> : n}
      </span>
      <div className="min-w-0 pt-1">
        <h2 className="text-xl font-semibold">
          <span className="sr-only">Step {n}: </span>
          {title}
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">{description}</p>
        <div className="mt-4">{children}</div>
      </div>
    </li>
  );
}

function Domains({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [list, setList] = useState<string[]>(bot.allowedDomains);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => setList(bot.allowedDomains), [bot.allowedDomains]);
  const dirty = JSON.stringify(list) !== JSON.stringify(bot.allowedDomains);
  const add = () => {
    const d = normalize(input);
    if (!d) return;
    if (!VALID.test(d)) return setError('Write just the address, like shop.in, www.shop.in, *.shop.in or localhost:3000.');
    if (list.includes(d)) return setError('That website is already on the list.');
    if (list.length >= 20) return setError('Twenty websites is the limit.');
    setList([...list, d]);
    setInput('');
    setError(null);
  };
  const save = async () => {
    setSaving(true);
    try {
      const res = await patch<{ allowedDomains: string[] }>(`/api/bots/${bot.id}`, { allowedDomains: list });
      qc.setQueryData<Bot>(keys.bot(bot.id), (b) => (b ? { ...b, allowedDomains: res.allowedDomains } : b));
      setList(res.allowedDomains);
      toast.success('Websites saved', 'The assistant now answers on these websites.');
    } catch (e) {
      toast.error('Could not save', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card className="p-5">
      {list.length === 0 ? (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-text">No websites yet, so the assistant only works inside this dashboard and on its own chat page.</p>
      ) : (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label="Allowed websites">
          {list.map((d) => (
            <li key={d} className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-elev py-1 pl-3 pr-1 text-sm">
              <Globe size={13} className="text-faint" aria-hidden="true" />
              <span className="font-mono text-[13px] text-text">{d}</span>
              <button type="button" onClick={() => setList(list.filter((x) => x !== d))} className="inline-flex h-6 w-6 items-center justify-center rounded-full text-faint hover:bg-surface-2 hover:text-text" aria-label={`Remove ${d}`}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-start"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Field label="Add a website" error={error} hint="shop.in also covers www.shop.in. For testing on your computer, add localhost with its port, like localhost:3000." className="flex-1">
          {(p) => <Input {...p} value={input} onChange={(e) => setInput(e.target.value)} placeholder="your-website.in" autoCapitalize="none" spellCheck={false} />}
        </Field>
        <Button type="submit" variant="secondary" className="sm:mt-[25px]" icon={<Plus size={14} aria-hidden="true" />} disabled={!input.trim()}>
          Add
        </Button>
      </form>
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-line pt-4">
        {dirty && (
          <Button variant="quiet" onClick={() => setList(bot.allowedDomains)} disabled={saving}>
            Undo changes
          </Button>
        )}
        <Button onClick={save} loading={saving} disabled={!dirty}>
          Save websites
        </Button>
      </div>
    </Card>
  );
}

function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-xl border border-line-strong bg-elev p-1.5 pl-3">
      <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text">{value}</span>
      <Button
        size="sm"
        variant="secondary"
        aria-label={label}
        icon={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
          } catch {
            // The text stays visible and selectable.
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
    </div>
  );
}

export default function InstallPage() {
  const { bot, me } = useBot();
  const toast = useToast();
  const info = useQuery({ queryKey: ['install', bot.id, bot.publishableKey], queryFn: () => api<InstallInfo>(`/api/bots/${bot.id}/install`) });
  const [platform, setPlatform] = useState<Platform>('html');
  const [devEmail, setDevEmail] = useState('');
  const [devPlatform, setDevPlatform] = useState<Platform>('html');
  const [sending, setSending] = useState(false);
  // The counter card, once drawn: shown beside the QR and downloaded.
  const [card, setCard] = useState<string | null>(null);
  const [carding, setCarding] = useState(false);
  useEffect(() => () => (card ? URL.revokeObjectURL(card) : undefined), [card]);
  const makeCard = async () => {
    if (!info.data) return;
    setCarding(true);
    try {
      const blob = await drawCounterCard({ appearance: withStyleDefaults(bot.settings.appearance), qrUrl: `/api/bots/${bot.id}/qr.svg`, shareUrl: info.data.shareUrl });
      const url = URL.createObjectURL(blob);
      setCard(url);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${bot.slug}-counter-card.png`;
      a.click();
      toast.success('Counter card ready', 'An A6 card at print quality. Print it at the counter, or send it to a print shop.');
    } catch (err) {
      toast.error('Could not make the card', (err as Error).message);
    } finally {
      setCarding(false);
    }
  };

  return (
    <div className="animate-rise">
      <PageHeader eyebrow="Website" title="Install" description="Three steps to put the assistant on your website, or share it as its own page." />
      <ol className="mt-2">
        <Step n={1} title="Allow your websites" done={bot.allowedDomains.length > 0} description="Your key only works on the websites listed here, so nobody can borrow it for theirs.">
          <Domains bot={bot} />
        </Step>

        <Step n={2} title="Paste the snippet" description="One snippet, the same for every page. Pick where your website is built for the exact clicks.">
          <Card className="p-5">
            <div className="-mx-1 overflow-x-auto px-1">
              <Tabs label="Website platform" tabs={PLATFORMS.map((p) => ({ id: p.id, label: p.label }))} value={platform} onChange={setPlatform} />
            </div>
            {!info.data ? (
              info.error ? (
                <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted">
                  <span>The install steps could not load. {(info.error as Error).message}</span>
                  <Button size="sm" variant="secondary" onClick={() => info.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : (
                <div className="mt-4 flex flex-col gap-3">
                  <Skeleton className="h-16" />
                  <Skeleton className="h-28" />
                </div>
              )
            ) : (
              <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
                <ol className="flex flex-col gap-3">
                  {(info.data.steps[platform] ?? []).map((s, i) => (
                    <li key={i} className="flex gap-3 text-sm leading-6 text-text">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent-text">{i + 1}</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ol>
                <div className="min-w-0">
                  <CopySnippet code={info.data.snippet} />
                  <p className="mt-2 text-xs text-faint">The key in the snippet is a publishable key: safe in page source, locked to your websites, and not an AI key.</p>
                </div>
              </div>
            )}
          </Card>
        </Step>

        <Step n={3} title="Share it anywhere" last description="No website? The assistant also has its own page. Put the link in your Instagram bio or print the QR code at the counter.">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <Card className="p-5">
              <h3 className="text-sm font-semibold text-text">Chat page</h3>
              <div className="mt-3">{info.data ? <CopyLine value={info.data.shareUrl} label="Copy the chat page link" /> : <Skeleton className="h-11" />}</div>
              {info.data && (
                <a href={info.data.shareUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-accent-text hover:underline">
                  Open the chat page <ExternalLink size={12} aria-hidden="true" />
                </a>
              )}
              <div className="mt-6 border-t border-line pt-5">
                <h3 className="text-sm font-semibold text-text">Send to my developer</h3>
                <p className="mt-1 text-xs text-muted">They get the snippet and the steps for your platform by email, from {me.user.name}.</p>
                <form
                  className="mt-3 grid gap-3 sm:grid-cols-[1fr_150px_auto] sm:items-end"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setSending(true);
                    try {
                      await post(`/api/bots/${bot.id}/send-instructions`, { email: devEmail.trim(), platform: devPlatform });
                      toast.success('Instructions sent', `${devEmail.trim()} has the snippet and the ${PLATFORMS.find((p) => p.id === devPlatform)?.label} steps.`);
                      setDevEmail('');
                    } catch (err) {
                      toast.error('Could not send', (err as Error).message);
                    } finally {
                      setSending(false);
                    }
                  }}
                >
                  <Field label="Developer’s email">{(p) => <Input {...p} type="email" required value={devEmail} onChange={(e) => setDevEmail(e.target.value)} placeholder="dev@agency.in" />}</Field>
                  <Field label="Platform">
                    {(p) => (
                      <Select {...p} value={devPlatform} onChange={(e) => setDevPlatform(e.target.value as Platform)}>
                        {PLATFORMS.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Button type="submit" loading={sending} disabled={!devEmail.trim()} icon={<Send size={14} aria-hidden="true" />}>
                    Send
                  </Button>
                </form>
              </div>
            </Card>
            <Card className="flex flex-col items-center p-5 text-center">
              <h3 className="self-start text-sm font-semibold text-text">QR code</h3>
              <div className="mt-3 rounded-2xl border border-line bg-[#fbf7ee] p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/bots/${bot.id}/qr.svg`} alt={`QR code that opens the ${bot.settings.appearance.botName} chat page`} width={176} height={176} className="h-44 w-44" />
              </div>
              <p className="mt-3 text-xs text-muted">Scan with a phone camera to open the chat page.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <LinkButton href={`/api/bots/${bot.id}/qr.png`} download={`${bot.slug}-qr.png`} variant="secondary" size="sm" icon={<Download size={14} aria-hidden="true" />}>
                  Download PNG
                </LinkButton>
                <LinkButton href={`/api/bots/${bot.id}/qr.svg`} download={`${bot.slug}-qr.svg`} variant="quiet" size="sm">
                  SVG for print
                </LinkButton>
              </div>
              <div className="mt-5 w-full border-t border-line pt-4">
                <Button variant="secondary" size="sm" loading={carding} disabled={!info.data} icon={<Printer size={14} aria-hidden="true" />} onClick={() => void makeCard()}>
                  Print a counter card
                </Button>
                <p className="mt-2 text-xs text-muted">An A6 card with your assistant’s name and colours, the QR code and the page address, so customers know what scanning does.</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {card && <img src={card} alt="The counter card" className="mx-auto mt-3 w-40 rounded-md border border-line shadow-sm" />}
              </div>
            </Card>
          </div>
        </Step>
      </ol>
    </div>
  );
}
