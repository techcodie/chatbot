import type { AnswerCard, Appearance, AskResponse, CategoryRef, QuickButton, WidgetConfig } from '@sutra/shared';

/**
 * The Appearance preview runs the real widget (the same /widget.js visitors load) in a frame of its own, drawn
 * from the owner's unsaved settings. The frame answers every call the widget makes itself, from a fixed
 * example conversation, keeps the widget's storage in memory and gives it no speech recognition or microphone:
 * the preview sends nothing anywhere, writes nothing to the browser, and can never drift from what visitors see.
 * The widget is loaded only once all of that is in place; if the browser refuses any of it, the frame says so.
 */

/** What the preview shows: the chat as it opens, the chat after a question and a follow-up, or the page with the chat closed. */
export type PreviewView = 'welcome' | 'answer' | 'closed';

/** The key the preview's widget runs under; its stored conversation is seeded under it. */
export const PREVIEW_KEY = 'pk_preview';

export interface PreviewInput {
  appearance: Appearance;
  quickButtons: QuickButton[];
  suggestions: string[];
  categories: CategoryRef[];
  contact: boolean;
  voice: boolean;
}

/** The widget's config, as /v1/widget/config would serve it once these settings are saved. */
export function previewConfig(p: PreviewInput): WidgetConfig {
  return {
    botId: 'preview',
    name: p.appearance.botName.trim() || 'Your assistant',
    // The preview has no other page to take colours from: it shows the saved look, which following falls back to.
    appearance: { ...p.appearance, follow: false },
    voice: { lang: 'en-IN', handsFree: false, enabled: p.voice },
    categories: p.categories,
    suggestions: p.suggestions.map((s) => s.trim()).filter(Boolean).slice(0, 8),
    quickButtons: p.quickButtons.filter((b) => b.label.trim()).slice(0, 6),
    contact: { enabled: p.contact, prompt: '' },
    faqHints: [],
    sttFallback: false,
  };
}

// ------------------------------------------------------------------ the example conversation

const CARE: CategoryRef = { id: 'preview-care', name: 'Fabric care', swatch: 'silk' };
const Q1 = 'How do I care for a silk saree?';
const Q2 = 'Can I iron it?';
const T1 = 'Dry-clean silk for its first wash. After that, hand-wash it in cold water with a mild soap, and dry it flat in the shade.';
const H1 = 'hand-wash it in cold water with a mild soap';
const T2 = 'Yes, on a low setting, with a cotton cloth between the iron and the silk. Steam can leave water marks, so keep the iron dry.';
const H2 = 'on a low setting, with a cotton cloth between the iron and the silk';

/** [start, end) of `part` in `text`, as the API marks the pinpointed answer. */
function span(text: string, part: string): [number, number] | null {
  const i = text.indexOf(part);
  return i < 0 ? null : [i, i + part.length];
}

function source(page: number, heading: string, token: string | null): AnswerCard['source'] {
  return { documentId: 'preview-doc', title: 'Care Guide', heading, page, kind: 'pdf', url: null, viewerToken: token, category: CARE };
}

function response(id: string, cards: AnswerCard[], extra: Partial<AskResponse> = {}): AskResponse {
  return { id, confidence: 'sure', message: '', cards, suggestions: [], followUpOf: null, didYouMean: null, handoff: false, cached: false, ms: 140, ...extra };
}

const ANSWER_1 = response(
  'preview-q1',
  [
    {
      id: 'preview-c1',
      kind: 'steps',
      text: T1,
      highlight: span(T1, H1),
      score: 0.86,
      source: source(2, 'Silk sarees', 'preview-source'),
      steps: ['Dry-clean it for the first wash.', 'After that, hand-wash it in cold water with a mild soap.', 'Roll it in a towel to take the water out; never wring it.', 'Dry it flat in the shade.'],
    },
  ],
  { suggestions: ['How should I store a saree?', 'Can you remove a stain from silk?'] },
);

const ANSWER_2 = response('preview-q2', [{ id: 'preview-c2', kind: 'answer', text: T2, highlight: span(T2, H2), score: 0.8, source: source(3, 'Ironing', 'preview-source') }], { followUpOf: Q1 });

/** Any other question asked in the preview: an honest example in the same card. */
function exampleAnswer(n: number): AskResponse {
  const text = 'This is the preview, so this answer is only an example. On your website, every answer comes from your own documents, with the page it came from.';
  return response(`preview-x${n}`, [{ id: `preview-x${n}`, kind: 'answer', text, highlight: span(text, 'every answer comes from your own documents'), score: 0.8, source: source(1, 'About this preview', 'preview-source') }]);
}

/** The conversation in the "An answer" view: a question, its answer card with the source chip, and a follow-up. */
export function sampleTurns(now: number): unknown[] {
  const turn = (id: string, q: string, res: AskResponse, ago: number) => ({ id, q, via: 'text', category: null, status: 'done', res, error: null, at: now - ago, fb: 0 });
  return [turn('preview-t1', Q1, ANSWER_1, 90_000), turn('preview-t2', Q2, ANSWER_2, 30_000)];
}

