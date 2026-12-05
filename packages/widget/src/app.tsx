import { LAUNCHER_STYLES, PATTERNS, type AnswerCard, type Appearance, type AskVia, type CategoryRef, type QuickButton, type WidgetConfig } from '@sutra/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Api, ApiError, type LeadMessage, type TranscriptMessage } from './api';
import { composerShown, currentAvailability, leadForm, micAllowed, noticeText, type WidgetAvailability } from './availability';
import type { Boot } from './boot';
import { TurnView } from './cards';
import { Composer, PersonComposer, type VoiceUi } from './composer';
import { followPage, followsPage, type PageLook } from './follow';
import { Icon } from './icons';
import { Launcher, Nudge } from './launcher';
import { pageWords, rankSuggestions } from './relevance';
import { speak } from './speak';
import type { Lead, SavedAnswer, Speaking, Turn, TurnActions, View } from './state';
import { local, session, visitorId } from './store';
import { FIRST_LOOK, oneOf, readSiteFont, rootStyle, textOf, type Look } from './theme';
import { answerText, copyOf, copyText, downloadBlob, looksLikeFollowUp, reducedMotion, safeHttpUrl, sourceLine, speechOf, uid } from './util';
import { DeniedSheet, errorText, HandoffView, Menu, PersonView, ResumeButton, SavedView, SourceView, VoiceSheet, Welcome, type LeadForm } from './views';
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

const coarse = () => {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
};

