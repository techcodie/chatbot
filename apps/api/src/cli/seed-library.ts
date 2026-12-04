/** Stores the built-in library once and queues it for reading. */
import { createContext } from '../context';
import { enqueueIngest, startBoss } from '../jobs';
import { ensureLibraryFiles } from '../services/library';

const ctx = await createContext({ role: 'cli', models: [], threads: 1, poolSize: 3 });
const boss = await startBoss('cli', ctx.log);
const { byBook, toRead } = await ensureLibraryFiles(ctx.sql, ctx.store);
for (const id of toRead) await enqueueIngest(boss, id);
console.log(`library files: ${byBook.size}, queued for reading: ${toRead.length}`);
await boss.stop({ graceful: false });
await ctx.sql.end();
// The API and the worker start only once init has ended: never let a leftover handle keep it waiting.
setTimeout(() => process.exit(0), 5000).unref();
