/** Read aloud with the browser's own voices, reporting each word as it is spoken. */
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

function pickVoice(lang: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const want = lang.toLowerCase();
  return (
    voices.find((v) => v.lang.toLowerCase() === want) ??
    voices.find((v) => v.lang.toLowerCase().replace('_', '-') === want) ??
    (want === 'en-in' ? voices.find((v) => /india|hindi|rishi|veena|neel|heera/i.test(v.name) && v.lang.startsWith('en')) : undefined) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en-gb')) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    null
  );
}

// Voices load asynchronously in Chrome; ask early so the first answer can use the right one.
if (canSpeak()) {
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
export function speak(text: string, lang: string, onWord: (range: [number, number]) => void, onEnd: () => void): () => void {
  if (!canSpeak()) {
    onEnd();
    return () => undefined;
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  const voice = pickVoice(lang);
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
