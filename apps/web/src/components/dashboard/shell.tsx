'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpenText,
  CircleHelp,
  Code2,
  CreditCard,
  FileStack,
  FlaskConical,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessagesSquare,
  Palette,
  Search,
  Settings,
  Shapes,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LogoMark, ThemeToggle } from '@/components/brand';
import { Kbd } from '@/components/ui/card';
import { api, formatBytes, post } from '@/lib/api';
import { useBilling } from '@/lib/billing';
import { keys, useBot } from '@/lib/bot-context';
import { BillingBanner } from './billing-banner';
import type { LeadRow, QuestionRow, SearchResults, StorageUsage } from '@/lib/types';

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  count?: number;
}

function useNav(): { group: string; items: NavItem[] }[] {
  const { bot } = useBot();
  const unanswered = useQuery({ queryKey: keys.questions(bot.id, 'unanswered'), queryFn: () => api<QuestionRow[]>(`/api/bots/${bot.id}/questions?filter=unanswered`) });
  const leads = useQuery({ queryKey: keys.leads(bot.id), queryFn: () => api<LeadRow[]>(`/api/bots/${bot.id}/leads`) });
  const waiting = (leads.data ?? []).filter((l) => l.status === 'open' && l.last_sender === 'visitor').length;
  const billing = useBilling();
  // Shown only while the server runs plans; an unknown mode (still loading) hides it rather than flashing it.
  const account = billing.data && billing.data.mode !== 'off' ? [{ group: 'Account', items: [{ href: '/app/billing', label: 'Plan and billing', icon: CreditCard }] }] : [];
  return [
    {
      group: 'Assistant',
      items: [
        { href: '/app', label: 'Overview', icon: LayoutDashboard },
        { href: '/app/documents', label: 'Documents', icon: FileStack },
        { href: '/app/categories', label: 'Categories', icon: Shapes },
        { href: '/app/faqs', label: 'FAQs', icon: MessagesSquare },
      ],
    },
    {
      group: 'Conversations',
      items: [
        { href: '/app/unanswered', label: 'Unanswered', icon: CircleHelp, count: unanswered.data?.length },
        { href: '/app/inbox', label: 'Inbox', icon: Inbox, count: waiting },
        { href: '/app/playground', label: 'Why this answer?', icon: FlaskConical },
      ],
    },
    {
      group: 'Website',
      items: [
        { href: '/app/appearance', label: 'Appearance', icon: Palette },
        { href: '/app/install', label: 'Install', icon: Code2 },
        { href: '/app/keys', label: 'API keys', icon: KeyRound },
        { href: '/app/settings', label: 'Settings', icon: Settings },
      ],
    },
    ...account,
  ];
}

