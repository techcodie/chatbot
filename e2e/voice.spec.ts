import { expect, test } from '@playwright/test';

const DEMO = process.env.E2E_DEMO ?? 'http://localhost:4802';

/** A stand-in for the browser's speech recognition: "hears" a question in two bursts, like live captions. */
const fakeRecognition = () => {
  class FakeRecognition {
    lang = 'en-IN';
    interimResults = true;
    continuous = true;
    maxAlternatives = 1;
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    onstart: (() => void) | null = null;
    private timers: number[] = [];
    start() {
      (window as unknown as { __sutraLang?: string }).__sutraLang = this.lang;
      const result = (text: string, isFinal: boolean) => {
        const alt = { transcript: text, confidence: 0.9 };
        const r = Object.assign([alt], { isFinal, length: 1 });
        return { resultIndex: 0, results: Object.assign([r], { length: 1 }) };
      };
      this.onstart?.();
      this.timers.push(window.setTimeout(() => this.onresult?.(result('how do I book', false)), 300));
      this.timers.push(window.setTimeout(() => this.onresult?.(result('how do I book a fitting', true)), 900));
    }
    stop() {
      this.timers.forEach((t) => clearTimeout(t));
      setTimeout(() => this.onend?.(), 10);
    }
    abort() {
      this.stop();
    }
  }
  Object.defineProperty(window, 'SpeechRecognition', { value: FakeRecognition, configurable: true });
  Object.defineProperty(window, 'webkitSpeechRecognition', { value: FakeRecognition, configurable: true });
};

test('voice: speak a question (mocked SpeechRecognition), see live captions, get the answer', async ({ page }) => {
  await page.addInitScript(fakeRecognition);
  await page.goto(DEMO);
  await page.getByRole('button', { name: /Open chat with/ }).click();
  await page.getByRole('button', { name: 'Ask by voice' }).click();
  // The first time, the widget explains what happens to the voice and asks before listening.
  await page.getByRole('dialog', { name: 'Ask with your voice' }).getByRole('button', { name: 'Start speaking' }).click();
  // Live captions appear in the question box as the words are "heard".
  const box = page.getByRole('combobox', { name: 'Your question' });
  await expect(box).toHaveValue(/how do I book/i);
  // After a short silence the question is sent by itself and answered from the Shop Guide.
  const card = page.locator('section.card', { hasText: 'Shop Guide' }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { __sutraLang?: string }).__sutraLang)).toBe('en-IN');
});