export function App({ boot, ctl }: { boot: Boot; ctl: Controller }) {
  const api = useMemo(() => new Api(boot, visitorId()), []);
  // The latest reply's availability: a plan can run out, or be renewed, while the page is open.
  const [lastAvailability, setLastAvailability] = useState<WidgetAvailability | undefined>(undefined);
  api.onAvailability = setLastAvailability;
  const embedded = boot.mode !== 'bubble';
  const turnsKey = boot.mode === 'inline' ? null : `turns:${boot.key}`;
  const leadKey = `lead:${boot.key}`;
  // Set once the chat has been opened or the greeting bubble dismissed: the bubble then stays away for this tab session.
  const nudgeKey = `nudge-off:${boot.key}`;

  const [config, setConfig] = useState<WidgetConfig | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<Appearance | null>(null);
  const [open, setOpen] = useState(() => embedded || boot.open || session.get(`open:${boot.key}`, false));
  const [closing, setClosing] = useState(false);
  const [view, setView] = useState<View>({ name: 'chat' });
  const [turns, setTurns] = useState<Turn[]>(() => (turnsKey ? session.get<Turn[]>(turnsKey, []).filter((t) => t.status === 'done' && t.res) : []));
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
  const [nudge, setNudge] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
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
  const S = useRef({ turns, category, followOff, config, open, view, lead });
  S.current = { turns, category, followOff, config, open, view, lead };

  const lang = config?.voice.lang ?? 'en-IN';
  const name = textOf(appearance?.botName) || config?.name || 'Assistant';
  const engine = config ? voiceEngine(boot.voice, config.sttFallback, config.voice.engine ?? 'auto') : null;
  // "Keep voice on this server": read aloud only with voices on the visitor's own device.
  const localOnly = config?.voice.engine === 'server';
  const mode = currentAvailability(config?.availability, lastAvailability);
  const notice = noticeText(mode, (config?.suggestions.length ?? 0) > 0);
  const asking = leadForm(mode, !!config?.contact.enabled).variant === 'question';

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

  const scrollIn = (el: HTMLElement) => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTo({ top: Math.max(0, el.offsetTop - 12), behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  const update = (id: string, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const stopSpeaking = () => {
    stopSpeech.current?.();
    stopSpeech.current = null;
    setSpeaking(null);
  };

  // ------------------------------------------------------------------ config
  useEffect(() => {
    api.config().then(
      (c) => {
        setConfig(c);
        setAppearance(c.appearance);
      },
      (e: unknown) => {
        const m = errorText(e);
        setFailed(m);
        console.warn(`[Sutra] ${m}`);
      },
    );
  }, []);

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
    // A tapped chip or button may disappear with the welcome screen: keep focus inside the widget.
    if (via === 'suggestion' || via === 'button') {
      if (coarse()) titleRef.current?.focus({ preventScroll: true });
      else inputRef.current?.focus({ preventScroll: true });
    }
    api.ask({ question: q, categoryId: st.category?.id ?? null, via, previous }).then(
      (res) => {
        if (res.availability) setLastAvailability(res.availability);
        const done: Turn = { ...turn, status: 'done', res };
        update(turn.id, { status: 'done', res });
        // Reveal the answer under its question (only if this is still the newest question).
        if (S.current.turns[S.current.turns.length - 1]?.id === turn.id || S.current.turns.length === 0) scrollTo.current = turn.id;
        announce(res.confidence === 'none' ? 'That is not in our documents.' : `Answer from ${res.cards[0]?.source.title ?? 'our documents'}: ${answerText(res).slice(0, 180)}`);
        if (via === 'voice' && S.current.config?.voice.handsFree && res.cards.length && res.confidence !== 'none') speakTurn(done, 0, true);
      },
      (e: unknown) => update(turn.id, { status: 'error', error: errorText(e) }),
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
    if (!embedded) session.set(`open:${boot.key}`, true);
  };
  const closePanel = () => {
    if (embedded) return;
    voiceRef.current?.cancel();
    voiceRef.current = null;
    setVoice({ phase: 'idle', countdown: null, n: 0 });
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
    const t = setTimeout(() => (coarse() ? titleRef.current?.focus({ preventScroll: true }) : inputRef.current?.focus({ preventScroll: true })), 60);
    return () => clearTimeout(t);
  }, [open, !!config]);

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
  useEffect(() => {
    if (!textOf(config?.appearance.nudge).trim() || embedded || boot.preview || nudgeRetired()) return;
    const t = setTimeout(() => {
      if (!nudgeRetired()) setNudge(true);
    }, 4000);
    return () => clearTimeout(t);
  }, [config]);

  // Opening the chat, by any route, retires the bubble for this tab session.
  useEffect(() => {
    if (open && !embedded) retireNudge();
  }, [open]);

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
    setView({ name: 'person' });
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
    const last = turn ?? [...S.current.turns].reverse().find((t) => t.status === 'done');
    setView({ name: 'handoff', questionId: turn?.res?.id ?? null, message: last ? last.q.slice(0, 500) : '' });
  };

  const startHandoff = (turn: Turn | null) => {
    setMenu(false);
    // From the menu, a visitor already talking to the team goes back to that conversation, even while the assistant
    // is not answering: the widget is the only place to read the team's replies.
    if (!turn && S.current.lead) {
      setView({ name: 'person' });
      return;
    }
    if (asking) {
      leaveQuestion(turn);
      return;
    }
    if (S.current.lead) {
      setView({ name: 'person' });
      return;
    }
    setView({ name: 'handoff', questionId: turn?.res?.id ?? null, message: turn ? `About my question: “${turn.q}”` : '' });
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
    if (engine === 'browser') voiceRef.current = startBrowserVoice(lang, h);
    else {
      const s = await startServerVoice(api, h);
      if (!S.current.open) s.cancel();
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
        const next = has ? list.filter((s) => s.id !== card.id) : [{ id: card.id, q: turn.q, text: copyOf(card).split('\n\nSource:')[0] ?? card.text, source: sourceLine(card.source), at: Date.now() }, ...list].slice(0, 50);
        local.set('saved', next);
        flash(has ? 'Removed from saved answers' : 'Saved on this device');
        return next;
      });
    },
    open: (card: AnswerCard) => {
      stopSpeaking();
      if (card.source.viewerToken) setView({ name: 'source', token: card.source.viewerToken, card });
      else {
        const u = safeHttpUrl(card.source.url);
        if (u) window.open(u, '_blank', 'noopener');
      }
    },
    feedback: (turn, value) => {
      const next = turn.fb === value ? 0 : value;
      update(turn.id, { fb: next });
      if (next) announce(next === 1 ? 'Thanks for the feedback.' : 'Thanks. We will use this to improve.');
      if (turn.res?.id) {
        api.feedback(turn.res.id, next).catch(() => {
          update(turn.id, { fb: turn.fb });
          flash('Could not send feedback just now');
        });
      }
    },
    handoff: (turn) => startHandoff(turn),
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

  const restart = () => {
    setMenu(false);
    stopSpeaking();
    setTurns([]);
    setCategory(null);
    setFollowOff(false);
    setView({ name: 'chat' });
    bodyRef.current?.scrollTo({ top: 0 });
    announce('Started over.');
    focusInput();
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
    if (voice.phase === 'listening') {
      voiceRef.current?.cancel();
      voiceRef.current = null;
      setVoice({ phase: 'idle', countdown: null, n: 0 });
      return;
    }
    if (view.name !== 'chat') {
      setView({ name: 'chat' });
      return focusInput();
    }
    if (speaking) return stopSpeaking();
    closePanel();
  };

  // ------------------------------------------------------------------ render
  // The saved look, wearing the page's colours while following it.
  const look = useMemo<Look>(() => {
    const saved = appearance ?? FIRST_LOOK;
    return following && pageLook ? { ...saved, ...pageLook } : saved;
  }, [appearance, following, pageLook]);
  const vars = useMemo(() => rootStyle(look, boot.theme, siteFont, scale), [look, scale]);

  const chips = useMemo(() => (config ? rankSuggestions(config.suggestions, config.faqHints, pageWords(), 4) : []), [config]);
  const lastAnswered = [...turns].reverse().find((t) => t.status === 'done' && t.res && t.res.confidence !== 'none');
  const followChip = !followOff && lastAnswered && draft && voice.phase === 'idle' && looksLikeFollowUp(draft) ? lastAnswered.q : null;
  const left = appearance?.position === 'left';
  const contact = leadForm(mode, !!config?.contact.enabled).show;
  const logo = safeHttpUrl(appearance?.logoUrl);
  const pattern = oneOf(PATTERNS, appearance?.pattern, 'weave');
  const band = appearance?.header === 'band';
  const nudgeText = textOf(appearance?.nudge).trim().slice(0, 90);
  const status =
    voice.phase === 'listening' ? 'Listening…' : voice.phase === 'busy' ? 'Turning speech into text…' : speaking ? 'Reading aloud…' : unread ? 'New reply from the team' : 'Answers from our documents';

  if (failed && !embedded) return null;
  if (!config && !embedded) return null;

  const micTitle =
    engine === 'browser'
      ? 'Ask by voice. Your browser may send the audio to its speech service to turn it into text.'
      : 'Ask by voice. Your speech is turned into text on our server and not kept.';

  let content;
  if (!config) {
    content = failed ? (
      <div class="note" role="alert">
        <Icon name="info" size={16} />
        <span>{failed}</span>
      </div>
    ) : (
      <div aria-busy="true" aria-label="Loading">
        <div class="sk" style={{ width: '70%', height: '22px' }} />
        <div class="sk" style={{ width: '50%' }} />
        <div class="sk" style={{ height: '120px', marginTop: '22px' }} />
      </div>
    );
  } else if (view.name === 'source') {
    content = <SourceView api={api} token={view.token} onBack={() => setView({ name: 'chat' })} />;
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
        onBack={() => setView({ name: 'chat' })}
        onNew={() => {
          local.set(leadKey, null);
          setLead(null);
          setLeadMsgs([]);
          setView({ name: 'handoff', questionId: null, message: '' });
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
    // conversation with the team. The notice is the form's prompt, read right after its heading.
    content = (
      <>
        {lead && <ResumeButton unread={unread} onResume={() => setView({ name: 'person' })} />}
        <HandoffView
          name={name}
          prompt={notice ?? config.contact.prompt}
          message={[...turns].reverse()[0]?.q.slice(0, 500) ?? ''}
          onSubmit={(f) => submitLead(f, null)}
          onBack={() => undefined}
          variant="question"
          canGoBack={false}
        />
      </>
    );
  } else {
    content = (
      <>
        <Welcome
          config={config}
          notice={notice}
          chips={chips}
          recent={recent}
          category={category}
          lead={lead}
          unread={unread}
          hasTurns={turns.length > 0}
          onAsk={(q, via) => ask(q, via)}
          onCategory={(c) => {
            setCategory(c);
            announce(c ? `Searching only ${c.name}.` : 'Searching all documents.');
          }}
          onQuick={onQuick}
          onResume={() => setView({ name: 'person' })}
          {...(asking ? { onLeaveQuestion: () => leaveQuestion(null) } : {})}
        />
        {turns.length > 0 && <div class="thread">{turns.map((t) => <TurnView key={t.id} turn={t} speaking={speaking} savedIds={savedIds} contact={contact} localOnly={localOnly} handoffLabel="Leave your question" personLabel={asking ? 'Leave your question' : 'Talk to a person'} on={actions} />)}</div>}
      </>
    );
  }

  const panel = open && (
    <div
      class={`panel pat-${pattern}${band ? ' band' : ''}${closing ? ' closing' : ''}${left ? ' left' : ''}`}
      id="sutra-panel"
      role={embedded ? 'region' : 'dialog'}
      aria-labelledby="sutra-title"
    >
      <div class="hd">
        <div class="avatar" aria-hidden="true">
          {logo ? <img src={logo} alt="" /> : name.charAt(0).toUpperCase()}
        </div>
        <div class="hd-text">
          <h2 class="hd-title" id="sutra-title" tabIndex={-1} ref={titleRef}>
            {name}
          </h2>
          <p class="hd-sub">{status}</p>
        </div>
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
      {menu && config && (
        <Menu
          menuRef={menuRef}
          scale={scale}
          onScale={(d) => {
            const next = Math.round(Math.min(1.3, Math.max(0.9, scale + d)) * 10) / 10;
            setScale(next);
            local.set('scale', next);
            announce(`Text size ${Math.round(next * 100)} percent`);
          }}
          savedCount={saved.length}
          canDownload={turns.some((t) => t.status === 'done')}
          contact={contact}
          hasTurns={turns.length > 0}
          onSaved={() => {
            setMenu(false);
            setView({ name: 'saved' });
          }}
          onDownload={() => void download()}
          onHandoff={() => startHandoff(null)}
          handoffLabel={asking ? 'Leave your question' : 'Talk to a person'}
          onRestart={restart}
        />
      )}
      <div
        class="body"
        ref={bodyRef}
        onScroll={(e) => {
          if (view.name === 'chat') chatScroll.current = (e.currentTarget as HTMLDivElement).scrollTop;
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
          follow={followChip}
          onClearFollow={() => setFollowOff(true)}
          voice={voice}
          mic={{ available: !!config.voice.enabled && !!engine && micAllowed(mode), title: micTitle }}
          onMic={onMic}
          inputRef={inputRef}
          levelRef={levelRef}
          footer={`Answers only from ${name}’s documents`}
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
      {toast && (
        <div class="toast" key={toast.n} aria-hidden="true">
          {toast.text}
        </div>
      )}
    </div>
  );

  return (
    <div class={`root ${boot.mode}${open ? ' is-open' : ''}`} style={vars} ref={rootRef} onKeyDown={onKey}>
      {!embedded && (
        <div class={`dock${left ? ' left' : ''}`}>
          <Launcher
            kind={oneOf(LAUNCHER_STYLES, appearance?.launcher, 'round')}
            label={textOf(appearance?.launcherLabel).trim().slice(0, 24) || 'Ask us'}
            name={name}
            logo={logo}
            open={open}
            unread={unread}
            launcherRef={launcherRef}
            onClick={() => (open ? closePanel() : openPanel())}
          />
          {nudge && !open && nudgeText && <Nudge text={nudgeText} name={name} onOpen={openPanel} onDismiss={dismissNudge} />}
        </div>
      )}
      {panel}
      <div class="sr" role="status" aria-live="polite">
        {said}
      </div>
    </div>
  );
}

