/** Plans and billing for the operator: `pnpm --filter @sutra/api billing <command>` (DEPLOY.md section 15). */
import { createContext } from '../context';
import { runAdminCommand } from '../services/billing/admin';

const ctx = await createContext({ role: 'cli', models: [], threads: 1, poolSize: 2 });
let code = 1;
try {
  const out = await runAdminCommand(ctx, process.argv.slice(2));
  for (const line of out.lines) console.log(line);
  code = out.code;
} catch (err) {
  console.error((err as Error).message);
} finally {
  await ctx.sql.end({ timeout: 2 }).catch(() => undefined);
  setTimeout(() => process.exit(code), 2000).unref();
}
