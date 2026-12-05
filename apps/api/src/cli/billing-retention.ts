/** Paused workspaces past their 60 days: report (a dry run) or delete one after a typed confirmation. */
import { createInterface } from 'node:readline/promises';
import { createContext } from '../context';
import { runRetentionCommand } from '../services/billing/retention';

async function ask(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

const ctx = await createContext({ role: 'cli', models: [], threads: 1, poolSize: 2 });
let code = 1;
try {
  const out = await runRetentionCommand(ctx, process.argv.slice(2), { isTTY: !!process.stdin.isTTY, ask });
  for (const line of out.lines) console.log(line);
  code = out.code;
} catch (err) {
  console.error((err as Error).message);
} finally {
  await ctx.sql.end({ timeout: 2 }).catch(() => undefined);
  setTimeout(() => process.exit(code), 2000).unref();
}
