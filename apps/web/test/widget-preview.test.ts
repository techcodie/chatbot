import { THEME_PRESETS, type Appearance } from '@sutra/shared';
import { describe, expect, it } from 'vitest';
import { readTurns } from '../../../packages/widget/src/chats';
import { STYLE_DEFAULTS, withStyleDefaults } from '../src/lib/appearance';
import { frameDocument, PREVIEW_KEY, previewConfig, sampleTurns, scriptJson } from '../src/lib/widget-preview';

const p = THEME_PRESETS.rani;
const look: Appearance = { preset: p.id, accent: p.accent, mode: p.mode, botName: 'Atelier Assistant', welcome: 'Namaste!', logoUrl: null, position: 'right', ...STYLE_DEFAULTS, follow: true };
const input = { appearance: look, quickButtons: [], suggestions: [], categories: [], contact: true, voice: true };

/** The JSON the frame reads back, as its boot script parses it. */
function frameData(doc: string): { config: { appearance: Appearance; quickButtons: unknown[] }; session: Record<string, string>; widget: Record<string, string>; quickNudge: boolean } {
  const m = /<script id="sutra-preview-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc);
  if (!m?.[1]) throw new Error('no data');
  return JSON.parse(m[1]);
}

describe('the Appearance preview frame', () => {
  it('keeps words typed by the owner inside the data script', () => {
    const evil = '</script><script>alert(1)</script><!--';
    const doc = frameDocument({ config: previewConfig({ ...input, quickButtons: [{ id: 'b', label: evil, action: 'answer', value: evil }], suggestions: [evil] }), view: 'welcome', site: null, now: 0 });
    expect(doc.match(/<script/g)).toHaveLength(3);
    expect(scriptJson(evil)).not.toMatch(/</);
    expect(frameData(doc).config.quickButtons).toEqual([{ id: 'b', label: evil, action: 'answer', value: evil }]);
  });

  it('opens the chat for the welcome and the answer, and leaves it closed for the closed view', () => {
    const data = (view: 'welcome' | 'answer' | 'closed') => frameData(frameDocument({ config: previewConfig(input), view, site: null, now: 0 }));
    expect(data('welcome').widget).toEqual({ 'data-bot': PREVIEW_KEY, 'data-open': '1', 'data-preview': '1' });
    expect(data('answer').widget['data-open']).toBe('1');
    // The closed view shows the greeting bubble, which the widget's preview mode keeps off.
    expect(data('closed').widget).toEqual({ 'data-bot': PREVIEW_KEY });
    expect(data('closed').quickNudge).toBe(true);
    expect(data('welcome').quickNudge).toBe(false);
  });

  it('draws the chat page as /b/<slug> does: the whole page, with the credit, and no stand-in website', () => {
    const doc = frameDocument({ config: previewConfig(input), view: 'answer', mode: 'page', site: null, now: 0 });
    expect(frameData(doc).widget).toEqual({ 'data-bot': PREVIEW_KEY, 'data-mode': 'page', 'data-credit': '1', 'data-preview': '1' });
    expect(doc).toContain('<div class="site" aria-hidden="true" hidden>');
    expect(frameData(doc).quickNudge).toBe(false);
  });

  it('loads the widget only from the boot script, after storage, speech recognition and the microphone are swapped out', () => {
    const doc = frameDocument({ config: previewConfig(input), view: 'welcome', site: null, now: 0 });
    // No widget tag of its own: if any swap fails, the boot script never offers the loader and the frame says so.
    expect(doc).not.toMatch(/<script[^>]*src=/);
    const boot = doc.slice(doc.indexOf('function memory'), doc.indexOf('window.__sutraLoad='));
    for (const swap of ["swap(window,'localStorage',L)", "swap(window,'sessionStorage',S)", "swap(window,'SpeechRecognition',undefined)", "swap(window,'webkitSpeechRecognition',undefined)", "swap(md,'getUserMedia',deny)"]) expect(boot).toContain(swap);
    expect(boot.indexOf('if(!ok)return;')).toBeLessThan(boot.indexOf('window.fetch='));
    expect(doc).toContain('if(window.__sutraLoad)window.__sutraLoad();else');
    // The greeting bubble's wait is shortened only once, as the widget starts, never for later timers.
    expect(doc).toContain('if(ms===4000){window.setTimeout=later;ms=500}');
  });

  it('seeds the example conversation in the shape the widget keeps, for the answer view only', () => {
    const answer = frameData(frameDocument({ config: previewConfig(input), view: 'answer', site: null, now: 1_000_000 }));
    const stored = JSON.parse(answer.session[`sutra:turns:${PREVIEW_KEY}`] ?? '[]');
    // The widget drops any stored turn it cannot draw: every example turn must survive its check.
    expect(readTurns(stored)).toHaveLength(2);
    expect(readTurns(sampleTurns(0))).toHaveLength(2);
    const welcome = frameData(frameDocument({ config: previewConfig(input), view: 'welcome', site: null, now: 0 }));
    expect(welcome.session).toEqual({});
  });

  it('shows the saved look rather than following the dashboard page, and only what the widget would offer', () => {
    const c = previewConfig({ ...input, suggestions: [' A? ', '', 'B?'], quickButtons: Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, label: i === 0 ? ' ' : `L${i}`, action: 'answer' as const, value: 'q' })) });
    expect(c.appearance.follow).toBe(false);
    expect(c.suggestions).toEqual(['A?', 'B?']);
    expect(c.quickButtons.map((b) => b.label)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  });

  it('puts the website logo on the page behind the chat only as a plain https address', () => {
    const doc = (logo: string) => frameDocument({ config: previewConfig(input), view: 'closed', site: { bg: '#fff', ink: '#123', accent: '#a3215f', logo }, now: 0 });
    expect(doc('https://shop.example/logo.png')).toContain('<img class="logo" src="https://shop.example/logo.png" alt="">');
    expect(doc('https://x.example/a.png" onerror="alert(1)')).not.toContain('onerror');
    expect(doc('javascript:alert(1)')).not.toContain('<img');
    expect(doc('https://cdn.example/logo.png?w=64&h=64')).toContain('src="https://cdn.example/logo.png?w=64&amp;h=64"');
  });

  it('lets only plain hex colours paint the page behind the chat', () => {
    const doc = frameDocument({ config: previewConfig(input), view: 'closed', site: { bg: 'red;}</style><script>', ink: '#123', accent: '#a3215f' }, now: 0 });
    expect(doc).toContain('background:#f7f2e9');
    expect(doc).toContain('color:#123');
    expect(doc.match(/<script/g)).toHaveLength(3);
  });
});

describe('settings without the style options', () => {
  it('start from the first values, keeping what was saved', () => {
    const old = { preset: p.id, accent: p.accent, mode: p.mode, botName: 'A', welcome: 'Hi', logoUrl: null, position: 'right' as const, launcher: 'pill' as const };
    const a = withStyleDefaults(old);
    expect(a.launcher).toBe('pill');
    expect(a.nudge).toBe('');
    expect(a.header).toBe('plain');
    expect(a.palette).toBeNull();
    const nulls = withStyleDefaults({ ...old, nudge: null, corners: null } as unknown as typeof old);
    expect(nulls.nudge).toBe('');
    expect(nulls.corners).toBe('soft');
  });
});
