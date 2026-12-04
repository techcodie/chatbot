// Walks DEMO.md's steps against a running Sutra (fresh start check): pages, the visitor questions, the owner's views.
const WEB = 'http://localhost:4800';
const API = 'http://localhost:4801';
const SHOP = 'http://localhost:4802';
const KEY = 'pk_live_costumeatelier0demo';

const out = [];
const line = (s) => {
  out.push(s);
  console.log(s);
};

async function status(url) {
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    return r.status;
  } catch (e) {
    return `error ${e.message}`;
  }
}

line('# Pages');
for (const u of [`${SHOP}/`, `${WEB}/`, `${WEB}/login?demo=1`, `${WEB}/signup`, `${WEB}/b/costume-atelier`, `${WEB}/docs/`, `${API}/widget.js`, 'http://localhost:4814/']) {
  line(`${await status(u)}  ${u}`);
}

async function ask(question, previous) {
  const r = await fetch(`${API}/v1/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sutra-key': KEY, origin: SHOP },
    body: JSON.stringify({ question, ...(previous ? { previous } : {}) }),
  });
  const j = await r.json();
  const c = j.cards?.[0];
  const shape = c ? (c.steps ? 'steps' : c.table ? 'table' : c.definition ? 'definition' : c.contact ? 'contact' : c.kind) : '-';
  line(`${r.status}  "${question}" -> ${j.confidence}, first card: ${shape}${c?.source ? `, source: ${c.source.title}${c.source.page ? ` p.${c.source.page}` : ''}` : ''}${j.followUpOf ? `, following up on "${j.followUpOf}"` : ''}${j.handoff ? ', offers a person' : ''}${j.didYouMean ? `, did you mean "${j.didYouMean}"` : ''}`);
  return j;
}

line('');
line('# 1. Ask as a visitor');
await ask('How do I book a fitting?');
await ask('Price of a silk dupatta');
await ask('What is zari?');
await ask('What is your phone number?');
await ask('How much is the bridal lehenga rent?');
await ask('and the sherwani?', { question: 'How much is the bridal lehenga rent?' });
await ask('Who won the cricket world cup in 2011?');
const sug = await fetch(`${API}/v1/suggest?q=velv`, { headers: { 'x-sutra-key': KEY, origin: SHOP } });
const sj = await sug.json();
line(`${sug.status}  type-ahead "velv" -> ${Array.isArray(sj.suggestions) ? sj.suggestions.length : JSON.stringify(sj).slice(0, 80)} suggestions`);

line('');
line('# 2. The owner (one-click demo sign-in)');
const login = await fetch(`${API}/api/auth/demo`, { method: 'POST', headers: { 'x-sutra-csrf': '1' } });
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
line(`${login.status}  demo sign-in`);
const bots = await (await fetch(`${API}/api/bots`, { headers: { cookie } })).json();
const bot = bots[0];
line(`assistant: ${bot?.name}`);
const get = async (label, path) => {
  const r = await fetch(`${API}${path}`, { headers: { cookie } });
  const j = await r.json().catch(() => null);
  line(`${r.status}  ${label}${j && Array.isArray(j) ? `: ${j.length}` : ''}`);
  return j;
};
const docs = await get('documents', `/api/bots/${bot.id}/documents`);
line(`  documents ready: ${docs.filter((d) => d.status === 'ready').length} of ${docs.length}`);
await get('categories', `/api/bots/${bot.id}/categories`);
await get('FAQs', `/api/bots/${bot.id}/faqs`);
const ov = await get('overview', `/api/bots/${bot.id}/overview?days=30`);
if (ov) line(`  overview keys: ${Object.keys(ov).slice(0, 8).join(', ')}`);
await get('top gaps', `/api/bots/${bot.id}/gaps?days=7`);
const play = await fetch(`${API}/api/bots/${bot.id}/ask`, {
  method: 'POST',
  headers: { cookie, 'x-sutra-csrf': '1', 'content-type': 'application/json' },
  body: JSON.stringify({ question: 'What is zari?' }),
});
const pj = await play.json().catch(() => null);
line(`${play.status}  "Why this answer?" trace steps: ${pj?.trace?.steps?.map((s) => s.name).join(', ') ?? JSON.stringify(pj).slice(0, 120)}`);
