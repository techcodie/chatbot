/** Razorpay for the operator: `pnpm --filter @sutra/api razorpay plans | sync [<workspace>]` (DEPLOY.md section 15). */
import { createContext } from '../context';
import { runRazorpayCommand } from '../services/billing/sync';

const ctx = await createContext({ role: 'cli', models: [], threads: 1, poolSize: 2 });
let code = 1;
try {
  const out = await runRazorpayCommand(ctx, process.argv.slice(2));
  for (const line of out.lines) console.log(line);
  code = out.code;
} catch (err) {
  console.error((err as Error).message);
} finally {
  await ctx.sql.end({ timeout: 2 }).catch(() => undefined);
  setTimeout(() => process.exit(code), 2000).unref();
}
