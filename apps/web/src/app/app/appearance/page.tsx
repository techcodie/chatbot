'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { THEME_PRESETS, type Appearance, type Palette, type QuickButton, type ThemePresetId } from '@sutra/shared';
import { ArrowDown, ArrowUp, Check, Globe, Moon, Plus, Sun, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MatchWebsiteCard } from '@/components/dashboard/appearance-match';
import { AppearancePreview } from '@/components/dashboard/appearance-preview';
import { StyleCard } from '@/components/dashboard/appearance-style';
import { PageHeader } from '@/components/dashboard/shell';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/field';
import { Segmented } from '@/components/ui/overlay';
import { useToast } from '@/components/ui/toast';
import { api, patch } from '@/lib/api';
import { withStyleDefaults } from '@/lib/appearance';
import { keys, useBot } from '@/lib/bot-context';
import type { Bot, BotSettings, Category } from '@/lib/types';

interface Draft {
  appearance: Appearance;
  quickButtons: QuickButton[];
  suggestions: string[];
}

const PRESETS = Object.values(THEME_PRESETS);
const newId = () => Math.random().toString(36).slice(2, 10);

function fromBot(bot: Bot): Draft {
  const s = bot.settings;
  return { appearance: withStyleDefaults(s.appearance), quickButtons: (s.quickButtons ?? []).map((b) => ({ ...b })), suggestions: [...(s.suggestions ?? [])] };
}

function buttonProblem(b: QuickButton): string | null {
  if (!b.label.trim()) return 'Give the button a label.';
  if (b.action === 'answer' && !b.value.trim()) return 'Write the question this button asks.';
  if (b.action === 'link' && !/^https?:\/\/\S+\.\S+/.test(b.value.trim())) return 'Use a full web address starting with https://';
  return null;
}

/** The website's own colours ("Match my website"), if a look uses them. */
type SiteColours = { palette: Palette; accent: string };

function siteColours(a: Appearance): SiteColours | null {
  return a.palette ? { palette: a.palette, accent: a.accent } : null;
}

/** One choice in the Fabric card: a strip of its background, surface and accent, its name and a line about it. */
function FabricTile({ on, name, description, colours, icon, mode, onPick }: { on: boolean; name: string; description: string; colours: [string, string, string]; icon?: ReactNode; mode?: 'dark' | 'light'; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={`relative rounded-xl border p-3 text-left transition-colors ${on ? 'stitched border-accent/50 bg-accent-soft' : 'border-line hover:border-line-strong'}`}
    >
      <span className="flex h-12 overflow-hidden rounded-lg border border-black/10" aria-hidden="true">
        <span className="flex-[3]" style={{ background: colours[0] }} />
        <span className="flex-[2]" style={{ background: colours[1] }} />
        <span className="flex-1" style={{ background: colours[2] }} />
      </span>
      <span className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-text">
        {icon}
        {name}
        {on && <Check size={14} className="text-accent-text" aria-hidden="true" />}
        {mode && (
          <span className="ml-auto inline-flex items-center gap-1 text-2xs font-semibold text-muted">
            {mode === 'dark' ? <Moon size={11} aria-hidden="true" /> : <Sun size={11} aria-hidden="true" />}
            {mode === 'dark' ? 'Dark' : 'Light'}
          </span>
        )}
      </span>
      <span className="mt-0.5 block text-xs text-muted">{description}</span>
    </button>
  );
}

