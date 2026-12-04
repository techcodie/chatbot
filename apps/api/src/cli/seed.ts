/**
 * Seeds the built-in library and the clearly marked "Costume Atelier (sample)" demo workspace.
 * Safe to run again: everything is created only when missing.
 *
 *   pnpm --filter @sutra/api seed
 */
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import PDFDocument from 'pdfkit';
import { toVector } from '@sutra/db';
import { normalizeQuestion } from '@sutra/engine';
import { PK_PREFIX, THEME_PRESETS } from '@sutra/shared';
import { config, REPO_ROOT } from '../config';
import { createContext } from '../context';
import { enqueueIngest, startBoss } from '../jobs';
import { DEMO_EMAIL } from '../routes/auth';
import { defaultSettings, type BotSettings } from '../services/bots';
import { addDocumentFromPath } from '../services/files';
import { addLibraryToBot, ensureLibraryFiles } from '../services/library';

/** The sample bot's publishable key is fixed so demo-site/index.html can embed it as-is. It is public by design. */
export const DEMO_PUBLISHABLE_KEY = `${PK_PREFIX}costumeatelier0demo`;
export const DEMO_PASSWORD = 'atelier-demo';
const DEMO_DIR = join(REPO_ROOT, 'demo-data');

const FAQS: { q: string; a: string }[] = [
  { q: 'What are your store hours?', a: 'Monday to Friday 10:00 am to 7:30 pm, Saturday 10:00 am to 6:00 pm. Sundays are closed except for booked production fittings. Public holidays: 11:00 am to 4:00 pm.' },
  { q: 'Do you deliver costumes to a film set?', a: 'Yes. Within Mumbai we deliver to sets and theatres the same day for orders confirmed before 1:00 pm. Delivery costs ₹750 per trip; a dresser can stay on set for ₹3,500 per day.' },
  { q: 'Can I return a rented costume washed?', a: 'Please return costumes unwashed. Our team cleans every piece by hand, because home washing ruins zari and silk linings.' },
  { q: 'Do you make costumes to order?', a: 'Yes. Made-to-order costumes start with a design consultation and a toile fitting. Allow three to six weeks depending on embroidery.' },
  { q: 'Is there a student discount?', a: 'Drama schools and student films get 20 percent off rentals with a letter from the institution.' },
  { q: 'Do you rent jewellery and accessories?', a: 'Yes: turbans, crowns, period jewellery, fans, gloves and shoes. Accessories are rented with a costume or on their own.' },
];