/** The document behind the example answers, for the source view a tap on the chip opens. */
const SOURCE = {
  document: { id: 'preview-doc', title: 'Care Guide', kind: 'pdf', pageCount: 12, hasOriginal: false, url: null },
  target: { chunkId: 'preview-c1', page: 2, pageEnd: 2, heading: 'Silk sarees', excerpt: T1, highlight: H1 },
  sections: [
    { chunkId: 'preview-s0', heading: 'Silk sarees', page: 2, text: 'Silk is a natural protein fibre. It is strong, but water, heat and sunlight weaken it, so it needs a gentle hand.', target: false },
    { chunkId: 'preview-c1', heading: 'Silk sarees', page: 2, text: T1, target: true },
    { chunkId: 'preview-s2', heading: 'Ironing', page: 3, text: T2, target: false },
  ],
};

// ------------------------------------------------------------------ the frame's document

export interface FrameOptions {
  config: WidgetConfig;
  view: PreviewView;
  /** 'page': the full-page chat of the hosted chat page (/b/<slug>), which is always open; else the bubble on a website. */
  mode?: 'bubble' | 'page';
  /** The page behind the chat: the website's own colours when known, else a neutral page. */
  site: { bg: string; ink: string; accent: string; logo?: string | null } | null;
  now: number;
}

/** JSON that can sit inside a <script> element: no "</script>" or "<!--" can end or bend it. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** A CSS colour from the settings, or the fallback: only #rgb and #rrggbb reach the page's stylesheet. */
function hex(v: string | undefined, fallback: string): string {
  return v && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? v : fallback;
}

/**
 * Runs in the frame before the widget: memory storage seeded with the example conversation, no speech recognition
 * or microphone (the browser's own recognition would send the owner's voice to its maker), every widget call
 * answered in the frame, and focus taken only once the owner has clicked into the preview (so typing in the form is
 * never pulled into it). Only when every swap held does it offer window.__sutraLoad, which adds the widget. In the
 * closed view the greeting bubble's few seconds' wait is shortened: the first 4 s timer, set as the widget starts,
 * runs at 0.5 s, and the browser's own timer is back at once (or after 3 s), so no later timer is touched.
 */
const BOOT = `(function(){
var D=JSON.parse(document.getElementById('sutra-preview-data').textContent);
function memory(seed){var m=new Map(Object.entries(seed||{}));return{get length(){return m.size},key:function(i){return Array.from(m.keys())[i]||null},getItem:function(k){return m.has(String(k))?m.get(String(k)):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()}}}
function swap(o,k,v){try{Object.defineProperty(o,k,{configurable:true,writable:true,value:v})}catch(e){}}
var L=memory(),S=memory(D.session),md=navigator.mediaDevices;
function deny(){return Promise.reject(new DOMException('Not in the preview.','NotAllowedError'))}
swap(window,'localStorage',L);swap(window,'sessionStorage',S);swap(window,'indexedDB',undefined);
swap(window,'SpeechRecognition',undefined);swap(window,'webkitSpeechRecognition',undefined);
if(md)swap(md,'getUserMedia',deny);
var ok=false;try{ok=window.localStorage===L&&window.sessionStorage===S&&!window.indexedDB&&!window.SpeechRecognition&&!window.webkitSpeechRecognition&&(!md||md.getUserMedia===deny)}catch(e){}
if(!ok)return;
function reply(body,status){return new Promise(function(r){setTimeout(function(){r(new Response(JSON.stringify(body),{status:status||200,headers:{'content-type':'application/json'}}))},status?0:D.delay)})}
var asked=0;
window.fetch=function(input,init){var u;try{u=new URL(typeof input==='string'?input:input.url)}catch(e){return reply({error:{code:'preview',message:'Not in the preview.'}},400)}
var p=u.pathname;
if(p==='/v1/widget/config')return reply(D.config,200);
if(p==='/v1/ask'){var q='';try{q=String(JSON.parse(init&&init.body||'{}').question||'').trim().toLowerCase()}catch(e){}var hit=D.answers[q];asked+=1;if(!hit){hit=JSON.parse(JSON.stringify(D.example));hit.id+='-'+asked;hit.cards[0].id+='-'+asked}return reply(hit)}
if(p==='/v1/suggest'){var t=(u.searchParams.get('q')||'').trim().toLowerCase();return reply({items:t?D.config.suggestions.filter(function(s){return s.toLowerCase().indexOf(t)>=0}).slice(0,5):[],didYouMean:null},200)}
if(p.indexOf('/v1/source/')===0)return reply(D.source,200);
if(p==='/v1/feedback')return reply({ok:true},200);
return reply({error:{code:'preview',message:'This is the preview. On your website this works for real.'}},400)};
window.EventSource=function(){throw new Error('preview')};
var focus=HTMLElement.prototype.focus;HTMLElement.prototype.focus=function(o){if(document.hasFocus())focus.call(this,o)};
if(D.quickNudge){var later=window.setTimeout;window.setTimeout=function(fn,ms){var rest=Array.prototype.slice.call(arguments,2);if(ms===4000){window.setTimeout=later;ms=500}return later.apply(window,[fn,ms].concat(rest))};later(function(){window.setTimeout=later},3000)}
window.__sutraLoad=function(){var s=document.createElement('script');s.src='/widget.js';Object.keys(D.widget).forEach(function(k){s.setAttribute(k,D.widget[k])});document.body.appendChild(s)};
})();`;

