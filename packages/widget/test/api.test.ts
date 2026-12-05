import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../src/api';
import type { Boot } from '../src/boot';

const boot: Boot = {
  key: 'pk_made-up-key',
  base: 'https://sutra.example',
  mode: 'bubble',
  target: null,
  preview: false,
  theme: null,
  open: false,
  credit: false,
  voice: 'auto',
  ask: null,
};

function stubFetch(body: unknown) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('widget api', () => {
  it('switches to paused when a transcription says so, and returns no text', async () => {
    stubFetch({ text: '', availability: 'paused' });
    const api = new Api(boot, 'visitor-1');
    const seen: string[] = [];
    api.onAvailability = (a) => seen.push(a);
    expect(await api.transcribe(new Int16Array([1, 2, 3]))).toBe('');
    expect(seen).toEqual(['paused']);
  });

  it('returns the text and says nothing when the reply has no availability', async () => {
    stubFetch({ text: 'hello' });
    const api = new Api(boot, 'visitor-1');
    const onAvailability = vi.fn();
    api.onAvailability = onAvailability;
    expect(await api.transcribe(new Int16Array([1]))).toBe('hello');
    expect(onAvailability).not.toHaveBeenCalled();
  });

  it('sends the visitor question with a lead', async () => {
    const calls = stubFetch({ leadId: '1', token: 't' });
    const api = new Api(boot, 'visitor-1');
    await api.lead({ name: 'Asha', email: 'asha@example.com', consent: true, question: 'Do you ship to Pune?' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/v1/leads');
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ name: 'Asha', question: 'Do you ship to Pune?' });
  });
});