async function samplePdf(path: string): Promise<void> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 72, bottom: 72, left: 72, right: 72 }, info: { Title: 'Costume Care and Rental Handbook (sample)', Author: 'Costume Atelier (fictional)', CreationDate: new Date('2026-01-01T00:00:00Z') } });
  const out = createWriteStream(path);
  doc.pipe(out);
  const h1 = (t: string) => doc.font('Times-Bold').fontSize(24).fillColor('#1E1626').text(t).moveDown(0.6);
  const h2 = (t: string) => doc.moveDown(0.4).font('Times-Bold').fontSize(16).fillColor('#1E1626').text(t).moveDown(0.3);
  const p = (t: string) => doc.font('Helvetica').fontSize(11).fillColor('#2B2230').text(t, { lineGap: 3 }).moveDown(0.5);
  h1('Costume Care and Rental Handbook');
  p('Sample data. Costume Atelier is a fictional costume house created to demonstrate Sutra. Names, prices and policies in this handbook are invented.');
  h2('Caring for silk costumes');
  p('Hang silk costumes on padded hangers away from direct sunlight, which fades and weakens silk within weeks. Never spray perfume or deodorant directly onto silk; the alcohol leaves rings that cannot be removed. If a silk costume gets wet on stage, roll it in a clean white towel to lift the water and let it dry flat in the shade.');
  p('Steam silk from the inside with the steamer held a hand-width away. Ironing silk directly leaves a shine; if you must iron, use the lowest setting and a pressing cloth.');
  h2('Caring for velvet');
  p('Velvet should never be pressed flat. To revive crushed pile, steam the back of the fabric while brushing the pile gently with a soft brush in one direction. Store velvet costumes hanging, never folded, and give them space so the pile is not crushed by neighbouring garments.');
  doc.addPage();
  h2('Zari and embroidered pieces');
  p('Real zari tarnishes when it touches moisture and skin oils. Wrap zari borders in acid-free tissue or soft muslin before storing, and keep them away from rubber bands and plastic bags, which trap moisture. Do not dry-clean zari with harsh solvents; send heavily embroidered pieces back to the atelier for hand cleaning.');
  h2('Quick fixes during a show');
  p('Keep a backstage kit with safety pins in three sizes, a needle threaded in black and in white, fabric tape, a lint roller, chalk for covering marks on light fabrics, and a stain pen that is safe for silk. For a lost hook, a small safety pin on the inside holds until the interval.');
  h2('Rental terms in brief');
  p('Rentals are charged per day, from pick-up to return. A refundable security deposit equal to five days of rent is taken at pick-up. Late returns are charged at the daily rate plus ₹500 per day. Small repairs are included; tears, stains needing professional cleaning, or missing accessories are charged at cost after we show you the damage report.');
  doc.addPage();
  h2('Taking measurements');
  p('1. Measure over the undergarments that will be worn with the costume.');
  p('2. Chest: measure around the fullest part, keeping the tape level under the arms.');
  p('3. Waist: measure around the natural waistline, the narrowest part of the torso.');
  p('4. Hips: measure around the fullest part of the hips, about 20 cm below the waist.');
  p('5. Height and inside leg: stand straight against a wall without shoes.');
  p('Send measurements in centimetres along with a full-length photograph so our cutters can check proportions.');
  doc.end();
  await new Promise<void>((r) => out.on('finish', () => r()));
}

const ctx = await createContext({ role: 'cli', models: ['embed'], threads: 2, poolSize: 4 });
const { sql, store } = ctx;
const boss = await startBoss('cli', ctx.log);
const queued: string[] = [];

const lib = await ensureLibraryFiles(sql, store);
queued.push(...lib.toRead);

