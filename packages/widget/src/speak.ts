/** Read aloud with the browser's own voices, reporting each word as it is spoken. */
type VoiceInfo = Pick<SpeechSynthesisVoice, 'lang' | 'name' | 'localService'>;

function synthAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

/** localOnly: true only when the browser has a voice with localService true. Voices load late in Chrome, so the
 *  read-aloud button may appear on the next render. */
export function canSpeak(localOnly = false): boolean {
  if (!synthAvailable()) return false;
  if (!localOnly) return true;
  try {
    return window.speechSynthesis.getVoices().some((v) => v.localService);
  } catch {
    return false;
  }
}

/** The voice for `lang`, best match first. With localOnly, only voices on the visitor's own device: online voices
 *  send the text to the browser maker's service, which the owner's "Keep voice on this server" rules out. */
export function pickVoiceFrom<V extends VoiceInfo>(voices: readonly V[], lang: string, localOnly: boolean): V | null {
  const pool = localOnly ? voices.filter((v) => v.localService) : voices;
  if (!pool.length) return null;
  const want = lang.toLowerCase();
  return (
    pool.find((v) => v.lang.toLowerCase() === want) ??
    pool.find((v) => v.lang.toLowerCase().replace('_', '-') === want) ??
    (want === 'en-in' ? pool.find((v) => /india|hindi|rishi|veena|neel|heera/i.test(v.name) && v.lang.startsWith('en')) : undefined) ??
    pool.find((v) => v.lang.toLowerCase().startsWith('en-gb')) ??
    pool.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    (localOnly ? pool[0] : undefined) ??
    null
  );
}

// Voices load asynchronously in Chrome; ask early so the first answer can use the right one.
if (synthAvailable()) {
  try {
    window.speechSynthesis.getVoices();
  } catch {
    // ignore
  }
}

/**
 * Speaks `text`; `onWord` receives the [start, end) of the word being spoken. Returns a function that
 * stops speaking. `onEnd` runs once, when speech finishes or is stopped.
 */
export function speak(
  text: string,
  lang: string,
  onWord: (range: [number, number]) => void,
  onEnd: () => void,
  localOnly = false,
): () => void {
  const voice = synthAvailable() ? pickVoiceFrom(window.speechSynthesis.getVoices(), lang, localOnly) : null;
  // With localOnly and no voice on the device, nothing is spoken rather than falling back to an online voice.
  if (!synthAvailable() || (localOnly && !voice)) {
    onEnd();
    return () => undefined;
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  if (voice) u.voice = voice;
  u.rate = 1;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    onEnd();
  };
  u.onboundary = (e) => {
    if (e.name && e.name !== 'word') return;
    const start = e.charIndex;
    let len = (e as SpeechSynthesisEvent & { charLength?: number }).charLength ?? 0;
    if (!len) {
      const m = /^[^\s]+/.exec(text.slice(start));
      len = m ? m[0].length : 1;
    }
    onWord([start, start + len]);
  };
  u.onend = end;
  u.onerror = end;
  synth.speak(u);
  return () => {
    synth.cancel();
    end();
  };
}
