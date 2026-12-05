/** The widget's voice engine setting: 'auto' by default, 'server' when the owner picks it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUN } from './helpers';
import { setBillingMode, startHarness, type Harness } from './billing-helpers';

let h: Harness;

beforeAll(async () => {
  setBillingMode('off');
  h = await startHarness();
});

afterAll(async () => {
  if (h) await h.close();
});

describe('voice engine setting', () => {
  it('defaults to auto, saves server, ignores anything else and reaches the widget', async () => {
    const who = await h.signup('voice');
    const host = `voice-${RUN}.example`;
    const bot = await h.newBot(who, 'Voice shop', [host]);
    const settings = async () => (await h.call(who, 'GET', `/api/bots/${bot.id}`)).json<{ settings: { voice: { engine: string } } }>().settings.voice.engine;
    expect(await settings()).toBe('auto');
    expect((await h.call(who, 'PATCH', `/api/bots/${bot.id}`, { settings: { voice: { engine: 'server' } } })).statusCode).toBe(200);
    expect(await settings()).toBe('server');
    for (const bad of ['browser', 'x']) {
      await h.call(who, 'PATCH', `/api/bots/${bot.id}`, { settings: { voice: { engine: bad } } });
      expect(await settings()).toBe('server');
    }
    const { forgetPublishableKey } = await import('../src/routes/v1');
    forgetPublishableKey(bot.publishableKey);
    const config = (await h.app.inject({ method: 'GET', url: '/v1/widget/config', headers: { 'x-sutra-key': bot.publishableKey, origin: `https://${host}` } })).json<{ voice: { engine: string } }>();
    expect(config.voice.engine).toBe('server');
    // A bot saved before the setting existed reads as 'auto'.
    await h.ctx.sql`UPDATE bots SET settings = settings #- '{voice,engine}' WHERE id = ${bot.id}`;
    expect(await settings()).toBe('auto');
  });
});
