import { ApiError, type Api } from './api';

/** The question sends itself after this much silence. */
export const SILENCE_MS = 1200;
const NO_SPEECH_MS = 8000;
const MAX_MS = 30000;

export type VoiceErrorKind = 'denied' | 'no-mic' | 'no-speech' | 'network' | 'busy' | 'unsupported';

export interface VoiceHandlers {
  /** Live caption so far. */
  onText(text: string): void;
  /** 0..1 loudness, drives the thread waveform. */
  onLevel(level: number): void;
  /** Silence countdown started (its length in ms), or cancelled (null). */
  onCountdown(ms: number | null): void;
  /** True while the recording is being turned into text on our server. */
  onBusy(busy: boolean): void;
  /** Finished: `send` is true when it ended on silence with words captured (hands-free). */
  onEnd(text: string, send: boolean): void;
  onError(kind: VoiceErrorKind): void;
}

export interface VoiceSession {
  /** Stop listening and keep the words in the box. */
  stop(): void;
  /** Stop and forget (panel closed). */
  cancel(): void;
}

interface Alt {
  transcript: string;
}
interface Result {
  isFinal: boolean;
  length: number;
  [i: number]: Alt | undefined;
}
interface RecognitionEvent {
  resultIndex: number;
  results: { length: number; [i: number]: Result | undefined };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface VoiceCaps {
  browser: boolean;
  recorder: boolean;
}

/**
 * Which engine to use: the browser's own recognition, or recording + our server (Whisper). Pure, so every
 * combination is tested. force: the page's data-voice. setting: the owner's "Keep voice on this server".
 * serverAvailable: config.sttFallback.
 */
export function chooseVoiceEngine(
  force: 'auto' | 'server' | 'browser',
  setting: 'auto' | 'server',
  serverAvailable: boolean,
  caps: VoiceCaps,
): 'browser' | 'server' | null {
  if (setting === 'server') {
    // The owner's promise to visitors wins over the embed code: never the browser's speech service.
    if (force === 'server') return caps.recorder ? 'server' : null;
    return caps.recorder && serverAvailable ? 'server' : null;
  }
  if (force === 'browser') return caps.browser ? 'browser' : null;
  if (force === 'server') return caps.recorder ? 'server' : null;
  if (caps.browser) return 'browser';
  return caps.recorder && serverAvailable ? 'server' : null;
}

/** Which engine this browser can use, given the page's choice and the owner's setting. */
export function voiceEngine(
  force: 'auto' | 'server' | 'browser',
  serverAvailable: boolean,
  setting: 'auto' | 'server' = 'auto',
): 'browser' | 'server' | null {
  const caps: VoiceCaps = {
    browser: !!recognitionCtor(),
    recorder: typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof OfflineAudioContext !== 'undefined',
  };
  return chooseVoiceEngine(force, setting, serverAvailable, caps);
}

/** Built-in speech recognition (Chrome, Edge, Safari). The browser may send audio to its own service. */
export function startBrowserVoice(lang: string, h: VoiceHandlers): VoiceSession {
  const rec = new (recognitionCtor() as RecognitionCtor)();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = true;
  rec.maxAlternatives = 1;
  let finalText = '';
  let interim = '';
  let done = false;
  let heard = false;
  let pulse = 0;
  let raf = 0;
  let silence = 0;
  const text = () => `${finalText} ${interim}`.replace(/\s+/g, ' ').trim();
  const cleanup = () => {
    done = true;
    clearTimeout(silence);
    clearTimeout(idle);
    clearTimeout(cap);
    cancelAnimationFrame(raf);
    h.onCountdown(null);
    h.onLevel(0);
  };
  const finish = (send: boolean) => {
    if (done) return;
    cleanup();
    try {
      rec.stop();
    } catch {
      // already stopped
    }
    const t = text();
    h.onEnd(t, send && !!t);
  };
  const fail = (kind: VoiceErrorKind) => {
    if (done) return;
    cleanup();
    try {
      rec.abort();
    } catch {
      // ignore
    }
    h.onError(kind);
  };
  // Without the raw audio, the thread swells with each burst of recognised speech and settles.
  const tick = () => {
    pulse *= 0.93;
    h.onLevel(Math.min(1, 0.15 + pulse));
    raf = requestAnimationFrame(tick);
  };
  rec.onresult = (e) => {
    interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (!r) continue;
      const t = r[0]?.transcript ?? '';
      if (r.isFinal) finalText += ` ${t}`;
      else interim += ` ${t}`;
    }
    heard = true;
    pulse = 0.85;
    h.onText(text());
    clearTimeout(silence);
    h.onCountdown(SILENCE_MS);
    silence = window.setTimeout(() => finish(true), SILENCE_MS);
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') fail('denied');
    else if (e.error === 'audio-capture') fail('no-mic');
    else if (e.error === 'network') fail('network');
    else if (e.error === 'no-speech') fail('no-speech');
  };
  rec.onend = () => {
    if (!done) finish(heard);
  };
  const idle = window.setTimeout(() => {
    if (!heard) fail('no-speech');
  }, NO_SPEECH_MS);
  const cap = window.setTimeout(() => finish(true), MAX_MS);
  try {
    rec.start();
  } catch {
    fail('unsupported');
  }
  raf = requestAnimationFrame(tick);
  return {
    stop: () => finish(false),
    cancel: () => {
      if (done) return;
      cleanup();
      try {
        rec.abort();
      } catch {
        // ignore
      }
    },
  };
}

