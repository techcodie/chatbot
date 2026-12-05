/** The billing tick keeps going past one workspace's error: the others still get their status, month and emails. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runBillingTick } from '../src/services/billing/tick';
import { mailRecorder, setBillingMode, setWorkspaceBilling, startHarness, type Harness } from './billing-helpers';

// One workspace whose owner lookup fails, as a database error for one odd row would.
const broken = new Set<string>();
vi.mock('../src/services/billing/state', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/billing/state')>();
  return {
    ...real,
    ownerContact: async (sql: Parameters<typeof real.ownerContact>[0], workspaceId: string) => {
      if (broken.has(workspaceId)) throw new Error('made-up failure for one workspace');
      return real.ownerContact(sql, workspaceId);
    },
  };
});

let h: Harness;
let mail: ReturnType<typeof mailRecorder>;

beforeAll(async () => {
  setBillingMode('manual');
  h = await startHarness();
  mail = mailRecorder();
});

afterAll(async () => {
  mail?.stop();
  setBillingMode('off');
  if (h) await h.close();
});

describe('the billing tick', () => {
  it('logs one workspace failing and still emails the next', async () => {
    const a = await h.signup('tickbroken');
    const b = await h.signup('tickfine');
    const ended = new Date(Date.now() - 60_000);
    for (const id of [a.workspaceId, b.workspaceId]) await setWorkspaceBilling(h.ctx.sql, id, { trial_ends_at: ended });
    broken.add(a.workspaceId);
    const report = await runBillingTick(h.ctx);
    expect(report.paused).toBeGreaterThanOrEqual(2);
    expect(mail.sent.filter((m) => m.to === b.email && m.subject === 'Your Sutra assistant is paused')).toHaveLength(1);
    expect(mail.sent.filter((m) => m.to === a.email)).toHaveLength(0);
  });
});