/** At the end of the page: the widget, when the frame is safe for it, else a plain line saying why there is none. */
const LOAD = `if(window.__sutraLoad)window.__sutraLoad();else{var n=document.createElement('p');n.className='nope';n.textContent='The live preview cannot run safely in this browser. Your chat itself is not affected.';document.body.appendChild(n)}`;

/**
 * The widget's script attributes. The chat page draws the whole page itself, with the Made with Sutra credit, as
 * /b/<slug> does. data-preview turns on the widget's own preview guards (no feedback calls, calls marked as the
 * preview) on top of the frame's; the closed view goes without it, because the widget keeps the greeting bubble
 * off in preview mode and the closed view is where the owner sees that bubble.
 */
export function widgetAttributes(o: Pick<FrameOptions, 'mode' | 'view'>): Record<string, string> {
  const a: Record<string, string> = { 'data-bot': PREVIEW_KEY };
  if (o.mode === 'page') Object.assign(a, { 'data-mode': 'page', 'data-credit': '1', 'data-preview': '1' });
  else if (o.view !== 'closed') Object.assign(a, { 'data-open': '1', 'data-preview': '1' });
  return a;
}

/** The whole document of the preview frame: a stand-in page, the example data, the frame's own answers, and the widget. */
export function frameDocument(o: FrameOptions): string {
  const session: Record<string, string> = {};
  if (o.view === 'answer') session[`sutra:turns:${PREVIEW_KEY}`] = JSON.stringify(sampleTurns(o.now));
  const data = {
    config: o.config,
    session,
    answers: { [Q1.toLowerCase()]: ANSWER_1, [Q2.toLowerCase()]: ANSWER_2 },
    example: exampleAnswer(0),
    source: SOURCE,
    delay: 450,
    widget: widgetAttributes(o),
    quickNudge: o.mode !== 'page' && o.view === 'closed',
  };
  const bg = hex(o.site?.bg, '#f7f2e9');
  const ink = hex(o.site?.ink, '#1e1626');
  const accent = hex(o.site?.accent, ink);
  // The website's logo where its own would sit, so the page behind the chat looks like the owner's.
  const logo = o.site?.logo && /^https:\/\/[^\s"'<>]+$/.test(o.site.logo) ? o.site.logo.replace(/&/g, '&amp;') : null;
  const brand = logo ? `<img class="logo" src="${logo}" alt=""><span class="b" style="width:120px;height:16px"></span>` : '<span class="b" style="width:96px;height:20px"></span>';
  const page = o.mode === 'page';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;height:100%}
body{background:${bg};font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:${ink};overflow:hidden}
.site{position:absolute;inset:0;padding:22px;pointer-events:none}
.b{display:block;border-radius:6px;background:${ink};opacity:.1}
.row{display:flex;align-items:center;justify-content:space-between}
.nav{display:flex;gap:12px}
.hero{display:grid;grid-template-columns:1.1fr 1fr;gap:18px;margin-top:26px}
.col{display:flex;flex-direction:column;gap:10px}
.brand{display:flex;align-items:center;gap:10px}.logo{width:34px;height:34px;border-radius:8px;object-fit:cover}
.btn{width:120px;height:34px;margin-top:10px;border-radius:7px;background:${accent};opacity:.85}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:26px}
.tile{display:flex;flex-direction:column;gap:8px}
.nope{position:absolute;left:16px;right:16px;bottom:16px;margin:0;padding:12px 14px;border-radius:10px;background:#fff;color:#1e1626;font-size:14px}
@media (max-width:600px){.nav{display:none}.hero{grid-template-columns:1fr}.tiles{grid-template-columns:1fr 1fr}.tile:nth-child(n+3){display:none}}
</style>
<script id="sutra-preview-data" type="application/json">${scriptJson(data)}</script>
<script>${BOOT}</script>
</head><body>
<div class="site" aria-hidden="true"${page ? ' hidden' : ''}>
<div class="row"><span class="brand">${brand}</span><span class="nav"><span class="b" style="width:48px;height:12px"></span><span class="b" style="width:48px;height:12px"></span><span class="b" style="width:48px;height:12px"></span></span></div>
<div class="hero"><div class="col"><span class="b" style="width:80%;height:24px"></span><span class="b" style="width:60%;height:24px"></span><span class="b" style="width:100%;height:12px;margin-top:8px"></span><span class="b" style="width:92%;height:12px"></span><span class="b" style="width:66%;height:12px"></span><span class="btn"></span></div><span class="b" style="height:160px"></span></div>
<div class="tiles">${'<div class="tile"><span class="b" style="height:80px"></span><span class="b" style="width:75%;height:10px"></span><span class="b" style="width:50%;height:10px"></span></div>'.repeat(4)}</div>
</div>
<script>${LOAD}</script>
</body></html>`;
}