/** Decodes a recording and resamples it to 16 kHz mono 16-bit PCM (the last 30 s at most). */
async function toPcm16(blob: Blob): Promise<Int16Array> {
  const data = await blob.arrayBuffer();
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  try {
    const audio = await ctx.decodeAudioData(data);
    const frames = Math.max(1, Math.ceil(audio.duration * 16000));
    const off = new OfflineAudioContext(1, frames, 16000);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    const out = (await off.startRendering()).getChannelData(0);
    const start = Math.max(0, out.length - 16000 * 30);
    const pcm = new Int16Array(out.length - start);
    for (let i = start; i < out.length; i++) {
      const v = Math.max(-1, Math.min(1, out[i] ?? 0));
      pcm[i - start] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return pcm;
  } finally {
    void ctx.close();
  }
}

/**
 * For browsers without built-in recognition (Firefox): record with MediaRecorder, turn it into text
 * on our server with Whisper. Captions update while the visitor speaks; silence sends the question.
 */
export async function startServerVoice(api: Api, h: VoiceHandlers): Promise<VoiceSession> {
  const noop: VoiceSession = { stop() {}, cancel() {} };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    const name = (err as { name?: string }).name ?? '';
    h.onError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'no-mic');
    return noop;
  }
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ac = new AC();
  const analyser = ac.createAnalyser();
  analyser.fftSize = 1024;
  ac.createMediaStreamSource(stream).connect(analyser);
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t));
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  rec.start(400);

  const buf = new Float32Array(analyser.fftSize);
  const started = performance.now();
  let floor = 0.01;
  let heard = false;
  let lastLoud = started;
  let counting = false;
  let done = false;
  let raf = 0;
  let inflight = false;
  let lastPartial = 0;
  let caption = '';

  const release = () => {
    cancelAnimationFrame(raf);
    for (const t of stream.getTracks()) t.stop();
    void ac.close().catch(() => undefined);
    h.onCountdown(null);
    h.onLevel(0);
  };
  const recording = () => new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });

  const partial = async () => {
    inflight = true;
    try {
      const pcm = await toPcm16(recording());
      if (pcm.length > 12000 && !done) {
        const t = await api.transcribe(pcm, true);
        if (!done && t) {
          caption = t;
          h.onText(t);
        }
      }
    } catch {
      // live captions are best effort; the final transcript still comes
    } finally {
      inflight = false;
    }
  };

  const finish = (send: boolean) => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    h.onCountdown(null);
    h.onLevel(0);
    h.onBusy(true);
    rec.onstop = () => {
      void (async () => {
        release();
        try {
          const pcm = await toPcm16(recording());
          const text = pcm.length > 3200 ? await api.transcribe(pcm) : '';
          const t = text || caption;
          h.onBusy(false);
          if (!t && send) h.onError('no-speech');
          else h.onEnd(t, send && !!t);
        } catch (err) {
          h.onBusy(false);
          h.onError(err instanceof ApiError && (err.status === 429 || err.status === 503) ? 'busy' : 'network');
        }
      })();
    };
    try {
      rec.stop();
    } catch {
      release();
      h.onBusy(false);
      h.onEnd(caption, false);
    }
  };

  const loop = () => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += (buf[i] ?? 0) ** 2;
    const rms = Math.sqrt(sum / buf.length);
    const t = performance.now();
    if (t - started < 300) floor = Math.max(floor, rms);
    const threshold = Math.max(0.018, floor * 2.2);
    h.onLevel(Math.min(1, rms * 7));
    if (rms > threshold) {
      heard = true;
      lastLoud = t;
      if (counting) {
        counting = false;
        h.onCountdown(null);
      }
    } else if (heard && !counting && t - lastLoud > 120) {
      counting = true;
      h.onCountdown(SILENCE_MS - 120);
    }
    if (heard && t - lastLoud > SILENCE_MS) return finish(true);
    if (!heard && t - started > NO_SPEECH_MS) {
      done = true;
      try {
        rec.stop();
      } catch {
        // ignore
      }
      release();
      return h.onError('no-speech');
    }
    if (t - started > MAX_MS) return finish(true);
    if (heard && !inflight && t - lastPartial > 1800 && chunks.length) {
      lastPartial = t;
      void partial();
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    stop: () => finish(false),
    cancel: () => {
      if (done) return;
      done = true;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
      release();
    },
  };
}
