/**
 * Prints how the engine ranked passages for a question, for the sample bot or a bot slug.
 *   pnpm --filter @sutra/api why "How do I remove candle wax?" [--bot costume-atelier]
 */
import { answerQuestion } from '@sutra/engine';
import { config } from '../config';
import { createContext } from '../context';
import { THRESHOLDS } from '../services/ask';
import { loadScope } from '../services/scope';

const args = process.argv.slice(2);
const slug = args.includes('--bot') ? args[args.indexOf('--bot') + 1]! : 'costume-atelier';
const question = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--bot').join(' ');
const ctx = await createContext({ role: 'cli', models: ['embed', 'rerank', 'qa'], threads: config.apiThreads, poolSize: 2 });
const [bot] = await ctx.sql<{ id: string }[]>`SELECT id FROM bots WHERE slug = ${slug}`;
const loaded = bot ? await loadScope(ctx.sql, bot.id) : null;
if (!loaded) throw new Error(`bot ${slug} not found`);
const res = await answerQuestion(ctx, loaded.scope, { question, thresholds: THRESHOLDS, trace: true });
console.log(`confidence=${res.confidence} top=${res.topScore?.toFixed(2)} thresholds sure=${THRESHOLDS.rerankSure} partial=${THRESHOLDS.rerankPartial}`);
for (const s of res.trace?.steps ?? []) console.log(`  step ${s.name} ${s.fired ? 'fired' : '-'} ${Math.round(s.ms)}ms ${s.detail}`);
for (const p of res.trace?.passages ?? []) {
  console.log(`  ${(p.rerank ?? p.fused).toFixed(2).padStart(7)} kw=${p.keywordRank ?? '-'} vec=${p.vectorRank ?? '-'} | ${p.title} › ${p.heading ?? ''} | ${p.preview.slice(0, 110).replace(/\n/g, ' / ')}`);
}
await ctx.sql.end();
await ctx.models.dispose();
setTimeout(() => process.exit(0), 5000).unref();