function BotSwitcher() {
  const { me, bot, setBotId } = useBot();
  const router = useRouter();
  return (
    <div className="relative">
      <label htmlFor="bot-switch" className="sr-only">
        Assistant
      </label>
      <select
        id="bot-switch"
        value={bot.id}
        onChange={(e) => {
          if (e.target.value === '__new') router.push('/app/welcome?new=1');
          else setBotId(e.target.value);
        }}
        className="h-11 w-full appearance-none truncate rounded-xl border border-line bg-surface pl-3 pr-8 text-sm font-semibold text-text hover:border-line-strong focus:border-accent focus:outline-none"
      >
        {me.bots.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
        <option value="__new">+ New assistant…</option>
      </select>
      <svg className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-faint" width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
        <path d="M1 1l5 5 5-5" stroke="currentColor" strokeWidth="1.6" fill="none" />
      </svg>
    </div>
  );
}

function StorageMini() {
  const s = useQuery({ queryKey: keys.storage, queryFn: () => api<StorageUsage>('/api/storage') });
  if (!s.data) return null;
  // With plans, storage is the plan's (original files only) and text pages are shown beside it.
  const plan = s.data.plan;
  const used = plan ? plan.storageUsed : s.data.total;
  const limit = plan ? plan.storageLimit : s.data.quota;
  const share = limit > 0 ? used / limit : 0;
  return (
    <Link href="/app/settings#storage" className="block rounded-xl px-3 py-2 hover:bg-surface-2">
      <div className="flex items-baseline justify-between text-2xs text-faint">
        <span className="font-semibold uppercase tracking-[0.12em]">Storage</span>
        <span className="tabular-nums">{plan ? `${formatBytes(used)} of ${formatBytes(limit)}` : `${formatBytes(used)} / ${formatBytes(limit)}`}</span>
      </div>
      {plan && (
        <p className="mt-0.5 text-right text-2xs tabular-nums text-faint">
          {plan.pagesUsed.toLocaleString('en-IN')} of {plan.pagesLimit.toLocaleString('en-IN')} text pages
        </p>
      )}
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${Math.min(1, Math.max(0.01, share))})` }} />
      </div>
    </Link>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const nav = useNav();
  const path = usePathname();
  const { me } = useBot();
  const router = useRouter();
  const qc = useQueryClient();
  const initials =
    me.user.name
      .split(/\s+/)
      .filter((w) => /^\p{L}/u.test(w))
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?';
  return (
    <div className="flex h-full flex-col gap-4 p-4">
      <Link href="/" className="flex items-center gap-2.5 px-1" onClick={onNavigate}>
        <LogoMark size={28} />
        <span className="font-display text-xl font-semibold tracking-tight">Sutra</span>
      </Link>
      <BotSwitcher />
      <nav aria-label="Dashboard" className="-mx-1 flex-1 overflow-y-auto px-1">
        {nav.map((g) => (
          <div key={g.group} className="mb-4">
            <p className="mb-1 px-3 text-2xs font-bold uppercase tracking-[0.14em] text-faint">{g.group}</p>
            <ul className="flex flex-col gap-0.5">
              {g.items.map((it) => {
                const active = it.href === '/app' ? path === '/app' : path?.startsWith(it.href);
                return (
                  <li key={it.href}>
                    <Link
                      href={it.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={`group relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors ${active ? 'bg-accent-soft font-semibold text-text' : 'text-muted hover:bg-surface-2 hover:text-text'}`}
                    >
                      {active && <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-accent" />}
                      <it.icon size={17} className={active ? 'text-accent-text' : 'text-faint group-hover:text-muted'} aria-hidden="true" />
                      <span className="flex-1 truncate">{it.label}</span>
                      {!!it.count && (
                        <span className="min-w-5 rounded-full bg-accent px-1.5 text-center text-2xs font-bold leading-5 text-on-accent" aria-label={`${it.count} waiting`}>
                          {it.count > 99 ? '99+' : it.count}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <StorageMini />
      <div className="flex items-center gap-3 border-t border-line pt-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-bold text-accent-text" aria-hidden="true">
          {initials}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-text">{me.user.name}</p>
          <p className="truncate text-2xs text-faint">{me.workspace?.name}</p>
        </div>
        <button type="button"
          onClick={async () => {
            await post('/api/auth/logout').catch(() => null);
            qc.clear();
            router.replace('/login');
          }}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-faint hover:bg-surface-2 hover:text-text"
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut size={16} />
        </button>
      </div>
    </div>
  );
}

function HeaderSearch() {
  const { bot, setBotId } = useBot();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 180);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const res = useQuery({ queryKey: ['search', debounced], queryFn: () => api<SearchResults>(`/api/search?q=${encodeURIComponent(debounced)}`), enabled: debounced.length >= 2 });
  const items = useMemo(() => {
    const d = res.data;
    if (!d) return [];
    return [
      ...d.documents.map((x) => ({ key: `d${x.id}`, group: 'Documents', label: x.title, note: x.kind.toUpperCase(), botId: x.bot_id, href: `/app/documents?doc=${x.id}` })),
      ...d.faqs.map((x) => ({ key: `f${x.id}`, group: 'FAQs', label: x.question, note: 'FAQ', botId: x.bot_id, href: `/app/faqs?faq=${x.id}` })),
      ...d.questions.map((x) => ({ key: `q${x.id}`, group: 'Questions visitors asked', label: x.text, note: x.outcome === 'none' ? 'not found' : x.outcome, botId: x.bot_id, href: x.outcome === 'none' ? `/app/unanswered?q=${x.id}` : `/app/playground?q=${encodeURIComponent(x.text)}` })),
    ];
  }, [res.data]);
  const go = (i: number) => {
    const it = items[i];
    if (!it) return;
    if (it.botId !== bot.id) setBotId(it.botId);
    setOpen(false);
    setQ('');
    router.push(it.href);
  };
  const showList = open && debounced.length >= 2;
  return (
    <div className="relative w-full max-w-md">
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setCursor(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setCursor((c) => Math.min(items.length - 1, c + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setCursor((c) => Math.max(0, c - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            go(cursor);
          } else if (e.key === 'Escape') {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        placeholder="Search documents, FAQs and questions"
        aria-label="Search documents, FAQs and questions"
        role="combobox"
        aria-expanded={showList}
        aria-controls="header-search-list"
        aria-activedescendant={showList && items[cursor] ? `hs-${items[cursor]!.key}` : undefined}
        className="h-10 w-full rounded-xl border border-line bg-surface pl-9 pr-14 text-sm text-text placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
      />
      <span className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 sm:block">
        <Kbd>⌘K</Kbd>
      </span>
      {showList && (
        <div id="header-search-list" role="listbox" className="absolute left-0 right-0 top-12 z-40 max-h-[60vh] overflow-y-auto rounded-xl border border-line-strong bg-elev p-1.5 shadow-[var(--shadow-lift)] animate-pop">
          {res.isFetching && !items.length && <p className="px-3 py-3 text-sm text-faint">Searching…</p>}
          {!res.isFetching && !items.length && <p className="px-3 py-3 text-sm text-faint">Nothing matches “{debounced}”.</p>}
          {items.map((it, i) => (
            <div key={it.key}>
              {(i === 0 || items[i - 1]!.group !== it.group) && <p className="px-3 pb-1 pt-2 text-2xs font-bold uppercase tracking-[0.12em] text-faint">{it.group}</p>}
              <button type="button"
                id={`hs-${it.key}`}
                role="option"
                aria-selected={i === cursor}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => go(i)}
                onMouseEnter={() => setCursor(i)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${i === cursor ? 'bg-surface-2 text-text' : 'text-muted'}`}
              >
                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                <span className="shrink-0 text-2xs font-semibold uppercase text-faint">{it.note}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { me } = useBot();
  const [drawer, setDrawer] = useState(false);
  const path = usePathname();
  useEffect(() => setDrawer(false), [path]);
  return (
    <div className="min-h-dvh bg-bg lg:grid lg:grid-cols-[264px_1fr]">
      <aside className="sticky top-0 hidden h-dvh border-r border-line bg-elev lg:block">
        <Sidebar />
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" className="absolute inset-0 bg-black/50 animate-fade" aria-label="Close menu" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 w-[86%] max-w-[300px] border-r border-line bg-elev shadow-[var(--shadow-lift)] animate-unfold">
            <button type="button" onClick={() => setDrawer(false)} className="absolute right-3 top-4 inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2" aria-label="Close menu">
              <X size={18} />
            </button>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}
      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-bg/85 px-4 backdrop-blur-md sm:px-6">
          <button type="button" onClick={() => setDrawer(true)} className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface-2 lg:hidden" aria-label="Open menu">
            <Menu size={20} />
          </button>
          <HeaderSearch />
          <div className="ml-auto flex items-center gap-1">
            <a href="/docs" className="hidden h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text md:inline-flex">
              <BookOpenText size={16} aria-hidden="true" /> API docs
            </a>
            <ThemeToggle />
          </div>
        </header>
        {me.workspace?.isSample && (
          <div className="border-b border-line bg-accent-soft px-4 py-2 text-xs text-muted sm:px-6">
            <strong className="font-semibold text-text">Sample workspace.</strong> Costume Atelier is a made-up shop for exploring {`Sutra`}; its documents and FAQs are sample data. The numbers you see are real questions asked of it.{' '}
            <Link href="/signup" className="font-semibold text-accent-text underline-offset-2 hover:underline">
              Create your own →
            </Link>
          </div>
        )}
        <BillingBanner />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:py-8">{children}</main>
      </div>
    </div>
  );
}

export function PageHeader({ title, description, action, eyebrow }: { title: string; description?: ReactNode; action?: ReactNode; eyebrow?: string }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-2">{eyebrow}</p>}
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-sm text-muted">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
