import { LAUNCHER_STYLES, PATTERNS, STORAGE_NS, type AnswerCard, type Appearance, type AskVia, type CategoryRef, type QuickButton, type WidgetConfig } from '@sutra/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Api, ApiError, type LeadMessage, type TranscriptMessage } from './api';
import { composerShown, currentAvailability, leadForm, micAllowed, noticeHeading, noticeText, leftQuestionId, quickLinksFor, saysNotAnswering, type WidgetAvailability } from './availability';
import type { Boot } from './boot';
import { TurnView } from './cards';
import { dropChat, forgetAsked, keepChat, readChats, readTurns, type Chat } from './chats';
import { Composer, PersonComposer, type VoiceUi } from './composer';
import { followPage, followsPage, type PageLook } from './follow';
import { Icon } from './icons';
import { Launcher, Nudge } from './launcher';
import { Drawer, Rail } from './rail';
import { pageWords, rankSuggestions } from './relevance';
import { speak } from './speak';
import type { Lead, SavedAnswer, Speaking, Turn, TurnActions, View } from './state';
import { local, session, visitorId } from './store';
import { FIRST_LOOK, followLook, oneOf, readHeadingFont, readSiteFont, rootStyle, textOf, type Look } from './theme';
import { answerText, copyOf, copyText, downloadBlob, looksLikeFollowUp, reducedMotion, safeHttpUrl, sourceLine, speechOf, uid } from './util';
import { DeniedSheet, Down, errorText, HandoffView, Menu, Notice, PersonView, Resume, SavedView, SourceView, VoiceSheet, Welcome, type LeadForm } from './views';
import { startBrowserVoice, startServerVoice, voiceEngine, type VoiceErrorKind, type VoiceHandlers, type VoiceSession } from './voice';

/** What window.Sutra calls into. */
export interface Controller {
  open?(): void;
  close?(): void;
  ask?(q: string): void;
  setAppearance?(a: Partial<Appearance>): void;
}

const VOICE_ERR: Record<VoiceErrorKind, string> = {
  denied: 'The microphone is blocked.',
  'no-mic': 'No microphone was found. Please type your question.',
  'no-speech': 'I did not catch that. Tap the mic and try again.',
  network: 'Voice needs a connection right now. Please type instead.',
  busy: 'Voice is busy just now. Please type, or try again in a moment.',
  unsupported: 'Voice is not available in this browser. Please type.',
};

/** Shown on a question that failed while the browser was offline; it is asked again once the connection is back. */
const OFFLINE = 'You are offline. I will ask again as soon as you reconnect.';
/** The line under the header while the connection is gone, also read out when it goes. */
const OFFLINE_NOTE = 'You are offline. I will be ready when you reconnect.';
/** Shown while the chat is drawn from the copy kept on this device because the shop's settings could not be fetched. */
const STALE_NOTE = 'I cannot reach the shop right now. I will keep trying.';

/** A config kept from an earlier visit, if it still has every part this version draws from. */
function keptConfig(v: unknown): WidgetConfig | null {
  const c = v as Partial<WidgetConfig> | null;
  const ok = !!c && typeof c === 'object' && typeof c.name === 'string' && !!c.appearance && typeof c.appearance === 'object';
  return ok && Array.isArray(c.categories) && Array.isArray(c.suggestions) && Array.isArray(c.quickButtons) && Array.isArray(c.faqHints) && !!c.voice && !!c.contact ? (c as WidgetConfig) : null;
}

/** Holds a reply until the waiting row has shown for 350 ms, so a cached answer does not flash the needle for one frame. */
function afterWait(since: number, fn: () => void): void {
  const left = 350 - (Date.now() - since);
  if (left > 0) setTimeout(fn, left);
  else fn();
}

const matches = (q: string) => {
  try {
    return window.matchMedia(q).matches;
  } catch {
    return false;
  }
};
const coarse = () => matches('(pointer: coarse)');
// The full-page chat folds its rail into a drawer below NARROW, and opens a source beside the answer from ROOMY.
const NARROW = '(max-width: 959px)';
const ROOMY = '(min-width: 1200px)';

