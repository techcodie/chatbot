import { describe, expect, it } from 'vitest';
import { pickVoiceFrom } from '../src/speak';
import { chooseVoiceEngine, type VoiceCaps } from '../src/voice';

type Force = 'auto' | 'server' | 'browser';
type Setting = 'auto' | 'server';
const FORCES: Force[] = ['auto', 'server', 'browser'];
const SETTINGS: Setting[] = ['auto', 'server'];
const BOOLS = [true, false];

type Engine = 'browser' | 'server' | null;
const B = 'browser' as const;
const S = 'server' as const;

/** The 48 results from spec §6.6, written by hand rather than computed, so a wrong rule in the code cannot be copied
 *  into the expectation. Each row is (force, setting) over the capabilities in this order:
 *  browser speech + recorder + server speech, then B R -, B - S, B - -, - R S, - R -, - - S, - - -. */
const TABLE: Record<`${Force}/${Setting}`, Engine[]> = {
  // The owner keeps voice on the server: never the browser's speech service.
  'auto/server': [S, null, null, null, S, null, null, null],
  'server/server': [S, S, null, null, S, S, null, null],
  'browser/server': [S, null, null, null, S, null, null, null],
  // The setting on auto: the behaviour before the setting existed.
  'auto/auto': [B, B, B, B, S, null, null, null],
  'server/auto': [S, S, null, null, S, S, null, null],
  'browser/auto': [B, B, B, B, null, null, null, null],
};

describe('chooseVoiceEngine', () => {
  it('follows the table for every combination', () => {
    let n = 0;
    for (const force of FORCES)
      for (const setting of SETTINGS) {
        let i = 0;
        for (const browser of BOOLS)
          for (const recorder of BOOLS)
            for (const serverAvailable of BOOLS) {
              const caps: VoiceCaps = { browser, recorder };
              expect(chooseVoiceEngine(force, setting, serverAvailable, caps), JSON.stringify({ force, setting, caps, serverAvailable })).toBe(TABLE[`${force}/${setting}`][i]);
              i++;
              n++;
            }
      }
    expect(n).toBe(48);
  });

  it('never uses browser speech when the owner keeps voice on the server', () => {
    for (const force of FORCES)
      for (const browser of BOOLS)
        for (const recorder of BOOLS)
          for (const serverAvailable of BOOLS) expect(chooseVoiceEngine(force, 'server', serverAvailable, { browser, recorder })).not.toBe('browser');
    expect(chooseVoiceEngine('browser', 'server', true, { browser: true, recorder: true })).toBe('server');
    expect(chooseVoiceEngine('browser', 'server', false, { browser: true, recorder: true })).toBeNull();
  });

  it('hides the microphone when the server keeps voice but has no speech', () => {
    expect(chooseVoiceEngine('auto', 'server', false, { browser: true, recorder: true })).toBeNull();
  });

  it("keeps today's behaviour with the setting on auto", () => {
    expect(chooseVoiceEngine('auto', 'auto', true, { browser: true, recorder: true })).toBe('browser');
    expect(chooseVoiceEngine('browser', 'auto', false, { browser: true, recorder: false })).toBe('browser');
    expect(chooseVoiceEngine('auto', 'auto', true, { browser: false, recorder: true })).toBe('server');
  });
});

describe('pickVoiceFrom', () => {
  const online = { lang: 'en-IN', name: 'Google Indian English', localService: false };
  const localGb = { lang: 'en-GB', name: 'Daniel', localService: true };
  const localHi = { lang: 'hi-IN', name: 'Lekha', localService: true };

  it('prefers the exact language among all voices', () => {
    expect(pickVoiceFrom([localGb, online], 'en-IN', false)).toBe(online);
  });

  it('takes only voices on the device when localOnly', () => {
    expect(pickVoiceFrom([online, localGb], 'en-IN', true)).toBe(localGb);
    expect(pickVoiceFrom([online, localHi], 'hi-IN', true)).toBe(localHi);
  });

  it('returns null with no voice on the device', () => {
    expect(pickVoiceFrom([online], 'en-IN', true)).toBeNull();
    expect(pickVoiceFrom([], 'en-IN', false)).toBeNull();
  });
});