let [user] = await sql<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${DEMO_EMAIL}`;
if (!user) {
  [user] = await sql<{ id: string }[]>`INSERT INTO users (email, password_hash, name) VALUES (${DEMO_EMAIL}, ${await hash(DEMO_PASSWORD, { memoryCost: 19456, timeCost: 2, parallelism: 1 })}, 'Meera (sample)') RETURNING id`;
}
let [ws] = await sql<{ id: string }[]>`SELECT w.id FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ${user!.id} AND w.is_sample LIMIT 1`;
if (!ws) {
  [ws] = await sql<{ id: string }[]>`INSERT INTO workspaces (name, is_sample, storage_quota_bytes) VALUES ('Costume Atelier (sample)', true, ${config.storageQuotaBytes}) RETURNING id`;
  await sql`INSERT INTO memberships (user_id, workspace_id) VALUES (${user!.id}, ${ws!.id}) ON CONFLICT DO NOTHING`;
}
const workspaceId = ws!.id;

let [bot] = await sql<{ id: string }[]>`SELECT id FROM bots WHERE publishable_key = ${DEMO_PUBLISHABLE_KEY}`;
if (!bot) {
  const s: BotSettings = defaultSettings('Costume Atelier');
  const p = THEME_PRESETS['atelier-noir'];
  s.appearance = { ...s.appearance, preset: p.id, accent: p.accent, mode: p.mode, botName: 'Atelier Assistant', welcome: 'Namaste! Ask me about costumes, fabrics, fittings or rentals.' };
  s.contact = { enabled: true, prompt: 'Leave your details and a costume consultant will get back to you within a working day.', notifyEmail: 'studio@costume-atelier.example' };
  s.quickButtons = [
    { id: 'fitting', label: 'Book a fitting', action: 'answer', value: 'How do I book a fitting?' },
    { id: 'hours', label: 'Store hours', action: 'answer', value: 'What are your store hours?' },
    { id: 'person', label: 'Talk to a person', action: 'handoff', value: '' },
  ];
  s.suggestions = ['How do I get candle wax out of a costume?', 'Price of a silk dupatta', 'What is zari?', 'How should I store a velvet costume?'];
  [bot] = await sql<{ id: string }[]>`
    INSERT INTO bots (workspace_id, name, slug, publishable_key, allowed_domains, settings)
    VALUES (${workspaceId}, 'Costume Atelier', 'costume-atelier', ${DEMO_PUBLISHABLE_KEY}, ${['localhost:4802', '127.0.0.1:4802']}, ${sql.json(s as never)})
    RETURNING id`;
}
const botId = bot!.id;

const libAdded = await addLibraryToBot(sql, store, botId);
queued.push(...libAdded.toRead);

let [shop] = await sql<{ id: string }[]>`SELECT id FROM categories WHERE bot_id = ${botId} AND name = 'Our Shop' AND deleted_at IS NULL`;
if (!shop) {
  [shop] = await sql<{ id: string }[]>`
    INSERT INTO categories (workspace_id, bot_id, name, description, swatch, position)
    VALUES (${workspaceId}, ${botId}, 'Our Shop', 'Hours, fittings, rentals and prices.', 'madras', -1) RETURNING id`;
}

const tmp = join(config.tmpDir, 'demo');
await mkdir(tmp, { recursive: true });
const pdfPath = join(tmp, 'costume-care-and-rental-handbook.pdf');
await samplePdf(pdfPath);
const docs = [
  { path: join(DEMO_DIR, 'atelier-shop-guide.md'), filename: 'atelier-shop-guide.md', title: 'Shop Guide' },
  { path: join(DEMO_DIR, 'price-list.csv'), filename: 'price-list.csv', title: 'Price List' },
  { path: pdfPath, filename: 'costume-care-and-rental-handbook.pdf', title: 'Costume Care and Rental Handbook' },
];
for (const d of docs) {
  const [exists] = await sql`SELECT 1 FROM documents WHERE bot_id = ${botId} AND title = ${d.title} AND deleted_at IS NULL`;
  if (exists) continue;
  const res = await addDocumentFromPath(sql, store, { workspaceId, botId, categoryId: shop!.id, localPath: d.path, filename: d.filename, title: d.title });
  if (res.status !== 'ready' && !res.duplicate) queued.push(res.fileId);
}

for (const f of FAQS) {
  const norm = normalizeQuestion(f.q);
  const [exists] = await sql`SELECT 1 FROM faqs WHERE bot_id = ${botId} AND question_norm = ${norm} AND deleted_at IS NULL`;
  if (exists) continue;
  const [vec] = await ctx.models.embed([f.q], 'query');
  await sql`
    INSERT INTO faqs (workspace_id, bot_id, category_id, question, answer, origin, question_norm, embedding)
    VALUES (${workspaceId}, ${botId}, ${shop!.id}, ${f.q}, ${f.a}, 'manual', ${norm}, ${vec ? toVector(vec) : null})`;
}
await sql`UPDATE bots SET cache_generation = cache_generation + 1 WHERE id = ${botId}`;

for (const id of new Set(queued)) await enqueueIngest(boss, id);
console.log(`Seeded. Sample workspace: "Costume Atelier (sample)", sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD} or use "Try the demo". Files queued for reading: ${new Set(queued).size}.`);
await boss.stop({ graceful: false });
await sql.end();
await ctx.models.dispose();
// Exit by letting the event loop drain: process.exit() makes onnxruntime abort on macOS.
setTimeout(() => process.exit(0), 5000).unref();
