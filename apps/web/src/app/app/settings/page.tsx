'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VoiceLang } from '@sutra/shared';
import { Activity, ExternalLink, ShieldAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { PageHeader } from '@/components/dashboard/shell';
import { UsageBar } from '@/components/dashboard/usage-bar';
import { Button, LinkButton } from '@/components/ui/button';
import { Badge, Card, CardHeader } from '@/components/ui/card';
import { StorageMeter } from '@/components/ui/charts';
import { Skeleton, SkeletonRows } from '@/components/ui/empty';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/field';
import { useToast } from '@/components/ui/toast';
import { api, formatBytes, patch, timeAgo } from '@/lib/api';
import { keys, useBot } from '@/lib/bot-context';
import type { Bot, BotSettings, StorageUsage } from '@/lib/types';

interface SystemInfo {
  models: { job: 'embed' | 'rerank' | 'qa' | 'stt'; state: 'off' | 'loading' | 'ready' | 'failed' }[];
  events: { kind: string; detail: string; created_at: string }[];
}

const MODEL_NAME: Record<SystemInfo['models'][number]['job'], { name: string; does: string }> = {
  embed: { name: 'Meaning search', does: 'Finds passages that say the same thing in other words.' },
  rerank: { name: 'Re-ranking', does: 'Reads the best passages closely to pick the answer.' },
  qa: { name: 'Pinpointing', does: 'Highlights the exact words that answer.' },
  stt: { name: 'Voice on our server', does: 'Turns speech into text for browsers without it.' },
};

const STATE: Record<SystemInfo['models'][number]['state'], { label: string; tone: 'success' | 'info' | 'danger' | 'neutral' }> = {
  ready: { label: 'Ready', tone: 'success' },
  loading: { label: 'Starting up', tone: 'info' },
  failed: { label: 'Not available', tone: 'danger' },
  off: { label: 'Off', tone: 'neutral' },
};

function Section({ id, title, description, children, onSave, canSave, saving }: { id?: string; title: string; description: ReactNode; children: ReactNode; onSave?: () => void; canSave?: boolean; saving?: boolean }) {
  return (
    <Card className="scroll-mt-24 p-5" id={id}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) onSave?.();
        }}
      >
        <CardHeader title={title} description={description} />
        <div className="mt-5">{children}</div>
        {onSave && (
          <div className="mt-5 flex items-center justify-end gap-3 border-t border-line pt-4">
            {canSave && <span className="text-xs text-faint">Unsaved changes</span>}
            <Button type="submit" loading={saving} disabled={!canSave}>
              Save
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

/** Saves one part of the bot's settings and keeps the cached bot in step. */
function useBotSettingsSaver() {
  const { bot } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  return async (settings: Partial<BotSettings>, what: string): Promise<boolean> => {
    try {
      const res = await patch<{ settings: BotSettings }>(`/api/bots/${bot.id}`, { settings });
      qc.setQueryData<Bot>(keys.bot(bot.id), (b) => (b ? { ...b, settings: res.settings } : b));
      toast.success(`${what} saved`);
      return true;
    } catch (e) {
      toast.error(`Could not save ${what.toLowerCase()}`, (e as Error).message);
      return false;
    }
  };
}

function WorkspaceSection() {
  const { me } = useBot();
  const qc = useQueryClient();
  const toast = useToast();
  const ws = me.workspace;
  const [name, setName] = useState(ws?.name ?? '');
  const [days, setDays] = useState(String(ws?.retentionDays ?? 90));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setName(ws?.name ?? '');
    setDays(String(ws?.retentionDays ?? 90));
  }, [ws?.name, ws?.retentionDays]);
  const n = Number(days);
  const daysOk = Number.isInteger(n) && n >= 1 && n <= 3650;
  const changed = name.trim() !== (ws?.name ?? '') || n !== ws?.retentionDays;
  return (
    <Section
      title="Workspace"
      description="Your shop or team, and how long visitor questions are kept."
      canSave={changed && daysOk && !!name.trim()}
      saving={saving}
      onSave={async () => {
        setSaving(true);
        try {
          await patch('/api/workspace', { name: name.trim(), retentionDays: n });
          await qc.invalidateQueries({ queryKey: keys.me });
          toast.success('Workspace saved');
        } catch (e) {
          toast.error('Could not save the workspace', (e as Error).message);
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Workspace name">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Keep visitor questions for" hint="Between 1 and 3,650 days. Older questions are cleared automatically within the hour." error={days && !daysOk ? 'Use a whole number of days from 1 to 3,650.' : null}>
          {(p) => (
            <div className="flex items-center gap-2">
              <div className="w-28">
                <Input {...p} type="number" inputMode="numeric" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
              </div>
              <span className="text-sm text-muted">days</span>
            </div>
          )}
        </Field>
      </div>
    </Section>
  );
}

function VoiceSection() {
  const { bot } = useBot();
  const save = useBotSettingsSaver();
  const [v, setV] = useState(bot.settings.voice);
  const [saving, setSaving] = useState(false);
  const serverSpeech = useServerSpeech();
  useEffect(() => setV(bot.settings.voice), [bot.settings.voice]);
  const changed = JSON.stringify(v) !== JSON.stringify(bot.settings.voice);
  return (
    <Section
      title="Voice"
      description="Visitors can tap the microphone and speak. Answers can be read aloud."
      canSave={changed}
      saving={saving}
      onSave={async () => {
        setSaving(true);
        await save({ voice: v }, 'Voice settings');
        setSaving(false);
      }}
    >
      <div className="flex flex-col gap-5">
        <Switch checked={v.enabled} onChange={(enabled) => setV({ ...v, enabled })} label="Let visitors speak their questions" description="Uses the browser’s own speech recognition, or our server where the browser has none." />
        <Field label="Spoken language" hint="Indian English understands local names and words best for most shops in India.">
          {(p) => (
            <Select {...p} value={v.lang} onChange={(e) => setV({ ...v, lang: e.target.value as VoiceLang })} disabled={!v.enabled}>
              <option value="en-IN">English (India)</option>
              <option value="en-US">English (United States)</option>
              <option value="en-GB">English (United Kingdom)</option>
            </Select>
          )}
        </Field>
        <Switch checked={v.handsFree} onChange={(handsFree) => setV({ ...v, handsFree })} label="Hands-free conversation" description="After an answer is read aloud, the microphone opens again for the next question." />
        <div>
          <Switch
            checked={(v.engine ?? 'auto') === 'server'}
            onChange={(on) => setV({ ...v, engine: on ? 'server' : 'auto' })}
            label="Keep voice on this server"
            description="Browser speech may send visitors' audio, and the answers it reads aloud, to the browser maker's service. With this on, the microphone uses this server, and answers are read aloud only with voices on the visitor's own device."
          />
          {v.engine === 'server' && !serverSpeech && (
            <p className="mt-2 text-xs text-faint">Server speech is switched off on this server, so the microphone is hidden while this is on.</p>
          )}
        </div>
      </div>
    </Section>
  );
}

/** "Keep voice on this server" hides the microphone when the server's own speech model is off or failed. */
function useServerSpeech(): boolean {
  const sys = useQuery({ queryKey: ['system'], queryFn: () => api<SystemInfo>('/api/system'), refetchInterval: 15_000 });
  const stt = sys.data?.models.find((m) => m.job === 'stt');
  return !stt || (stt.state !== 'off' && stt.state !== 'failed');
}

function ContactSection() {
  const { bot } = useBot();
  const save = useBotSettingsSaver();
  const [c, setC] = useState(bot.settings.contact);
  const [saving, setSaving] = useState(false);
  useEffect(() => setC(bot.settings.contact), [bot.settings.contact]);
  const changed = JSON.stringify(c) !== JSON.stringify(bot.settings.contact);
  const emailOk = !c.notifyEmail || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.notifyEmail.trim());
  return (
    <Section
      title="Talk to a person"
      description="When the documents have no answer, visitors can leave their name and number. You reply from the Inbox, live."
      canSave={changed && emailOk}
      saving={saving}
      onSave={async () => {
        setSaving(true);
        await save({ contact: { ...c, notifyEmail: c.notifyEmail.trim() } }, 'Contact settings');
        setSaving(false);
      }}
    >
      <div className="flex flex-col gap-5">
        <Switch checked={c.enabled} onChange={(enabled) => setC({ ...c, enabled })} label="Offer “Talk to a person”" description="Shown when an answer is not found, and on any quick button you set to it." />
        <Field label="What the form says" hint={`${c.prompt.length}/200`}>
          {(p) => <Textarea {...p} value={c.prompt} maxLength={200} rows={2} onChange={(e) => setC({ ...c, prompt: e.target.value })} disabled={!c.enabled} placeholder="Leave your number and we will call you back within the day." />}
        </Field>
        <Field label="Email me new conversations at" hint="Optional. You also see them in the Inbox." error={emailOk ? null : 'That email address does not look right.'}>
          {(p) => <Input {...p} type="email" value={c.notifyEmail} onChange={(e) => setC({ ...c, notifyEmail: e.target.value })} disabled={!c.enabled} placeholder="you@yourshop.in" />}
        </Field>
      </div>
    </Section>
  );
}

function SynonymsSection() {
  const { bot } = useBot();
  const save = useBotSettingsSaver();
  const [text, setText] = useState(bot.settings.synonyms);
  const [saving, setSaving] = useState(false);
  useEffect(() => setText(bot.settings.synonyms), [bot.settings.synonyms]);
  const groups = text
    .split('\n')
    .map((l) => l.split(',').map((w) => w.trim()).filter(Boolean))
    .filter((g) => g.length > 1);
  return (
    <Section
      title="Words that mean the same"
      description="Teach the words your customers use. One group per line, separated by commas. Common costume words are built in."
      canSave={text !== bot.settings.synonyms}
      saving={saving}
      onSave={async () => {
        setSaving(true);
        await save({ synonyms: text }, 'Synonyms');
        setSaving(false);
      }}
    >
      <Field label="Synonym groups" hint={`${groups.length} group${groups.length === 1 ? '' : 's'}. Saving clears cached answers so the change applies at once.`}>
        {(p) => <Textarea {...p} value={text} maxLength={5000} rows={6} onChange={(e) => setText(e.target.value)} className="font-mono text-[13px]" placeholder={'lehenga, lehnga, ghagra\nkurta, kurti\nrent, hire'} spellCheck={false} />}
      </Field>
    </Section>
  );
}

function StorageSection() {
  const s = useQuery({ queryKey: keys.storage, queryFn: () => api<StorageUsage>('/api/storage') });
  return (
    <Section id="storage" title="Storage" description="What this workspace keeps, and how much room is left.">
      {!s.data ? (
        s.error ? (
          <div className="flex items-center justify-between gap-3 text-sm text-muted">
            <span>{(s.error as Error).message}</span>
            <Button size="sm" variant="secondary" onClick={() => s.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <Skeleton className="h-24" />
        )
      ) : (
        <>
          <StorageMeter
            quota={s.data.quota}
            parts={[
              { label: 'Original files', value: s.data.files, slot: 1, hint: 'Each file stored once, compressed where it helps' },
              { label: 'Readable text', value: s.data.text, slot: 2, hint: 'Compressed in the database' },
              { label: 'Search data', value: s.data.search, slot: 3, hint: 'Word and meaning indexes' },
            ]}
          />
          {s.data.plan && (
            <div className="mt-5 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
              <UsageBar
                label="Your plan's file storage"
                used={s.data.plan.storageUsed}
                limit={s.data.plan.storageLimit}
                text={`File storage: ${formatBytes(s.data.plan.storageUsed)} of ${formatBytes(s.data.plan.storageLimit)}`}
              />
              <UsageBar
                label="Your plan's text pages"
                used={s.data.plan.pagesUsed}
                limit={s.data.plan.pagesLimit}
                text={`Text pages: ${s.data.plan.pagesUsed.toLocaleString('en-IN')} of ${s.data.plan.pagesLimit.toLocaleString('en-IN')}`}
              />
            </div>
          )}
          <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
            {s.data.documents} document{s.data.documents === 1 ? '' : 's'} in this workspace. The built-in library ({formatBytes(s.data.library.files + s.data.library.text + s.data.library.search)}) is stored once for everyone and is not counted here.
          </p>
        </>
      )}
    </Section>
  );
}

/** The owner's data as one file. A plain link, so the browser streams the download. */
function ExportSection() {
  return (
    <Section title="Export your data" description="Your FAQs, leads, questions and the list of your documents, as one file. It works at any time, also while your workspace is paused.">
      <LinkButton href="/api/export" download variant="secondary">
        Download export
      </LinkButton>
    </Section>
  );
}

function SystemSection() {
  const sys = useQuery({ queryKey: ['system'], queryFn: () => api<SystemInfo>('/api/system'), refetchInterval: 15_000 });
  return (
    <Section
      title="System status"
      description={
        <>
          The models that answer questions run on Sutra’s own server.{' '}
          <a href="/readyz" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent-text hover:underline">
            Full health check <ExternalLink size={12} aria-hidden="true" />
          </a>
        </>
      }
    >
      {!sys.data ? (
        sys.error ? (
          <p className="text-sm text-muted">{(sys.error as Error).message}</p>
        ) : (
          <SkeletonRows rows={3} />
        )
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2">
            {sys.data.models.map((m) => (
              <li key={m.job} className="flex items-start justify-between gap-3 rounded-xl border border-line bg-elev p-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-text">{MODEL_NAME[m.job]?.name ?? m.job}</p>
                  <p className="text-xs text-faint">{MODEL_NAME[m.job]?.does}</p>
                </div>
                <Badge tone={STATE[m.state]?.tone ?? 'neutral'}>{STATE[m.state]?.label ?? m.state}</Badge>
              </li>
            ))}
          </ul>
          {sys.data.models.some((m) => m.state === 'failed') && <p className="mt-3 text-xs text-muted">While a model is not available, answers still come from keyword search, so visitors are never left without a reply.</p>}
          <div className="mt-5">
            <p className="mb-2 flex items-center gap-1.5 text-2xs font-bold uppercase tracking-[0.12em] text-faint">
              <Activity size={13} aria-hidden="true" /> Recent events
            </p>
            {sys.data.events.length === 0 ? (
              <p className="text-sm text-faint">Nothing to report.</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {sys.data.events.map((e, i) => (
                  <li key={i} className="flex flex-col gap-0.5 px-3 py-2 text-sm sm:flex-row sm:items-center sm:gap-3">
                    <span className="font-mono text-xs text-faint sm:w-36">{e.kind}</span>
                    <span className="min-w-0 flex-1 text-text">{e.detail}</span>
                    <span className="text-xs text-faint">{timeAgo(e.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

interface AiPluginStatus {
  enabled: boolean;
  provider: string | null;
  model: string | null;
}

/** Shown only when the people who run this server have switched the optional AI plugin on. Read-only. */
function AiPluginNotice() {
  const s = useQuery({ queryKey: ['ai-plugin'], queryFn: () => api<AiPluginStatus>('/api/ai-plugin'), staleTime: 5 * 60_000 });
  if (!s.data?.enabled) return null;
  const host = s.data.provider ?? 'an outside AI service';
  return (
    <Card className="border-warning/40 p-5" role="note" aria-labelledby="ai-plugin-title">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-warning/14 text-warning">
          <ShieldAlert size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="ai-plugin-title" className="text-lg font-semibold text-text">
              AI summaries are on
            </h3>
            <Badge tone="warning">Set on the server</Badge>
          </div>
          <p className="mt-2 text-sm font-semibold text-text">
            Visitor questions and the matching passages from your documents are sent to <span className="break-all font-mono">{host}</span>. Free hosted tiers may keep or train on what they receive.
          </p>
          <p className="mt-2 text-sm text-muted">
            An AI model{s.data.model ? ` (${s.data.model})` : ''} rewrites the passages into a short answer that cites them, shown above the passages themselves. When the service is slow or fails, visitors get the usual answer. The people who run this Sutra server set this switch; it cannot be changed here.
          </p>
        </div>
      </div>
    </Card>
  );
}

export default function SettingsPage() {
  return (
    <div className="animate-rise">
      <PageHeader eyebrow="Website" title="Settings" description="Each section saves on its own." />
      <div className="grid gap-4">
        <AiPluginNotice />
        <WorkspaceSection />
        <div className="grid gap-4 lg:grid-cols-2">
          <VoiceSection />
          <ContactSection />
        </div>
        <SynonymsSection />
        <StorageSection />
        <ExportSection />
        <SystemSection />
      </div>
    </div>
  );
}
