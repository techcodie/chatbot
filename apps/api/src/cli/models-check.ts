/** Downloads (first run) and verifies every model id, then times one call of each. */
import { resolve } from 'node:path';
import { ModelHub, MODEL_IDS } from '@sutra/engine/models';

const hub = new ModelHub({ cacheDir: resolve(process.env.MODELS_DIR ?? '.models'), threads: 4 });
const jobs = (process.argv[2] ?? 'embed,rerank,qa').split(',') as ('embed' | 'rerank' | 'qa' | 'stt')[];
const t0 = Date.now();
await hub.load(jobs);
for (const s of hub.statuses()) if (jobs.includes(s.job)) console.log(`${s.job.padEnd(7)} ${s.state.padEnd(7)} ${s.id} load=${s.loadMs}ms ${s.error ?? ''}`);
console.log(`all loaded in ${Date.now() - t0} ms`);
const q = 'How do I remove an ink stain from linen?';
const passages = [
  'Ink stains on white linen may be removed by soaking in sour milk, or by applying lemon juice and salt and laying the cloth in the sun.',
  'The ruff was a separate collar of starched linen, worn by men and women in the sixteenth century.',
  'Silk should be ironed on the wrong side with a moderately warm iron.',
];
if (hub.ready('embed')) {
  let t = Date.now();
  const v = await hub.embed([q], 'query');
  console.log(`embed query: dim=${v[0]?.length} ${Date.now() - t}ms`);
  const batch = Array.from({ length: 32 }, (_, i) => passages[i % 3]!.repeat(6));
  t = Date.now();
  await hub.embed(batch, 'passage');
  console.log(`embed 32 passages (~150 words each): ${Date.now() - t}ms`);
}
if (hub.ready('rerank')) {
  let t = Date.now();
  const s = await hub.rerank(q, passages);
  console.log(`rerank 3: ${s.map((x) => x.toFixed(2)).join(', ')} ${Date.now() - t}ms`);
  const thirty = Array.from({ length: 30 }, (_, i) => passages[i % 3]!.repeat(5));
  t = Date.now();
  await hub.rerank(q, thirty, 256);
  console.log(`rerank 30 x 256 tokens: ${Date.now() - t}ms`);
}
if (hub.ready('qa')) {
  const t = Date.now();
  const r = await hub.pinpoint(q, [passages[0]!.repeat(3)]);
  console.log(`qa: "${r[0]?.text}" score=${r[0]?.score.toFixed(3)} ${Date.now() - t}ms`);
}
void MODEL_IDS;
await hub.dispose();
setTimeout(() => process.exit(0), 5000).unref();