/** The logo as the chat will show it: the image, or the first letter of the name while there is none (or it does not load). */
function LogoThumb({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const ok = url && /^https:\/\/\S+$/.test(url) && url !== failed ? url : null;
  return (
    <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line-strong bg-elev text-base font-semibold text-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {ok ? <img src={ok} alt="" className="h-full w-full object-cover" onError={() => setFailed(ok)} /> : (name.trim()[0] ?? 'A').toUpperCase()}
    </span>
  );
}

export default function AppearancePage() {
  const { bot } = useBot();
  const qc = useQueryClient();
  // The collections, so the preview's welcome lists them as the chat does.
  const cats = useQuery({ queryKey: keys.cats(bot.id), queryFn: () => api<Category[]>(`/api/bots/${bot.id}/categories`) });
  const previewCats = useMemo(() => (cats.data ?? []).map((c) => ({ id: c.id, name: c.name, swatch: c.swatch })), [cats.data]);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => fromBot(bot));
  const [saved, setSaved] = useState<Draft>(() => fromBot(bot));
  const [saving, setSaving] = useState(false);
  const [newSuggestion, setNewSuggestion] = useState('');
  // The website's colours as they were when a fabric replaced them, so the "Your website" tile can bring them back.
  const [shelved, setShelved] = useState<SiteColours | null>(null);

  // Another tab or the switcher changed the bot: start from its settings.
  useEffect(() => {
    setDraft(fromBot(bot));
    setSaved(fromBot(bot));
    setShelved(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const a = draft.appearance;
  const setA = (p: Partial<Appearance>) => setDraft((d) => ({ ...d, appearance: { ...d.appearance, ...p } }));
  const preset = THEME_PRESETS[a.preset];
  const customAccent = a.accent.toLowerCase() !== preset.accent.toLowerCase();
  const accentHint = a.palette ? 'From your website, or one you pick. Links are adjusted to stay readable.' : customAccent ? 'Custom colour. Links are adjusted to stay readable.' : `The ${preset.name} accent.`;
  const logoProblem = a.logoUrl && !/^https:\/\/\S+$/.test(a.logoUrl) ? 'Use an image address that starts with https://' : null;
  const problems = draft.quickButtons.map(buttonProblem);
  // The server keeps the old words when the pill's are empty, so an empty pill cannot be saved.
  const pillProblem = a.launcher === 'pill' && !a.launcherLabel.trim();
  const invalid = !a.botName.trim() || !!logoProblem || problems.some(Boolean) || !/^#[0-9a-f]{6}$/i.test(a.accent) || pillProblem;

  // The "Your website" tile: the website's colours in use, else the ones a fabric replaced.
  const site = siteColours(a) ?? shelved;

  // A fabric brings its own colours, so the website's palette is set aside (the accent stays if the owner chose one).
  const pickPreset = (id: ThemePresetId) => {
    const p = THEME_PRESETS[id];
    if (a.palette) setShelved(siteColours(a));
    setA({ preset: id, mode: p.mode, accent: customAccent ? a.accent : p.accent, palette: null });
  };

  const pickWebsite = () => {
    if (a.palette || !shelved) return;
    setA({ palette: shelved.palette, accent: shelved.accent, mode: shelved.palette.mode });
  };

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    const key = keys.bot(bot.id);
    const before = qc.getQueryData<Bot>(key);
    const settings: Partial<BotSettings> = { appearance: { ...draft.appearance, logoUrl: draft.appearance.logoUrl?.trim() || null }, quickButtons: draft.quickButtons, suggestions: draft.suggestions.filter((s) => s.trim()) };
    // Optimistic: the rest of the dashboard sees the new look straight away.
    if (before) qc.setQueryData<Bot>(key, { ...before, settings: { ...before.settings, ...settings } as BotSettings });
    try {
      const res = await patch<{ settings: BotSettings }>(`/api/bots/${bot.id}`, { settings });
      const next = { appearance: withStyleDefaults(res.settings.appearance), quickButtons: res.settings.quickButtons, suggestions: res.settings.suggestions };
      if (before) qc.setQueryData<Bot>(key, { ...before, settings: res.settings });
      setSaved(next);
      setDraft(next);
      toast.success('Appearance saved', 'Your website shows the new look the next time the chat opens.');
    } catch (e) {
      if (before) qc.setQueryData<Bot>(key, before);
      toast.error('Could not save', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const setButton = (i: number, p: Partial<QuickButton>) => setDraft((d) => ({ ...d, quickButtons: d.quickButtons.map((b, j) => (j === i ? { ...b, ...p } : b)) }));
  const moveButton = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      const list = [...d.quickButtons];
      const j = i + dir;
      if (j < 0 || j >= list.length) return d;
      [list[i], list[j]] = [list[j]!, list[i]!];
      return { ...d, quickButtons: list };
    });

  return (
    <div className="animate-rise pb-24">
      <PageHeader eyebrow="Website" title="Appearance" description="Choose how the chat looks and what it offers first. The preview changes as you type; visitors see it once you save." />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <div id="match-website" className="scroll-mt-24">
            <MatchWebsiteCard key={bot.id} botId={bot.id} domains={bot.allowedDomains} follow={a.follow} onFollow={(follow) => setA({ follow })} onApply={setA} />
          </div>

          <Card className="p-5">
            <CardHeader title="Fabric" description="Tested themes named after fabrics, each light or dark. Every text colour stays readable on its background." />
            <div className="mt-4 grid grid-cols-2 gap-3">
              {/* The tiles form the choice; the last cell, while no website colours are known, leads to Match my website. */}
              <div role="radiogroup" aria-label="Theme" className="contents">
                {site && (
                  <FabricTile
                    on={!!a.palette}
                    name="Your website"
                    description="Your website’s own colours, with every text colour kept readable."
                    colours={[site.palette.bg, site.palette.surface, site.accent]}
                    icon={<Globe size={14} className="shrink-0 text-muted" aria-hidden="true" />}
                    mode={site.palette.mode}
                    onPick={pickWebsite}
                  />
                )}
                {PRESETS.map((p) => (
                  <FabricTile key={p.id} on={!a.palette && a.preset === p.id} name={p.name} description={p.description} colours={[p.bg, p.surface, p.accent]} mode={p.mode} onPick={() => pickPreset(p.id)} />
                ))}
              </div>
              {!site && (
                <button
                  type="button"
                  onClick={() => {
                    const box = document.getElementById('match-website');
                    box?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
                    box?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
                  }}
                  className="flex flex-col justify-between rounded-xl border border-dashed border-line-strong p-3 text-left transition-colors hover:border-accent/50 hover:bg-accent-soft"
                >
                  <span className="flex h-12 items-center justify-center rounded-lg bg-elev text-muted" aria-hidden="true">
                    <Globe size={20} />
                  </span>
                  <span className="mt-2 block text-sm font-semibold text-text">Your website’s colours</span>
                  <span className="mt-0.5 block text-xs text-muted">Read them from your website with Match my website.</span>
                </button>
              )}
            </div>
            <div className="mt-5 grid gap-4">
              <Field label="Accent colour" hint={accentHint}>
                {(p) => (
                  <div className="flex items-center gap-2">
                    <input type="color" aria-label="Pick the accent colour" value={/^#[0-9a-f]{6}$/i.test(a.accent) ? a.accent : preset.accent} onChange={(e) => setA({ accent: e.target.value })} className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-line-strong bg-elev p-1" />
                    <Input {...p} value={a.accent} maxLength={7} onChange={(e) => setA({ accent: e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}` })} className="font-mono" invalid={!/^#[0-9a-f]{6}$/i.test(a.accent)} />
                    {customAccent && !a.palette && (
                      <Button variant="quiet" size="sm" onClick={() => setA({ accent: preset.accent })}>
                        Reset
                      </Button>
                    )}
                  </div>
                )}
              </Field>
            </div>
          </Card>

          <StyleCard a={a} onChange={setA} />

          <Card className="p-5">
            <CardHeader title="Name and welcome" description="What visitors see at the top and first." />
            <div className="mt-4 grid gap-4">
              <Field label="Assistant name" error={!a.botName.trim() ? 'Give the assistant a name.' : null}>
                {(p) => <Input {...p} value={a.botName} maxLength={40} onChange={(e) => setA({ botName: e.target.value })} />}
              </Field>
              <Field label="Welcome line" hint={`${a.welcome.length}/160`}>
                {(p) => <Input {...p} value={a.welcome} maxLength={160} onChange={(e) => setA({ welcome: e.target.value })} placeholder="Namaste! Ask me about…" />}
              </Field>
              <Field label="Logo (optional)" hint="A square image address starting with https://. Match my website fills it in when it finds your logo. Leave empty to show the first letter." error={logoProblem}>
                {(p) => (
                  <div className="flex items-center gap-2">
                    <LogoThumb url={a.logoUrl?.trim() || null} name={a.botName} />
                    <Input {...p} value={a.logoUrl ?? ''} onChange={(e) => setA({ logoUrl: e.target.value || null })} placeholder="https://your-website.in/logo.png" />
                  </div>
                )}
              </Field>
              <div className="flex flex-col items-start gap-1.5">
                <span className="text-xs font-semibold text-muted">Chat button position</span>
                <Segmented
                  label="Chat button position"
                  value={a.position}
                  onChange={(v) => setA({ position: v })}
                  options={[
                    { id: 'left', label: 'Bottom left' },
                    { id: 'right', label: 'Bottom right' },
                  ]}
                />
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <CardHeader title="Quick buttons" description="Up to 6 one-tap shortcuts under the welcome line." />
            <ul className="mt-4 flex flex-col gap-3">
              {draft.quickButtons.map((b, i) => (
                <li key={b.id} className="rounded-xl border border-line bg-elev p-3">
                  <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
                    <Field label={`Button ${i + 1} label`}>{(p) => <Input {...p} value={b.label} maxLength={32} onChange={(e) => setButton(i, { label: e.target.value })} placeholder="Book a fitting" />}</Field>
                    <Field label="What it does">
                      {(p) => (
                        <Select {...p} value={b.action} onChange={(e) => setButton(i, { action: e.target.value as QuickButton['action'] })}>
                          <option value="answer">Asks a question</option>
                          <option value="link">Opens a link</option>
                          <option value="handoff">Talk to a person</option>
                        </Select>
                      )}
                    </Field>
                  </div>
                  {b.action !== 'handoff' && (
                    <Field className="mt-3" label={b.action === 'link' ? 'Web address' : 'Question it asks'} error={problems[i] && b.label.trim() ? problems[i] : null}>
                      {(p) => <Input {...p} value={b.value} maxLength={300} onChange={(e) => setButton(i, { value: e.target.value })} placeholder={b.action === 'link' ? 'https://your-website.in/contact' : 'How do I book a fitting?'} />}
                    </Field>
                  )}
                  {b.action === 'handoff' && <p className="mt-3 text-xs text-faint">Opens the “Talk to a person” form. Replies arrive in your Inbox.</p>}
                  <div className="mt-3 flex items-center justify-end gap-1">
                    <Button variant="quiet" size="sm" onClick={() => moveButton(i, -1)} disabled={i === 0} aria-label={`Move button ${i + 1} up`} icon={<ArrowUp size={14} />} />
                    <Button variant="quiet" size="sm" onClick={() => moveButton(i, 1)} disabled={i === draft.quickButtons.length - 1} aria-label={`Move button ${i + 1} down`} icon={<ArrowDown size={14} />} />
                    <Button variant="quiet" size="sm" onClick={() => setDraft((d) => ({ ...d, quickButtons: d.quickButtons.filter((_, j) => j !== i) }))} aria-label={`Remove button ${i + 1}`} icon={<Trash2 size={14} />}>
                      Remove
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              disabled={draft.quickButtons.length >= 6}
              icon={<Plus size={14} aria-hidden="true" />}
              onClick={() => setDraft((d) => ({ ...d, quickButtons: [...d.quickButtons, { id: newId(), label: '', action: 'answer', value: '' }] }))}
            >
              {draft.quickButtons.length >= 6 ? 'Six is the limit' : 'Add a button'}
            </Button>
          </Card>

          <Card className="p-5">
            <CardHeader title="Suggested questions" description="Up to 8. The widget shows the ones closest to the page the visitor is on." />
            <ul className="mt-4 flex flex-col gap-2">
              {draft.suggestions.map((s, i) => (
                <li key={i} className="flex items-center gap-2">
                  <label htmlFor={`sugg-${i}`} className="sr-only">
                    Suggested question {i + 1}
                  </label>
                  <Input id={`sugg-${i}`} value={s} maxLength={120} onChange={(e) => setDraft((d) => ({ ...d, suggestions: d.suggestions.map((x, j) => (j === i ? e.target.value : x)) }))} />
                  <Button variant="quiet" size="icon" aria-label={`Remove suggestion ${i + 1}`} onClick={() => setDraft((d) => ({ ...d, suggestions: d.suggestions.filter((_, j) => j !== i) }))}>
                    <Trash2 size={15} />
                  </Button>
                </li>
              ))}
            </ul>
            <form
              className="mt-3 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const v = newSuggestion.trim();
                if (!v || draft.suggestions.length >= 8) return;
                setDraft((d) => ({ ...d, suggestions: [...d.suggestions, v] }));
                setNewSuggestion('');
              }}
            >
              <label htmlFor="sugg-new" className="sr-only">
                New suggested question
              </label>
              <Input id="sugg-new" value={newSuggestion} maxLength={120} onChange={(e) => setNewSuggestion(e.target.value)} placeholder={draft.suggestions.length >= 8 ? 'Eight is the limit' : 'Add a question visitors often ask'} disabled={draft.suggestions.length >= 8} />
              <Button type="submit" variant="secondary" disabled={!newSuggestion.trim() || draft.suggestions.length >= 8} icon={<Plus size={14} aria-hidden="true" />}>
                Add
              </Button>
            </form>
          </Card>
        </div>

        <div className="min-w-0 xl:sticky xl:top-24">
          <Card className="p-4 sm:p-5">
            <AppearancePreview
              appearance={a}
              quickButtons={draft.quickButtons.filter((b) => b.label.trim())}
              suggestions={draft.suggestions.filter((s) => s.trim())}
              categories={previewCats}
              contact={bot.settings.contact?.enabled ?? true}
              voice={bot.settings.voice?.enabled ?? true}
              domain={bot.allowedDomains[0] ?? null}
              slug={bot.slug}
            />
          </Card>
        </div>
      </div>

      {dirty && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line-strong bg-elev/95 backdrop-blur-md animate-rise lg:left-[264px]" role="region" aria-label="Unsaved changes">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <p className="text-sm text-muted">
              <span className="mr-2 inline-block h-2 w-2 rounded-full bg-accent align-middle" aria-hidden="true" />
              Unsaved changes{invalid ? ': fix the highlighted fields first' : ''}
            </p>
            <div className="flex gap-2">
              <Button variant="quiet" onClick={() => setDraft(saved)} disabled={saving}>
                Discard
              </Button>
              <Button onClick={save} loading={saving} disabled={invalid}>
                Save
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