export function App({ boot, ctl }: { boot: Boot; ctl: Controller }) {
  const api = useMemo(() => new Api(boot, visitorId()), []);
  // The latest reply's availability: a plan can run out, or be renewed, while the page is open.
  const [lastAvailability, setLastAvailability] = useState<WidgetAvailability | undefined>(undefined);
  api.onAvailability = setLastAvailability;
  const embedded = boot.mode !== 'bubble';
  const page = boot.mode === 'page';
  // Versioned: if the stored shape ever changes, returning visitors start a clean list rather than a broken one.
  const chatsKey = `chats:v1:${boot.key}`;
  const nowKey = `chat-now:${boot.key}`;
  const turnsKey = boot.mode === 'inline' ? null : `turns:${boot.key}`;
  const leadKey = `lead:${boot.key}`;
  // Set once the chat has been opened or the greeting bubble dismissed: the bubble then stays away for this tab session.
  const nudgeKey = `nudge-off:${boot.key}`;
  // The last config this browser received, kept on this device only, so a failed request still draws the chat.
  const cfgKey = `cfg:${boot.key}`;

  const [config, setConfig] = useState<WidgetConfig | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // True while the chat is drawn from the kept copy because the latest config request failed.
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);
  const [appearance, setAppearance] = useState<Appearance | null>(null);
  const [open, setOpen] = useState(() => embedded || boot.open || session.get(`open:${boot.key}`, false));
  const [closing, setClosing] = useState(false);
  const [view, setView] = useState<View>({ name: 'chat' });
  const [turns, setTurns] = useState<Turn[]>(() => (turnsKey ? readTurns(session.get<unknown>(turnsKey, [])) : []));
  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState<CategoryRef | null>(null);
  const [followOff, setFollowOff] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => local.get<string[]>('recent', []).slice(0, 5));
  const [saved, setSaved] = useState<SavedAnswer[]>(() => local.get<SavedAnswer[]>('saved', []));
  const [scale, setScale] = useState<number>(() => Math.min(1.3, Math.max(0.9, local.get('scale', 1))));
  const [lead, setLead] = useState<Lead | null>(() => local.get<Lead | null>(leadKey, null));
  const [leadMsgs, setLeadMsgs] = useState<LeadMessage[]>([]);
  const [unread, setUnread] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<'voice' | 'denied' | null>(null);
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null);
  const [said, setSaid] = useState('');
  const [speaking, setSpeaking] = useState<Speaking | null>(null);
  const [voice, setVoice] = useState<VoiceUi>({ phase: 'idle', countdown: null, n: 0 });
  const [pageLook, setPageLook] = useState<PageLook | null>(null);
  const [siteFont] = useState(readSiteFont);
  const [headFont] = useState(readHeadingFont);
  const [nudge, setNudge] = useState(false);
  // The conversation is scrolled (the header's edge shows), and far enough up to offer a way back to the latest answer.
  const [scrolled, setScrolled] = useState(false);
  const [away, setAway] = useState(false);
  // The larger window (bubble mode, remembered on this device); `resized` replays the settle on each switch.
  const [wide, setWide] = useState(() => !embedded && local.get<boolean>('wide', false) === true);
  const [resized, setResized] = useState(0);
  // The full-page chat: the open chat, the chats kept on this device, the drawer and the source pane.
  const [chatId, setChatId] = useState(() => (page && session.get<string>(nowKey, '')) || uid());
  const [chats, setChats] = useState<Chat[]>(() => (page ? readChats(local.get<unknown>(chatsKey, [])) : []));
  const [narrow, setNarrow] = useState(() => matches(NARROW));
  const [roomy, setRoomy] = useState(() => matches(ROOMY));
  const [drawer, setDrawer] = useState(false);
  const [pane, setPane] = useState<{ token: string; card: AnswerCard } | null>(null);
  const [offline, setOffline] = useState(() => navigator.onLine === false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const micRef = useRef<HTMLButtonElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // The turn whose source chip opened a source, so closing the source puts focus back on that chip.
  const opener = useRef<string | null>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  const stopSpeech = useRef<(() => void) | null>(null);
  const pending = useRef<string | null>(null);
  const autoAsked = useRef(false);
  const touched = useRef(false);
  const scrollTo = useRef<string | null>(null);
  const chatScroll = useRef(0);
  // The greeting bubble's "not again this session", kept here too: sessionStorage may be blocked.
  const nudgeOff = useRef(false);

  // Callbacks created earlier (voice, timers, window.Sutra) read the latest state through this.
  const S = useRef({ turns, category, followOff, config, open, view, lead, stale, failed, mode: 'open' as WidgetAvailability });

  const lang = config?.voice.lang ?? 'en-IN';
  const name = textOf(appearance?.botName) || config?.name || 'Assistant';
  const engine = config ? voiceEngine(boot.voice, config.sttFallback, config.voice.engine ?? 'auto') : null;
  // "Keep voice on this server": read aloud only with voices on the visitor's own device.
  const localOnly = config?.voice.engine === 'server';
  const mode = currentAvailability(config?.availability, lastAvailability);
  S.current = { turns, category, followOff, config, open, view, lead, stale, failed, mode };
  const notice = noticeText(mode, (config?.suggestions.length ?? 0) > 0);
  const asking = leadForm(mode, !!config?.contact.enabled).variant === 'question';
  // Every way to a person leaves a question instead while the assistant is not answering.
  const personLabel = asking ? 'Leave your question' : 'Talk to a person';

  // ------------------------------------------------------------------ helpers
  const announce = (text: string) => setSaid((s) => (s === text ? `${text} ` : text));
  const flash = (text: string) => {
    setToast({ text, n: Date.now() });
    announce(text);
  };
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  // After the next render: the box may only exist once the view has switched back to the chat.
  const focusInput = () => {
    requestAnimationFrame(() => {
      if (!coarse()) inputRef.current?.focus({ preventScroll: true });
    });
  };
  // The home spot for focus: the box, or on a touch screen the title, so no keyboard pops up. While paused there is
  // no box: the paused form's name field.
  const homeTarget = (): HTMLElement | null | undefined =>
    coarse() ? titleRef.current : (inputRef.current ?? rootRef.current?.querySelector<HTMLElement>('#sutra-n'));
  // When the focused button is going away.
  const focusHome = () => {
    requestAnimationFrame(() => homeTarget()?.focus({ preventScroll: true }));
  };

  const scrollIn = (el: HTMLElement) => {
    const body = bodyRef.current;
    if (!body) return;
    // Stop below what covers the conversation's top: the colour band's faded edge asks for more room than a plain header.
    const pad = parseFloat(getComputedStyle(body).scrollPaddingTop) || 12;
    body.scrollTo({ top: Math.max(0, el.offsetTop - pad), behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  /** Scrolls the conversation just enough to show what came in under an answer, never the page around the widget. */
  const reveal = (selector: string) => {
    const body = bodyRef.current;
    const el = body?.querySelector<HTMLElement>(selector);
    if (!body || !el) return;
    // Measure what lies over the conversation's foot (the box's fade, however tall the rows above the box have grown),
    // and keep a little air above it too.
    const foot = body.getBoundingClientRect().bottom;
    const box = body.parentElement?.querySelector<HTMLElement>('.composer');
    const cover = box ? Math.max(0, foot - box.getBoundingClientRect().top) : 0;
    const below = el.getBoundingClientRect().bottom - foot + cover + 20;
    if (below > 0) body.scrollTo({ top: body.scrollTop + below, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  const update = (id: string, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const stopSpeaking = () => {
    stopSpeech.current?.();
    stopSpeech.current = null;
    setSpeaking(null);
  };

  const cancelVoice = () => {
    voiceRef.current?.cancel();
    voiceRef.current = null;
    setVoice({ phase: 'idle', countdown: null, n: 0 });
  };

  // Every view change goes through here: listening stops with the chat it belongs to, so a finished phrase
  // can never pull the visitor out of a form, the team chat or a source.
  // A source open beside the answer closes too: the view taking the conversation's place is now the one in front.
  const go = (v: View) => {
    if (v.name !== 'chat') {
      cancelVoice();
      setPane(null);
    }
    setView(v);
  };

  // ------------------------------------------------------------------ config
  useEffect(() => {
    api.config().then(
      (c) => {
        setConfig(c);
        setAppearance(c.appearance);
        setFailed(null);
        setStale(false);
        if (!boot.preview) local.set(cfgKey, c);
      },
      (e: unknown) => {
        const m = errorText(e);
        console.warn(`[Sutra] ${m}`);
        // A key the server refuses (removed, paused, another site's) is not drawn from an old copy, and the copy goes.
        const refused = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
        if (refused) {
          if (!boot.preview) local.set(cfgKey, null);
          setConfig(null);
          setStale(false);
          return setFailed(m);
        }
        // Otherwise (no connection, the server failing) draw from the copy kept on this device, say so, and try again later.
        const kept = S.current.config ?? (boot.preview ? null : keptConfig(local.get<unknown>(cfgKey, null)));
        if (!kept) return setFailed(m);
        if (!S.current.config) {
          setConfig(kept);
          setAppearance(kept.appearance);
        }
        setStale(true);
      },
    );
  }, [reload]);

  // While the config is missing or a kept copy, ask again when the connection comes back and when the chat opens.
  const retryConfig = () => {
    if (S.current.stale || S.current.failed) setReload((n) => n + 1);
  };
  useEffect(() => {
    window.addEventListener('online', retryConfig);
    return () => window.removeEventListener('online', retryConfig);
  }, []);
  useEffect(() => {
    if (open) retryConfig();
  }, [open]);

  // Follow mode (data-theme="follow", or the owner's setting on the owner's own website): wear the host page's colours,
  // and keep up as it changes theme. A layout effect, so the saved look never flashes before the page's.
  const following = followsPage(boot.theme, appearance?.follow, boot.base, location.origin);
  useLayoutEffect(() => (following ? followPage(setPageLook) : undefined), [following]);

  // ------------------------------------------------------------------ asking
  const speakTurn = (turn: Turn, index: number, auto = false) => {
    const card = turn.res?.cards[index];
    if (!card) return;
    if (!auto && speaking?.turnId === turn.id && speaking.card === index) return stopSpeaking();
    stopSpeech.current?.();
    const text = turn.res?.confidence === 'none' ? turn.res.message : null;
    const spoken = text ?? speechOf(card).text;
    setSpeaking({ turnId: turn.id, card: index, range: null });
    stopSpeech.current = speak(
      spoken,
      lang,
      (range) => setSpeaking((s) => (s && s.turnId === turn.id && s.card === index ? { ...s, range } : s)),
      () => setSpeaking((s) => (s && s.turnId === turn.id && s.card === index ? null : s)),
      localOnly,
    );
  };

  const ask = (raw: string, via: AskVia) => {
    const q = raw.replace(/\s+/g, ' ').trim().slice(0, 500);
    const st = S.current;
    if (!q) return;
    if (!st.config) {
      pending.current = q;
      return;
    }
    // Paused: nothing is answered, so nothing is asked (window.Sutra.ask, a leftover button); the form is the chat.
    if (st.mode === 'paused') return;
    stopSpeaking();
    const prev = [...st.turns].reverse().find((t) => t.status === 'done' && t.res && t.res.confidence !== 'none');
    const previous = !st.followOff && prev && looksLikeFollowUp(q) ? (prev.category ? { question: prev.q, categoryId: prev.category.id } : { question: prev.q }) : null;
    const turn: Turn = { id: uid(), q, via, category: st.category, status: 'loading', res: null, error: null, at: Date.now(), fb: 0 };
    scrollTo.current = turn.id;
    setTurns((ts) => [...ts, turn].slice(-30));
    setDraft('');
    setFollowOff(false);
    setView({ name: 'chat' });
    setMenu(false);
    setRecent((r) => {
      const next = [q, ...r.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 5);
      local.set('recent', next);
      return next;
    });
    announce('Looking through our documents.');
    const since = Date.now();
    // A tapped chip or button may disappear with the welcome screen: keep focus inside the widget.
    if (via === 'suggestion' || via === 'button') {
      if (coarse()) titleRef.current?.focus({ preventScroll: true });
      else inputRef.current?.focus({ preventScroll: true });
    }
    api.ask({ question: q, categoryId: st.category?.id ?? null, via, previous }).then(
      (res) => afterWait(since, () => {
        // The plan's state holds for every chat, so it is taken even when this answer is no longer shown.
        if (res.availability) setLastAvailability(res.availability);
        // The visitor opened another chat or started a new one meanwhile: nothing to show, read out or speak.
        if (!S.current.turns.some((t) => t.id === turn.id)) return;
        const done: Turn = { ...turn, status: 'done', res };
        update(turn.id, { status: 'done', res });
        // Reveal the answer under its question (only if this is still the newest question).
        if (S.current.turns[S.current.turns.length - 1]?.id === turn.id || S.current.turns.length === 0) scrollTo.current = turn.id;
        // Taking messages or paused, the reply says why it is not answering: read that, not "not in our documents".
        announce(
          saysNotAnswering(res)
            ? res.message || noticeText(res.availability ?? 'limited', false) || ''
            : res.confidence === 'none'
              ? 'That is not in our documents.'
              : `Answer from ${res.cards[0]?.source.title ?? 'our documents'}: ${answerText(res).slice(0, 180)}`,
        );
        if (via === 'voice' && S.current.config?.voice.handsFree && res.cards.length && res.confidence !== 'none') speakTurn(done, 0, true);
      }),
      (e: unknown) =>
        afterWait(since, () => {
          if (!S.current.turns.some((t) => t.id === turn.id)) return;
          update(turn.id, { status: 'error', error: navigator.onLine === false ? OFFLINE : errorText(e) });
          // The failed reply is taller than the waiting row: bring it, with its Try again, into view as an answer would be.
          if (S.current.turns[S.current.turns.length - 1]?.id === turn.id) scrollTo.current = turn.id;
        }),
    );
  };
  const askRef = useRef(ask);
  askRef.current = ask;

  // Pending ask from window.Sutra.ask before the config arrived.
  useEffect(() => {
    if (config && pending.current) {
      const q = pending.current;
      pending.current = null;
      ask(q, 'text');
    }
  }, [config]);

  // Coming back from the source, the form or saved answers: return to the same place in the chat.
  useEffect(() => {
    if (view.name === 'chat' && bodyRef.current) bodyRef.current.scrollTop = chatScroll.current;
  }, [view.name]);

  // Bring a new question to the top of the conversation (scrolls only the widget, never the page).
  useEffect(() => {
    const id = scrollTo.current;
    if (!id || view.name !== 'chat') return;
    const el = bodyRef.current?.querySelector<HTMLElement>(`#t-${id}`);
    if (el) {
      scrollTo.current = null;
      requestAnimationFrame(() => scrollIn(el));
    }
  });

  useEffect(() => {
    if (turnsKey) session.set(turnsKey, turns.filter((t) => t.status === 'done').slice(-20));
  }, [turns]);

  // The full-page chat keeps each conversation on this device, newest first, so the rail can list it. Each write
  // starts from what storage holds now, so a second tab's chats are kept rather than overwritten.
  const storedChats = () => readChats(local.get<unknown>(chatsKey, []));
  useEffect(() => {
    if (!page) return;
    session.set(nowKey, chatId);
    const list = storedChats();
    const next = keepChat(list, chatId, turns);
    if (next !== list) local.set(chatsKey, next.length ? next : null);
    setChats(next);
  }, [turns, chatId]);

  // Another tab saved, deleted or cleared chats: the rail shows the list as it now is.
  useEffect(() => {
    if (!page) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === `${STORAGE_NS}:${chatsKey}`) setChats(storedChats());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // The full-page layout follows the window: the rail becomes a drawer when narrow, the source pane needs room.
  useEffect(() => {
    if (!page || typeof window.matchMedia !== 'function') return;
    const a = window.matchMedia(NARROW);
    const b = window.matchMedia(ROOMY);
    const on = () => {
      setNarrow(a.matches);
      setRoomy(b.matches);
    };
    a.addEventListener('change', on);
    b.addEventListener('change', on);
    return () => {
      a.removeEventListener('change', on);
      b.removeEventListener('change', on);
    };
  }, []);

  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);

  // Too narrow for the pane: the open source moves into the conversation's place, as in the bubble.
  useEffect(() => {
    if (roomy || !pane) return;
    setPane(null);
    go({ name: 'source', token: pane.token, card: pane.card });
  }, [roomy]);

  // A question that failed for want of a connection is asked again by itself when the connection is back.
  useEffect(() => {
    const back = () => {
      const t = [...S.current.turns].reverse().find((x) => x.status === 'error' && x.error === OFFLINE);
      if (!t) return;
      setTurns((ts) => ts.filter((x) => x.id !== t.id));
      askRef.current(t.q, t.via);
    };
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, []);

  // ------------------------------------------------------------------ data-ask: typed in, then sent, once
  useEffect(() => {
    if (!config || !boot.ask || autoAsked.current) return;
    autoAsked.current = true;
    const q = boot.ask;
    let timer = 0;
    let stop = false;
    const run = () => {
      if (reducedMotion()) {
        ask(q, 'text');
        return;
      }
      let i = 0;
      const step = () => {
        if (stop || touched.current) return;
        i += 1;
        setDraft(q.slice(0, i));
        timer = window.setTimeout(i < q.length ? step : () => !touched.current && askRef.current(q, 'text'), i < q.length ? 26 + Math.random() * 38 : 420);
      };
      timer = window.setTimeout(step, 450);
    };
    const el = rootRef.current;
    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          if (entries.some((x) => x.isIntersecting)) {
            io?.disconnect();
            run();
          }
        },
        { threshold: 0.2 },
      );
      io.observe(el);
    } else run();
    return () => {
      stop = true;
      clearTimeout(timer);
      io?.disconnect();
    };
  }, [config]);

  // ------------------------------------------------------------------ open / close
  const openPanel = () => {
    setOpen(true);
    setClosing(false);
    // The panel opens with its own motion, not the larger window's settle.
    setResized(0);
    if (!embedded) session.set(`open:${boot.key}`, true);
  };
  const closePanel = () => {
    if (embedded) return;
    cancelVoice();
    stopSpeaking();
    setMenu(false);
    setSheet(null);
    session.set(`open:${boot.key}`, false);
    if (reducedMotion()) setOpen(false);
    else {
      setClosing(true);
      setTimeout(() => {
        setOpen(false);
        setClosing(false);
      }, 190);
    }
    launcherRef.current?.focus({ preventScroll: true });
  };

  // Focus the question box when the bubble opens (the title on touch screens, to keep the keyboard down).
  useEffect(() => {
    if (!open || embedded || !config) return;
    const t = setTimeout(() => homeTarget()?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(t);
  }, [open, !!config]);

  // Phones: the on-screen keyboard shrinks only the visual viewport, so the full-screen chat follows it and the
  // header and the question box stay in view above the keyboard. Nothing changes while the keyboard is down.
  useEffect(() => {
    const vv = window.visualViewport;
    const el = rootRef.current;
    if (!open || !vv || !el || !coarse() || (!page && (embedded || !matches('(max-width: 480px)')))) return;
    const fit = () => {
      // A pinch-zoom also shrinks the visual viewport, but changes its scale: only the keyboard is followed.
      const up = vv.scale < 1.01 && vv.height < window.innerHeight - 1;
      el.style.setProperty('--vvh', up ? `${Math.round(vv.height)}px` : '');
      el.style.setProperty('--vvt', up ? `${Math.round(vv.offsetTop)}px` : '');
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
      el.style.removeProperty('--vvh');
      el.style.removeProperty('--vvt');
    };
  }, [open]);

  // The frame says when the connection has gone, and stops saying it once it is back.
  useEffect(() => {
    // Read out too: the line appears without focus, and a status role on a new element is not reliably read.
    const on = () => {
      const off = navigator.onLine === false;
      setOffline(off);
      announce(off ? OFFLINE_NOTE : 'You are back online.');
    };
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);

  useEffect(() => {
    if (open && view.name === 'person') setUnread(false);
  }, [open, view.name]);

  // ------------------------------------------------------------------ greeting bubble
  const nudgeRetired = () => nudgeOff.current || session.get(nudgeKey, false);
  const retireNudge = () => {
    nudgeOff.current = true;
    session.set(nudgeKey, true);
    setNudge(false);
  };

  // In bubble mode only, 4 s after the config arrives, unless this tab has already opened the chat or dismissed the bubble.
  // The dashboard's preview (data-preview="1") shows it after half a second, so the owner sees the bubble they write.
  useEffect(() => {
    if (!textOf(config?.appearance.nudge).trim() || embedded || nudgeRetired()) return;
    const t = setTimeout(
      () => {
        if (!nudgeRetired()) setNudge(true);
      },
      boot.preview ? 500 : 4000,
    );
    return () => clearTimeout(t);
  }, [config]);

  // Opening the chat, by any route, retires the bubble for this tab session.
  useEffect(() => {
    if (open && !embedded) retireNudge();
  }, [open]);

  // On a phone the bubble sits over the shop's own page: it steps aside by itself after 8 s or at the first scroll.
  // Not in the dashboard's preview: there the owner is writing the bubble and needs to keep seeing it.
  useEffect(() => {
    if (!nudge || open || boot.preview || !window.matchMedia?.('(max-width: 480px)').matches) return;
    const t = setTimeout(retireNudge, 8000);
    window.addEventListener('scroll', retireNudge, { passive: true, once: true });
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', retireNudge);
    };
  }, [nudge, open]);

  const dismissNudge = () => {
    retireNudge();
    // The dismiss button goes with the bubble: keep keyboard focus next to where it was.
    launcherRef.current?.focus({ preventScroll: true });
  };

  // window.Sutra
  useEffect(() => {
    ctl.open = openPanel;
    ctl.close = closePanel;
    ctl.ask = (q: string) => {
      openPanel();
      askRef.current(String(q), 'text');
    };
    ctl.setAppearance = (a) => setAppearance((cur) => (cur ? { ...cur, ...a } : cur));
  });

  // Dashboard designer preview: live appearance from the parent page (same origin as the API only).
  useEffect(() => {
    if (!boot.preview) return;
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== boot.base && e.origin !== location.origin) return;
      const d = e.data as { type?: string; appearance?: Partial<Appearance> } | null;
      if (d && d.type === 'sutra:appearance' && d.appearance && typeof d.appearance === 'object') ctl.setAppearance?.(d.appearance);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // ------------------------------------------------------------------ talk to a person: live replies
  useEffect(() => {
    if (!lead) return;
    let live = true;
    api.leadMessages(lead.token).then(
      (ms) => live && setLeadMsgs(ms),
      (e: unknown) => {
        if (live && e instanceof ApiError && (e.status === 410 || e.status === 404)) {
          local.set(leadKey, null);
          setLead(null);
        }
      },
    );
    let es: EventSource | null = null;
    try {
      es = api.leadEvents(lead.token);
      es.addEventListener('message', (ev) => {
        try {
          const m = JSON.parse((ev as MessageEvent<string>).data) as LeadMessage & { leadId?: string };
          if (typeof m.id !== 'number' || typeof m.body !== 'string') return;
          setLeadMsgs((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms.filter((x) => !(x.id < 0 && x.body === m.body)), m]));
          if (m.sender === 'owner') {
            const st = S.current;
            if (!st.open || st.view.name !== 'person') setUnread(true);
            announce('New reply from the team.');
          }
        } catch {
          // ignore malformed events
        }
      });
    } catch {
      es = null;
    }
    return () => {
      live = false;
      es?.close();
    };
  }, [lead?.token]);

  const submitLead = async (f: LeadForm, questionId: string | null) => {
    const r = await api.lead({
      name: f.name.trim(),
      email: f.email.trim() || undefined,
      phone: f.phone.trim() || undefined,
      message: f.message.trim() || undefined,
      consent: f.consent,
      questionId,
      // Filed as an unanswered question too, so the owner sees it in Unanswered as well as the Inbox.
      question: asking ? f.message.trim().slice(0, 500) : undefined,
    });
    const l: Lead = { token: r.token, leadId: r.leadId, name: f.name.trim() };
    local.set(leadKey, l);
    setLeadMsgs(f.message.trim() ? [{ id: -1, sender: 'visitor', body: f.message.trim(), created_at: new Date().toISOString() }] : []);
    setLead(l);
    go({ name: 'person' });
    announce('Sent. The team will reply here.');
  };

  const sendPerson = async (text: string) => {
    const l = S.current.lead;
    if (!l) return;
    try {
      const r = await api.leadSend(l.token, text);
      setLeadMsgs((ms) => (ms.some((x) => x.id === r.id) ? ms : [...ms, { id: r.id, sender: 'visitor', body: text, created_at: new Date().toISOString() }]));
    } catch (e) {
      throw new Error(errorText(e));
    }
  };

  /** "Leave your question": the question itself, so it can be filed as unanswered. */
  const leaveQuestion = (turn: Turn | null) => {
    setMenu(false);
    const st = S.current;
    // Already talking to the team: the question goes into that conversation. A second form would start a new one, and
    // the widget would lose the way back to the first and to the team's replies there.
    if (st.lead) {
      go({ name: 'person' });
      if (turn) sendPerson(turn.q.slice(0, 500)).catch((e: unknown) => flash(errorText(e)));
      return;
    }
    // Paused, the form is the chat: go to it, rather than open a bare copy, or a fresh one that drops what was typed.
    if (st.mode === 'paused') {
      if (st.view.name !== 'chat') go({ name: 'chat' });
      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLInputElement>('#sutra-n')?.focus({ preventScroll: false }));
      return;
    }
    const last = turn ?? [...st.turns].reverse().find((t) => t.status === 'done');
    // Linked only to the turn it was asked from. From the notice, the menu or the rail the message is just a prefill the
    // visitor may replace, and the server files a left question under Unanswered only when it has no question id: a
    // link to the newest answer (an exact FAQ answer, say) would keep a new question out of Unanswered.
    go({ name: 'handoff', questionId: leftQuestionId(turn), message: last ? last.q.slice(0, 500) : '' });
  };

  const startHandoff = (turn: Turn | null) => {
    setMenu(false);
    // From the menu, a visitor already talking to the team goes back to that conversation, even while the assistant
    // is not answering: the widget is the only place to read the team's replies.
    if (!turn && S.current.lead) {
      go({ name: 'person' });
      return;
    }
    // A reply that said it was not answering offered to leave the question: it still does after a renewal, even with
    // "Talk to a person" off.
    const said = turn?.res?.availability;
    if (asking || said === 'limited' || said === 'paused') {
      leaveQuestion(turn);
      return;
    }
    if (S.current.lead) {
      go({ name: 'person' });
      return;
    }
    // From the menu or the welcome, the message still starts from the last question asked, if there is one.
    const about = turn ?? [...S.current.turns].reverse().find((t) => t.status === 'done') ?? null;
    // The lead is linked to the same question its message quotes, so the owner sees both together.
    go({ name: 'handoff', questionId: about?.res?.id ?? null, message: about ? `About my question: “${about.q}”` : '' });
  };

  // Say once, through the live region, that the assistant has stopped answering: when the panel is shown, never to a
  // page whose chat is closed.
  useEffect(() => {
    if (notice && (open || embedded)) announce(notice);
  }, [notice, open]);

  // ------------------------------------------------------------------ voice
  const startVoice = async () => {
    setSheet(null);
    stopSpeaking();
    if (!engine) return flash(VOICE_ERR.unsupported);
    const reset = () => {
      voiceRef.current = null;
      setVoice({ phase: 'idle', countdown: null, n: 0 });
    };
    const h: VoiceHandlers = {
      onText: (t) => setDraft(t),
      onLevel: (l) => {
        const el = levelRef.current;
        if (el) el.style.transform = `scaleY(${(0.16 + l * 1.05).toFixed(3)})`;
      },
      onCountdown: (ms) => setVoice((v) => ({ ...v, countdown: ms, n: v.n + 1 })),
      onBusy: (b) => setVoice((v) => ({ ...v, phase: b ? 'busy' : 'idle', countdown: null })),
      onEnd: (text, send) => {
        reset();
        if (send && text) askRef.current(text, 'voice');
        else {
          setDraft(text);
          focusInput();
        }
      },
      onError: (kind) => {
        reset();
        setDraft('');
        if (kind === 'denied') setSheet('denied');
        else flash(VOICE_ERR[kind]);
      },
    };
    setDraft('');
    setVoice({ phase: 'listening', countdown: null, n: 0 });
    announce('Listening. Ask your question, then pause.');
    // The sheet that started this has gone: keep focus (and Escape) inside the widget, on the mic that now stops it.
    requestAnimationFrame(() => micRef.current?.focus({ preventScroll: true }));
    if (engine === 'browser') voiceRef.current = startBrowserVoice(lang, h);
    else {
      const s = await startServerVoice(api, h);
      // The visitor may have closed the chat or moved to another view while the microphone was being granted.
      if (!S.current.open || S.current.view.name !== 'chat') s.cancel();
      else voiceRef.current = s;
    }
  };

  const onMic = () => {
    if (voice.phase === 'listening') {
      voiceRef.current?.stop();
      return;
    }
    if (voice.phase === 'busy') return;
    if (!local.get('voiceOk', false)) {
      setSheet('voice');
      return;
    }
    void startVoice();
  };

  useEffect(
    () => () => {
      voiceRef.current?.cancel();
      stopSpeech.current?.();
    },
    [],
  );

  // ------------------------------------------------------------------ turn actions
  const savedIds = useMemo(() => new Set(saved.map((s) => s.id)), [saved]);
  const actions: TurnActions = {
    ask: (q, via) => ask(q, via),
    retry: (turn) => {
      setTurns((ts) => ts.filter((t) => t.id !== turn.id));
      ask(turn.q, turn.via);
    },
    copy: (card) => {
      void copyText(copyOf(card)).then((ok) => flash(ok ? 'Copied with its source' : 'Could not copy'));
    },
    speak: (turn, i) => speakTurn(turn, i),
    save: (turn, card) => {
      setSaved((list) => {
        const has = list.some((s) => s.id === card.id);
        const next = has ? list.filter((s) => s.id !== card.id) : [{ id: card.id, q: turn.q, text: copyOf(card).split('\n\nSource:')[0] ?? card.text, source: sourceLine(card.source), at: Date.now(), card }, ...list].slice(0, 50);
        local.set('saved', next);
        flash(has ? 'Removed from saved answers' : 'Saved on this device');
        return next;
      });
    },
    open: (card: AnswerCard) => {
      stopSpeaking();
      if (card.source.viewerToken) {
        const t = [...S.current.turns].reverse().find((x) => x.res?.cards.some((c) => c.id === card.id));
        opener.current = t ? t.id : null;
        if (page && roomy) setPane({ token: card.source.viewerToken, card });
        else go({ name: 'source', token: card.source.viewerToken, card });
      } else {
        const u = safeHttpUrl(card.source.url);
        if (u) window.open(u, '_blank', 'noopener');
      }
    },
    feedback: (turn, value) => {
      const next = turn.fb === value ? 0 : value;
      update(turn.id, { fb: next });
      if (next) announce(next === 1 ? 'Thanks for the feedback.' : 'Thanks. We will use this to improve.');
      // The thanks, or after a thumbs-down the next steps (a person, or rephrase), come in under the card: bring them clear of the box.
      if (next) requestAnimationFrame(() => reveal(`#t-${turn.id} ${next === 1 ? '.thanks' : '.sorry'}`));
      if (turn.res?.id) {
        api.feedback(turn.res.id, next).catch(() => {
          update(turn.id, { fb: turn.fb });
          flash('Could not send feedback just now');
        });
      }
    },
    handoff: (turn) => startHandoff(turn),
    rephrase: (turn) => {
      setDraft(turn.q);
      requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
      });
    },
  };

  const onQuick = (b: QuickButton) => {
    if (b.action === 'answer') ask(b.value || b.label, 'button');
    else if (b.action === 'handoff') startHandoff(null);
    else {
      const u = safeHttpUrl(b.value);
      if (u) window.open(u, '_blank', 'noopener');
    }
  };

  const download = async () => {
    setMenu(false);
    const msgs: TranscriptMessage[] = [];
    for (const t of turns) {
      if (t.status !== 'done' || !t.res) continue;
      msgs.push({ role: 'visitor', text: t.q });
      msgs.push({
        role: 'bot',
        text: answerText(t.res).slice(0, 4000),
        sources: t.res.confidence === 'none' ? [] : t.res.cards.slice(0, 1).map((c) => sourceLine(c.source).slice(0, 300)),
      });
    }
    if (!msgs.length) return;
    flash('Preparing your PDF…');
    try {
      const blob = await api.transcript(msgs.slice(-120));
      downloadBlob(blob, `conversation-${new Date().toISOString().slice(0, 10)}.pdf`);
      flash('Conversation downloaded');
    } catch (e) {
      flash(errorText(e));
    }
  };

  // A new chat: the same fresh start in every mode; the full-page chat keeps the last one in its rail.
  const restart = () => {
    setMenu(false);
    setDrawer(false);
    setPane(null);
    stopSpeaking();
    go({ name: 'chat' });
    setTurns([]);
    setChatId(uid());
    setCategory(null);
    setFollowOff(false);
    setDraft('');
    bodyRef.current?.scrollTo({ top: 0 });
    announce('New chat.');
    focusHome();
  };

  const openChat = (c: Chat) => {
    setDrawer(false);
    setPane(null);
    stopSpeaking();
    go({ name: 'chat' });
    setChatId(c.id);
    setTurns(c.turns);
    setCategory(null);
    setFollowOff(false);
    setDraft('');
    scrollTo.current = c.turns[c.turns.length - 1]?.id ?? null;
    announce(`Opened: ${c.title}`);
    requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
  };

  const saveChats = (next: Chat[]) => {
    setChats(next);
    local.set(chatsKey, next.length ? next : null);
  };

  // The welcome's "You asked before" goes with the chats: "Kept only on this device · Clear all" leaves nothing behind.
  const forget = (gone: Chat[] | 'all') =>
    setRecent((r) => {
      const next = gone === 'all' ? [] : forgetAsked(r, gone);
      local.set('recent', next.length ? next : null);
      return next;
    });

  const deleteChat = (c: Chat) => {
    saveChats(dropChat(storedChats(), c.id));
    forget([c]);
    if (c.id === chatId) restart();
    announce(`Deleted: ${c.title}`);
  };

  const clearChats = () => {
    saveChats([]);
    forget('all');
    restart();
    announce('Cleared all chats on this device.');
  };

  const closeDrawer = () => {
    setDrawer(false);
    requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
  };

  // Back from a source: to the chip that opened it, else the question box.
  const toOpener = () => {
    requestAnimationFrame(() => {
      const chip = opener.current ? bodyRef.current?.querySelector<HTMLElement>(`#t-${opener.current} button.sc`) : null;
      if (chip) chip.focus({ preventScroll: true });
      else focusInput();
    });
  };

  const closePane = () => {
    setPane(null);
    toOpener();
  };

  const toggleWide = () => {
    setWide((w) => {
      local.set('wide', !w);
      return !w;
    });
    setResized((n) => n + 1);
  };

  const closeMenu = (refocus = true) => {
    setMenu(false);
    if (refocus) menuBtnRef.current?.focus({ preventScroll: true });
  };

  // Close the menu when focus or a click goes elsewhere in the widget.
  useEffect(() => {
    if (!menu) return;
    const root = rootRef.current;
    const onDown = (e: Event) => {
      const path = e.composedPath();
      if (menuRef.current && !path.includes(menuRef.current) && menuBtnRef.current && !path.includes(menuBtnRef.current)) setMenu(false);
    };
    root?.addEventListener('pointerdown', onDown);
    return () => root?.removeEventListener('pointerdown', onDown);
  }, [menu]);

  // ------------------------------------------------------------------ keyboard
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && menu && menuRef.current && !e.composedPath().includes(menuRef.current)) setMenu(false);
    if (e.key !== 'Escape') return;
    if (nudge && !open) return dismissNudge();
    if (menu) return closeMenu();
    if (sheet) {
      setSheet(null);
      return focusInput();
    }
    if (voice.phase === 'listening') return cancelVoice();
    if (pane) return closePane();
    if (view.name !== 'chat') {
      setView({ name: 'chat' });
      return view.name === 'source' ? toOpener() : focusInput();
    }
    if (speaking) return stopSpeaking();
    closePanel();
  };

  // ------------------------------------------------------------------ render
  // The saved look, wearing the page's colours and type while following it.
  const followed = following && !!pageLook;
  const look = useMemo<Look>(() => {
    const saved = appearance ?? FIRST_LOOK;
    return followed ? followLook(saved, pageLook) : saved;
  }, [appearance, followed, pageLook]);
  const vars = useMemo(() => rootStyle(look, boot.theme, siteFont, scale, headFont), [look, scale]);

  const chips = useMemo(() => (config ? rankSuggestions(config.suggestions, config.faqHints, pageWords(), 4) : []), [config]);
  const lastAnswered = [...turns].reverse().find((t) => t.status === 'done' && t.res && t.res.confidence !== 'none');
  const followChip = !followOff && lastAnswered && draft && voice.phase === 'idle' && looksLikeFollowUp(draft) ? lastAnswered.q : null;
  const left = appearance?.position === 'left';
  const contact = leadForm(mode, !!config?.contact.enabled).show;
  const logo = safeHttpUrl(appearance?.logoUrl);
  // Following the page, the chat takes its flat ground too: a fabric texture would be another brand's.
  const pattern = followed ? 'none' : oneOf(PATTERNS, appearance?.pattern, 'weave');
  const band = appearance?.header === 'band';
  const nudgeText = textOf(appearance?.nudge).trim().slice(0, 90);
  const launcherKind = oneOf(LAUNCHER_STYLES, appearance?.launcher, 'round');
  // In the dashboard's preview the bubble follows the owner's typing: it shows again as soon as there are words.
  useEffect(() => {
    if (!boot.preview || embedded || !S.current.config) return;
    nudgeOff.current = false;
    setNudge(!!nudgeText && !S.current.open);
  }, [nudgeText]);
  // The newest reply already offers a person (not found, failed, a thumb down, the shop's contact card):
  // the chip over the box would only say it twice.
  const lastTurn = turns[turns.length - 1];
  const lastOffersPerson =
    !!lastTurn && (lastTurn.status === 'error' || (lastTurn.status === 'done' && (lastTurn.res?.confidence === 'none' || lastTurn.fb === -1 || lastTurn.res?.cards[0]?.kind === 'contact')));
  // The rail sits beside the conversation in the full-page chat, unless the window is narrow (then it is a drawer).
  const railShown = page && !narrow;
  const onScale = (d: number) => {
    const next = Math.round(Math.min(1.3, Math.max(0.9, scale + d)) * 10) / 10;
    setScale(next);
    local.set('scale', next);
    announce(`Text size ${Math.round(next * 100)} percent`);
  };
  const pickCategory = (c: CategoryRef | null) => {
    setCategory(c);
    announce(c ? `Searching only ${c.name}.` : 'Searching all documents.');
  };
  // The header's line says only what is happening now: where answers come from is the footer's promise, made once,
  // and listening has its own line over the box.
  const status = speaking ? 'Reading aloud…' : unread ? 'New reply from the team' : '';
  // Beside the rail, the header names the open chat; the rail already carries the assistant's name.
  const heading = !railShown ? name : mode === 'paused' ? 'Leave your question' : (chats.find((c) => c.id === chatId)?.title ?? turns[0]?.q ?? 'New chat');

  // Bubble mode draws nothing until there is a config: a fresh one, or the copy kept from an earlier visit.
  if (!config && !embedded) return null;

  const micTitle =
    engine === 'browser'
      ? 'Ask by voice. Your browser may send the audio to its speech service to turn it into text.'
      : 'Ask by voice. Your speech is turned into text on our server and not kept.';

  // A reply that already said it is not answering carries the notice and its button: the thread does not repeat it.
  const toldInThread = turns.some((t) => saysNotAnswering(t.res));
  const threadNotice = notice && !toldInThread && turns[turns.length - 1]?.status !== 'loading' ? notice : null;
  const noticeHead = noticeHeading(mode, (config?.suggestions.length ?? 0) > 0);

  let content;
  if (!config) {
    content = failed ? (
      <Down
        reason={failed}
        onRetry={() => {
          setFailed(null);
          setReload((n) => n + 1);
        }}
      />
    ) : (
      <div aria-busy="true" aria-label="Loading">
        <div class="sk sk-av" />
        <div class="sk" style={{ width: '70%', height: '22px' }} />
        <div class="sk" style={{ width: '50%' }} />
        <div class="sk sk-row" style={{ marginTop: '22px' }} />
        <div class="sk sk-row" />
        <div class="sk sk-row" />
      </div>
    );
  } else if (view.name === 'source') {
    content = (
      <SourceView
        api={api}
        token={view.token}
        card={view.card}
        onBack={() => {
          setView({ name: 'chat' });
          toOpener();
        }}
      />
    );
  } else if (view.name === 'handoff') {
    content = (
      <HandoffView
        name={name}
        prompt={config.contact.prompt}
        message={view.message}
        onSubmit={(f) => submitLead(f, view.questionId)}
        onBack={() => {
          setView({ name: 'chat' });
          focusInput();
        }}
        variant={asking ? 'question' : 'person'}
        canGoBack={mode !== 'paused'}
      />
    );
  } else if (view.name === 'person' && lead) {
    content = (
      <PersonView
        lead={lead}
        messages={leadMsgs}
        onBack={mode === 'paused' ? null : () => setView({ name: 'chat' })}
        onNew={() => {
          local.set(leadKey, null);
          setLead(null);
          setLeadMsgs([]);
          // Paused, the new conversation starts from the paused screen, with its notice, not from a bare form.
          go(mode === 'paused' ? { name: 'chat' } : { name: 'handoff', questionId: null, message: '' });
        }}
      />
    );
  } else if (view.name === 'saved') {
    content = (
      <SavedView
        saved={saved}
        onBack={() => setView({ name: 'chat' })}
        onRemove={(id) =>
          setSaved((list) => {
            const next = list.filter((s) => s.id !== id);
            local.set('saved', next);
            return next;
          })
        }
      />
    );
  } else if (mode === 'paused') {
    // Paused: no answers, chips or quick buttons; visitors can still leave their question, and get back to a
    // conversation with the team. The assistant's notice opens the form, under its face and name.
    content = (
      <>
        {lead && <Resume unread={unread} onResume={() => go({ name: 'person' })} />}
        <HandoffView
          // Kept across a recent chat opened from the rail: what the visitor typed stays.
          key="paused"
          name={name}
          prompt={config.contact.prompt}
          message={[...turns].reverse()[0]?.q.slice(0, 500) ?? ''}
          onSubmit={(f) => submitLead(f, null)}
          onBack={() => undefined}
          variant="question"
          canGoBack={false}
          autoFocus={false}
          notice={notice ? { who: { name, logo }, text: notice, heading: noticeHead } : null}
        />
      </>
    );
  } else {
    content = (
      <>
        {turns.length === 0 ? (
          <Welcome
            config={config}
            name={name}
            logo={logo}
            hero={page}
            rail={railShown}
            chips={chips}
            recent={recent}
            category={category}
            lead={lead}
            unread={unread}
            contact={contact}
            notice={notice}
            noticeHeading={noticeHead}
            onAsk={(q, via) => ask(q, via)}
            onCategory={pickCategory}
            onQuick={onQuick}
            onHandoff={() => startHandoff(null)}
            onResume={() => go({ name: 'person' })}
            {...(asking ? { onLeaveQuestion: () => leaveQuestion(null) } : {})}
          />
        ) : (
          lead && <Resume unread={unread} onResume={() => go({ name: 'person' })} />
        )}
        {turns.length > 0 && (
          <div class="thread">
            {turns.map((t, i) => (
              <TurnView
                key={t.id}
                turn={t}
                who={{ name, logo }}
                first={i === 0}
                speaking={speaking}
                savedIds={savedIds}
                contact={contact}
                localOnly={localOnly}
                handoffLabel="Leave your question"
                personLabel={personLabel}
                on={actions}
              />
            ))}
            {/* A chat whose replies came before the plan ran out: the notice is the newest message, said once. */}
            {threadNotice && <Notice heading={noticeHead} text={threadNotice} onLeave={asking ? () => leaveQuestion(null) : undefined} />}
          </div>
        )}
      </>
    );
  }

  const links = config ? quickLinksFor(mode, config.quickButtons, contact) : [];
  const railProps = config && {
    name,
    logo,
    chats,
    chatId,
    categories: mode === 'paused' ? [] : config.categories,
    category,
    quick: links,
    savedCount: saved.length,
    contact,
    personLabel,
    scale,
    credit: boot.credit ? `${boot.base}/` : null,
    onNew: mode === 'paused' ? null : restart,
    onOpen: openChat,
    onDelete: deleteChat,
    onClear: clearChats,
    // In the drawer, a choice closes it: focus goes back to the button that opened it, not to the page.
    onCategory: (c: CategoryRef | null) => {
      if (drawer) closeDrawer();
      pickCategory(c);
    },
    onQuick: (b: QuickButton) => {
      if (drawer && b.action === 'link') closeDrawer();
      else setDrawer(false);
      onQuick(b);
    },
    onSaved: () => {
      setDrawer(false);
      setPane(null);
      go({ name: 'saved' });
    },
    onHandoff: () => {
      setDrawer(false);
      setPane(null);
      startHandoff(null);
    },
    onScale: onScale,
  };

  // The question box is drawn everywhere but the form and the person chat; a toast sits over it when it is there.
  const boxed = !!config && view.name !== 'handoff' && !(view.name === 'person' && lead) && composerShown(mode);
  const toastEl = toast && (
    <div class="toast" key={toast.n} aria-hidden="true">
      {toast.text}
    </div>
  );

  const panel = open && (
    <div
      class={`panel pat-${pattern}${band ? ' band' : ''}${closing ? ' closing' : ''}${left ? ' left' : ''}${scrolled ? ' scrolled' : ''}${wide && !embedded ? ' wide' : ''}${resized ? ` rs${resized % 2}` : ''}${pane ? ' has-pane' : ''}`}
      id="sutra-panel"
      role={embedded ? 'region' : 'dialog'}
      aria-labelledby={railShown ? undefined : 'sutra-title'}
      aria-label={railShown ? name : undefined}
    >
      {railShown && railProps && <Rail {...railProps} onClose={null} />}
      <div class="main">
        <div class="hd">
          {page && narrow && config && (
            <button
              type="button"
              class="ib"
              ref={toggleRef}
              aria-label="Show chats"
              title="Chats"
              aria-haspopup="dialog"
              aria-expanded={drawer}
              onClick={() => {
                setMenu(false);
                setDrawer(true);
              }}
            >
              <Icon name="menu" size={20} />
            </button>
          )}
          <div class="avatar" aria-hidden="true">
            {logo ? <img src={logo} alt="" /> : name.charAt(0).toUpperCase()}
          </div>
          <div class="hd-text">
            <h2 class="hd-title" id="sutra-title" tabIndex={-1} ref={titleRef}>
              {heading}
            </h2>
            {status && <p class="hd-sub">{status}</p>}
          </div>
          {!embedded && config && (
            <button type="button" class="ib xpand" aria-label="Larger chat window" title={wide ? 'Smaller chat window' : 'Larger chat window'} aria-pressed={wide} onClick={toggleWide}>
              <Icon name={wide ? 'shrink' : 'grow'} size={18} />
            </button>
          )}
          {config && (
            <button
              type="button"
              class="ib"
              ref={menuBtnRef}
              aria-label="More options"
              title="More options"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => (menu ? closeMenu(false) : setMenu(true))}
            >
              <Icon name="more" size={20} />
            </button>
          )}
          {!embedded && (
            <button type="button" class="ib" aria-label="Close chat" title="Close" onClick={closePanel}>
              <Icon name="x" size={20} />
            </button>
          )}
        </div>
        {(offline || stale) && (
          <p class="off">
            <Icon name="info" size={15} />
            {offline ? OFFLINE_NOTE : STALE_NOTE}
          </p>
        )}
        {menu && config && (
          <Menu
            menuRef={menuRef}
            scale={scale}
            onScale={onScale}
            savedCount={saved.length}
            canDownload={turns.some((t) => t.status === 'done')}
            contact={contact}
            hasTurns={turns.length > 0}
            quick={links}
            onQuick={(b) => {
              setMenu(false);
              onQuick(b);
            }}
            onSaved={() => {
              setMenu(false);
              go({ name: 'saved' });
            }}
            onDownload={() => void download()}
            onHandoff={() => startHandoff(null)}
            handoffLabel={personLabel}
            onRestart={mode === 'paused' ? null : restart}
          />
        )}
        <div
          class="body"
          ref={bodyRef}
          onScroll={(e) => {
            const b = e.currentTarget as HTMLDivElement;
            if (view.name === 'chat') chatScroll.current = b.scrollTop;
            setScrolled(b.scrollTop > 4);
            setAway(view.name === 'chat' && b.scrollHeight - b.scrollTop - b.clientHeight > b.clientHeight);
          }}
        >
          {content}
        </div>
        {config && view.name !== 'handoff' && (view.name === 'person' && lead ? <PersonComposer onSend={sendPerson} /> : composerShown(mode) && (
          <Composer
            api={api}
            value={draft}
            onValue={setDraft}
            onSend={(text, via) => ask(text, via)}
            onUserType={() => {
              touched.current = true;
            }}
            placeholder={category ? `Ask about ${category.name}…` : 'Ask a question…'}
            category={category}
            onClearCategory={() => setCategory(null)}
            categories={turns.length && !category && view.name === 'chat' ? config.categories : []}
            onCategory={(c) => {
              setCategory(c);
              announce(`Searching only ${c.name}.`);
            }}
            follow={followChip}
            onClearFollow={() => setFollowOff(true)}
            voice={voice}
            mic={{ available: !!config.voice.enabled && !!engine && micAllowed(mode), title: micTitle }}
            onMic={onMic}
            inputRef={inputRef}
            micRef={micRef}
            levelRef={levelRef}
            footer="Answers come only from our documents."
            onPerson={contact && !notice && !railShown && turns.length > 0 && view.name === 'chat' && !lastOffersPerson ? () => startHandoff(null) : null}
            personLabel={personLabel}
            toast={toastEl}
            onJump={
              away && view.name === 'chat' && turns.length
                ? () => {
                    const el = bodyRef.current?.querySelector<HTMLElement>(`#t-${turns[turns.length - 1]?.id}`);
                    if (el) scrollIn(el);
                    // The button goes once the latest answer is in view: keep focus in the widget.
                    focusHome();
                  }
                : null
            }
          />
        ))}
        {sheet === 'voice' && engine && (
          <VoiceSheet
            engine={engine}
            onCancel={() => {
              setSheet(null);
              focusInput();
            }}
            onStart={() => {
              local.set('voiceOk', true);
              void startVoice();
            }}
          />
        )}
        {sheet === 'denied' && (
          <DeniedSheet
            onClose={() => {
              setSheet(null);
              focusInput();
            }}
          />
        )}
        {!boxed && toastEl}
      </div>
      {pane && (
        <aside class="pane" aria-label="Source">
          <SourceView key={pane.token} api={api} token={pane.token} card={pane.card} pane onBack={closePane} />
        </aside>
      )}
      {page && narrow && drawer && railProps && (
        <Drawer onClose={closeDrawer}>
          <Rail {...railProps} onClose={closeDrawer} />
        </Drawer>
      )}
    </div>
  );

  return (
    <div class={`root ${boot.mode}${open ? ' is-open' : ''}${followed ? ' follow' : ''}`} style={vars} ref={rootRef} onKeyDown={onKey}>
      {!embedded && (
        <div class={`dock${left ? ' left' : ''}${launcherKind === 'pill' ? ' pill' : ''}`}>
          <Launcher
            kind={launcherKind}
            label={textOf(appearance?.launcherLabel).trim().slice(0, 24) || 'Ask us'}
            name={name}
            logo={logo}
            open={open}
            unread={unread}
            launcherRef={launcherRef}
            onClick={() => (open ? closePanel() : openPanel())}
          />
          {nudge && !open && nudgeText && mode !== 'paused' && (
            <Nudge
              text={nudgeText}
              name={name}
              logo={logo}
              chips={chips.filter((q) => q.length <= 40).slice(0, 2)}
              onOpen={openPanel}
              onAsk={(q) => {
                openPanel();
                askRef.current(q, 'suggestion');
              }}
              onDismiss={dismissNudge}
            />
          )}
        </div>
      )}
      {panel}
      <div class="sr" role="status" aria-live="polite">
        {said}
      </div>
    </div>
  );
}

