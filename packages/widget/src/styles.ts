import { patternLayers, PATTERNS, type Pattern } from '@sutra/shared';

/** A pattern as background declarations in var(--ink): the panel's faint --weave, or the header band's stronger ink. */
function ground(p: Pattern): string {
  const l = patternLayers(p, 'var(--ink)');
  return `background-image:${l.image};background-size:${l.size};background-position:${l.position}`;
}

/**
 * The widget's whole stylesheet, injected into its shadow root. Motion uses transform and opacity
 * only, and all of it stops under prefers-reduced-motion. Radii come from --r-panel, --r-card,
 * --r-btn, --r-pill and --r-launch (set from the corners option; the defaults here are 'soft', the
 * original look), so one option reshapes the panel, bubbles, cards, chips and buttons together.
 *
 * `.root button` resets every button's colour and font, and it outranks a rule of one class. A button
 * that must keep its own colour or font needs a second class in front: the launcher and the send
 * button draw their icons in accent-text, the only colour that reads on every accent.
 */
export const CSS = `
:host{all:initial}
.root{--serif:"Fraunces","Cormorant Garamond","Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;--sans:"Manrope","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--r-panel:22px;--r-card:15px;--r-btn:12px;--r-pill:999px;--r-launch:999px;--r-bub:calc(var(--r-card) + 2px);--r-sm:max(4px,calc(var(--r-btn) - 4px));--fs-cap:calc(11.5px*var(--s,1));--fs-sm:calc(12.5px*var(--s,1));--fs-ui:calc(13.5px*var(--s,1));--fs-body:calc(14.5px*var(--s,1));--e1:0 1px 1px rgba(0,0,0,.06),0 8px 22px -16px var(--shadow);--e2:0 18px 44px -18px var(--shadow),0 4px 14px -8px var(--shadow);--e3:0 36px 90px -24px var(--shadow),0 12px 30px -14px var(--shadow);--t1:.12s;--t2:.18s;--t3:.26s;--t4:.42s;--out:cubic-bezier(.2,.8,.2,1);--in:cubic-bezier(.4,0,1,1);--spring:cubic-bezier(.3,1.4,.5,1);font:400 calc(14.5px*var(--s,1))/1.5 var(--sans);color:var(--text);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-align:left}
.root *,.root *::before,.root *::after{box-sizing:border-box}
.root button{font:inherit;color:inherit;cursor:pointer}
.root a{color:var(--accent-strong)}
.root :focus-visible{outline:2px solid var(--accent-strong);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ic{display:block;flex:none}

/* launcher and greeting bubble, docked together so the bubble sits beside the launcher whatever its width */
.dock{position:fixed;z-index:2147483000;bottom:20px;right:20px;display:flex;flex-direction:row-reverse;align-items:flex-end;gap:12px;pointer-events:none}
.dock.left{right:auto;left:20px;flex-direction:row}
.dock>*{pointer-events:auto}
.launcher{position:relative;flex:none;width:60px;height:60px;border-radius:var(--r-launch);border:0;padding:0;background:var(--accent);color:var(--accent-text);box-shadow:0 14px 34px -10px var(--shadow),0 2px 6px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.25);display:grid;place-items:center;transition:transform var(--t2) var(--spring)}
.launcher::after{content:"";position:absolute;inset:5px;border-radius:calc(var(--r-launch) - 5px);border:1.5px dashed currentColor;opacity:.35;pointer-events:none}
.launcher{animation:lpop .7s .25s var(--spring) backwards}
.launcher:hover{transform:scale(1.06)}
.launcher:active{transform:scale(.95)}
.launcher .glyph{grid-area:1/1;transition:transform var(--t3) var(--spring),opacity var(--t2)}
.launcher .glyph.x{opacity:0;transform:rotate(-90deg) scale(.5)}
.launcher[aria-expanded="true"] .glyph.chat{opacity:0;transform:rotate(90deg) scale(.5)}
.launcher[aria-expanded="true"] .glyph.x{opacity:1;transform:none}
.badge{position:absolute;top:3px;right:3px;width:14px;height:14px;border-radius:50%;background:#E5484D;box-shadow:0 0 0 2.5px var(--bg);animation:pop var(--t3) var(--spring) both}
.root .launcher,.root .send{color:var(--accent-text)}
.l-pill{width:auto;height:52px;padding:0 20px 0 16px;grid-template-columns:auto auto;column-gap:8px}
.l-pill .ll{grid-area:1/2;font:650 15px/1 var(--sans);white-space:nowrap}
.l-pill[aria-expanded="true"]{width:52px;padding:0;grid-template-columns:auto}
.l-pill[aria-expanded="true"] .ll{display:none}
.l-pill .badge{top:-3px;right:-3px}
.l-avatar .chat{width:100%;height:100%;border-radius:inherit;overflow:hidden;display:grid;place-items:center}
.l-avatar img{width:100%;height:100%;object-fit:cover}
.l-avatar .li{font:600 26px/1 var(--serif)}
.lb{position:absolute;right:-3px;bottom:-3px;width:22px;height:22px;border-radius:50%;background:var(--accent);color:var(--accent-text);display:grid;place-items:center;box-shadow:0 0 0 2px var(--surface);transition:transform .3s,opacity .2s}
.launcher[aria-expanded="true"] .lb{opacity:0;transform:scale(.5)}
.nudge{display:flex;align-items:flex-start;max-width:min(260px,calc(100vw - 112px));margin-bottom:4px;background:var(--surface);color:var(--text);border:1px solid var(--line);border-radius:var(--r-card) var(--r-card) 5px var(--r-card);box-shadow:var(--e2);animation:rise var(--t3) var(--out) both}
.dock.left .nudge{border-radius:var(--r-card) var(--r-card) var(--r-card) 5px}
.nudge .nudge-t{position:relative;flex:1;min-width:0;border:0;background:transparent;padding:11px 2px 12px 14px;text-align:left;font:500 calc(14px*var(--s,1))/1.45 var(--sans);overflow-wrap:anywhere}
.nudge .nudge-x{width:28px;height:28px;margin:6px 6px 0 0;border-radius:50%;color:var(--muted)}

/* panel */
.panel{position:fixed;z-index:2147483000;bottom:92px;right:20px;width:380px;height:600px;max-height:calc(100vh - 112px);display:flex;flex-direction:column;overflow:hidden;--ink:var(--weave);background-color:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:var(--r-panel);box-shadow:var(--e3);transform-origin:bottom right;animation:open var(--t4) var(--out) both}
${PATTERNS.map((p) => `.pat-${p},.pat-${p}.band .hd{${ground(p)}}`).join('\n')}
.panel.left{right:auto;left:20px;transform-origin:bottom left}
.panel.closing{animation:close .2s var(--in) both}
.page .panel{inset:0;width:auto;height:auto;max-height:none;border:0;border-radius:0;animation:fade .4s ease both}
.page .hd,.page .body,.page .composer{padding-left:max(18px,calc(50% - 380px));padding-right:max(18px,calc(50% - 380px))}
.page .hd::after{left:0;right:0}
.page .composer{padding-bottom:max(12px,env(safe-area-inset-bottom))}
.page .field{min-height:56px;border-radius:calc(var(--r-card) + 8px)}
.page .inp{font-size:calc(16px*var(--s,1))}
@media (min-width:860px){.page .by{margin-left:-32px}}
.page .ta,.page .sheet{left:max(12px,calc(50% - 386px));right:max(12px,calc(50% - 386px))}
.page .menu{right:max(12px,calc(50% - 386px))}
.inline .root,.inline{height:100%}
@media (min-width:720px){.page .swatches{grid-template-columns:repeat(4,minmax(0,1fr))}.page .greet{font-size:calc(30px*var(--s,1))}}
.inline .panel{position:relative;inset:auto;bottom:auto;right:auto;width:100%;height:100%;max-height:none;z-index:auto;animation:fade .5s ease both}
@media (max-width:480px){
.bubble .panel{inset:0;width:100%;height:100%;max-height:none;border-radius:0;border:0;animation-name:sheet;animation-duration:.42s}
.bubble.is-open .dock{display:none}
.bubble .composer{padding-bottom:max(12px,env(safe-area-inset-bottom))}
.dock{flex-direction:column-reverse;align-items:flex-end}
.dock.left{flex-direction:column-reverse;align-items:flex-start}
.nudge{max-width:min(260px,calc(100vw - 40px));margin:0}
}

/* header */
.hd{display:flex;align-items:center;gap:12px;padding:15px 12px 14px 18px;position:relative;flex:none}
.hd::after{content:"";position:absolute;left:18px;right:18px;bottom:0;border-bottom:1.5px dashed var(--accent-line);opacity:0;transition:opacity var(--t2)}
.scrolled .hd::after,.band .hd::after{opacity:1}
.avatar{width:40px;height:40px;border-radius:calc(var(--r-btn) + 1px);background:var(--accent);color:var(--accent-text);display:grid;place-items:center;font:600 19px/1 var(--serif);overflow:hidden;flex:none;box-shadow:inset 0 0 0 1px rgba(255,255,255,.18),0 6px 14px -8px var(--shadow);position:relative}
.avatar::after{content:"";position:absolute;inset:3px;border:1px dashed currentColor;border-radius:calc(var(--r-btn) - 2px);opacity:.35}
.avatar img{width:100%;height:100%;object-fit:cover}
.hd-text{flex:1;min-width:0}
.hd-title{font:600 calc(17.5px*var(--s,1))/1.2 var(--serif);letter-spacing:.005em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hd-sub{font-size:calc(12px*var(--s,1));color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ib{width:36px;height:36px;border-radius:calc(var(--r-btn) - 1px);border:0;background:transparent;color:var(--muted);display:grid;place-items:center;flex:none;padding:0;transition:background var(--t1),color var(--t1)}
.ib:hover{background:var(--hover);color:var(--text)}
.ib[aria-pressed="true"]{color:var(--accent-strong);background:var(--accent-soft)}
.ib:disabled{opacity:.4;cursor:default}

/* header band: the accent as a ground carrying the pattern, cut with a pinking-shears edge; --band-* keep its words at 4.5:1 */
.band .hd{--ink:var(--band-ink);background-color:var(--accent);color:var(--accent-text);z-index:2}
.band .hd::after{left:0;right:0;bottom:-7px;height:8px;border:0;background:var(--accent);-webkit-mask:conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/12px 100%;mask:conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/12px 100%}
.band .hd-sub{color:var(--band-sub)}
.band .hd .ib{color:inherit}
.band .hd .ib:hover{background:var(--band-hover);color:inherit}
.band .hd :focus-visible{outline-color:var(--accent-text)}
.band .avatar{background:var(--accent-text);color:var(--accent)}

/* body */
.body{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:18px 18px 10px;scroll-behavior:smooth;position:relative}
.body::-webkit-scrollbar{width:9px}
.body::-webkit-scrollbar-thumb{background:var(--line);border-radius:9px;border:3px solid transparent;background-clip:padding-box}
.view{animation:fade var(--t3) var(--out) both}

/* welcome */
.greet{font:500 calc(23px*var(--s,1))/1.22 var(--serif);letter-spacing:-.01em;margin:2px 0 6px}
.greet-sub{color:var(--muted);font-size:calc(13px*var(--s,1));margin:0 0 4px}
.lbl{display:flex;align-items:center;gap:10px;font:700 calc(10.5px*var(--s,1))/1 var(--sans);letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin:20px 0 12px}
.lbl::after{content:"";flex:1;border-top:1px dashed var(--line)}
.swatches{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.swatch{position:relative;display:block;width:100%;border:1px solid var(--line);border-radius:calc(var(--r-card) - 2px);overflow:hidden;background:var(--surface);padding:0;text-align:left}
.swatch .cloth{display:block;height:40px;position:relative;-webkit-mask:conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/10px 100%;mask:conic-gradient(from -45deg at bottom,#0000,#000 1deg 89deg,#0000 90deg) 50%/10px 100%;transition:transform var(--t3) var(--out);transform-origin:bottom}
.swatch .cloth::after{content:"";position:absolute;inset:6px 6px 9px;border:1px dashed rgba(255,255,255,.6);border-radius:6px;opacity:.75}
.swatch:hover .cloth{transform:scaleY(1.06)}
.swatch .nm{display:block;padding:7px 11px 9px;font-weight:650;font-size:calc(12.5px*var(--s,1));line-height:1.3}
.swatch[aria-pressed="true"]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.swatch .tick{position:absolute;top:6px;right:6px;width:22px;height:22px;border-radius:50%;background:var(--accent);color:var(--accent-text);display:grid;place-items:center;animation:pop var(--t2) var(--spring) both}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{border:1px solid var(--line);background:var(--surface);border-radius:var(--r-pill);padding:8px 14px;font:550 calc(13px*var(--s,1))/1.35 var(--sans);text-align:left;max-width:100%}
.chip{transition:border-color var(--t1)}
.chip:hover{border-color:var(--accent-line2)}
.qbs{display:flex;flex-wrap:wrap;gap:8px}
.qb{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--accent-line);background:var(--accent-soft);color:var(--accent-strong);border-radius:var(--r-btn);padding:8px 13px;font:650 calc(13px*var(--s,1))/1.2 var(--sans)}
.qb:hover{border-color:var(--accent-line2)}
.recent{list-style:none;margin:0;padding:0}
.recent button{display:flex;align-items:center;gap:10px;width:100%;border:0;background:transparent;padding:8px 6px;border-radius:var(--r-sm);text-align:left;color:var(--text);font-size:calc(13.5px*var(--s,1))}
.recent button:hover{background:var(--hover)}
.recent .ic{color:var(--muted)}
.resume{display:flex;align-items:center;gap:12px;width:100%;border:1px solid var(--accent-line);background:var(--surface);border-radius:calc(var(--r-card) - 1px);padding:12px 14px;text-align:left;margin-top:16px}
.resume{position:relative}
.resume .badge{top:10px;right:10px}
.resume b{display:block;font-size:var(--fs-ui)}
.resume span{color:var(--muted);font-size:var(--fs-sm)}

/* conversation */
.thread{margin-top:24px}
.turn{margin:0 0 24px}
.q{display:flex;flex-direction:column;align-items:flex-end;margin:0 0 8px}
/* the visitor's own words in the accent, entering from the composer */
.qb-b{max-width:82%;background:var(--accent);color:var(--accent-text);padding:10px 14px;border-radius:var(--r-bub) var(--r-bub) calc(var(--r-card) / 3) var(--r-bub);font-size:var(--fs-body);line-height:1.5;overflow-wrap:anywhere;box-shadow:0 1px 2px rgba(0,0,0,.08);transform-origin:bottom right}
.fresh .qb-b{animation:send var(--t3) var(--out) both}
.qmeta{display:flex;align-items:center;gap:5px;font-size:var(--fs-cap);color:var(--muted);margin-top:6px}
/* the assistant's byline: every reply has a speaker */
.by{display:flex;align-items:center;gap:8px;margin:0 0 8px;font:600 var(--fs-sm)/1.2 var(--sans);color:var(--text)}
.by .av{position:relative;width:24px;height:24px;border-radius:var(--r-sm);background:var(--accent);color:var(--accent-text);display:grid;place-items:center;font:600 12px/1 var(--serif);overflow:hidden;flex:none}
.by .av::after{content:"";position:absolute;inset:2px;border:1px dashed currentColor;border-radius:inherit;opacity:.35}
.by img{width:100%;height:100%;object-fit:cover}
.followed{display:flex;align-items:center;gap:6px;font-size:var(--fs-sm);color:var(--muted);margin:0 0 8px}
.msg{font-size:var(--fs-body);line-height:1.55;margin:0 0 10px}
.sum{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:12px 14px;margin:0 0 12px}
.fresh .sum,.fresh .card,.fresh .none{animation:rise var(--t3) var(--out) backwards;animation-delay:calc(var(--i,0)*70ms)}
.sum-l{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--muted);margin:0 0 6px}
.sum-t{font-size:calc(14px*var(--s,1));line-height:1.55;margin:0;overflow-wrap:anywhere}
.sum-s{font-size:calc(12px*var(--s,1));color:var(--muted);margin:7px 0 0}
.card{position:relative;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:14px 14px 8px;margin:0 0 8px;box-shadow:var(--e1)}
/* the answer that matters most wears the stitch ring of the launcher and avatar, inside its edge */
.card.active::before{content:"";position:absolute;inset:4px;border:1px dashed var(--accent-line);border-radius:max(2px,calc(var(--r-card) - 4px));pointer-events:none}
.card.alt{padding-top:12px;box-shadow:none}
.card.alt .kind{display:none}
/* a new answer inks in from top to bottom, like a streamed reply, then carries no mask at all */
.fresh .card.active .bd{animation:ink .52s var(--out) backwards}
.kind{display:flex;align-items:center;gap:7px;font:700 calc(10px*var(--s,1))/1 var(--sans);letter-spacing:.16em;text-transform:uppercase;color:var(--accent-strong);margin:0 0 9px}
.kind::before{content:"";width:16px;border-top:1.5px dashed currentColor}
.txt{font-size:calc(14.5px*var(--s,1));line-height:1.62;white-space:pre-line;overflow-wrap:anywhere;margin:0}
.hlw{position:relative;z-index:0}
.hlw::before{content:"";position:absolute;left:0;right:0;top:.14em;bottom:.04em;background:var(--marker);z-index:-1;transform-origin:left center;animation:sweep .34s var(--out) both;animation-delay:calc(var(--w,0)*42ms + 420ms)}
.h-start::before,.h-both::before{left:-2px;border-radius:3px 0 0 3px}
.h-end::before,.h-both::before{right:-2px;border-radius:0 3px 3px 0}
.h-both::before{border-radius:3px}
.spk{background:var(--spoken);border-radius:3px;box-shadow:0 0 0 2px var(--spoken)}
.steps{list-style:none;margin:2px 0 4px;padding:0;counter-reset:st}
.steps li{position:relative;padding:1px 0 13px 36px;counter-increment:st;font-size:calc(14px*var(--s,1));line-height:1.55}
.steps li::before{content:counter(st);position:absolute;left:0;top:0;width:24px;height:24px;border-radius:50%;border:1.5px solid var(--accent);color:var(--accent-strong);background:var(--surface);font:750 11.5px/21px var(--sans);text-align:center}
.steps li:not(:last-child)::after{content:"";position:absolute;left:11.25px;top:27px;bottom:3px;border-left:1.5px dashed var(--accent-line)}
.kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 16px;margin:2px 0 6px;font-size:calc(13.5px*var(--s,1))}
.kv dt{color:var(--muted)}
.kv dd{margin:0;font-weight:650;overflow-wrap:anywhere}
.kv dd.big{font:600 calc(19px*var(--s,1))/1.2 var(--serif);color:var(--accent-strong)}
.tbl{overflow-x:auto;margin:2px 0 6px}
.tbl table{border-collapse:collapse;font-size:var(--fs-sm);min-width:100%}
.tbl th,.tbl td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}
.tbl th{color:var(--muted);font-weight:650}
.row-t{font:600 calc(18px*var(--s,1))/1.25 var(--serif);margin:0 0 8px}
.steps li.on{color:var(--accent-strong)}
.thanks{display:inline-flex;align-items:center;gap:4px;font-weight:650;color:var(--accent-strong);margin-left:4px;animation:pop var(--t2) var(--spring) both}
.lnk{border:0;background:transparent;padding:4px 6px;color:var(--accent-strong);font:650 12.5px/1 var(--sans);text-decoration:underline;text-underline-offset:3px}
.turn .lnk{font:650 var(--fs-sm)/1.2 var(--sans)}
.turn .also{display:inline-flex;align-items:center;gap:2px;color:var(--muted);text-decoration:none;padding:4px 6px 4px 14px;margin:0 0 4px}
.turn .also:hover{color:var(--text)}
.sorry{display:flex;flex-wrap:wrap;align-items:center;gap:2px 4px;padding-left:14px;font-size:var(--fs-sm);color:var(--muted);animation:rise var(--t2) var(--out) both}
.psg{margin:10px 0 0;padding-top:8px;border-top:1px solid var(--line)}
.psg .txt{font-size:var(--fs-ui);color:var(--muted)}
.psg.fold .txt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.psg .lnk{padding:6px 0 2px}
.def-t{font:600 calc(21px*var(--s,1))/1.2 var(--serif);margin:0 0 5px}
.def-m{font-size:calc(14.5px*var(--s,1));line-height:1.6;margin:0}
.def-x{color:var(--muted);font-size:calc(13px*var(--s,1));margin:8px 0 0;line-height:1.55}
.contact{list-style:none;margin:2px 0 6px;padding:0;display:grid;gap:8px}
.contact a,.contact span{display:flex;align-items:center;gap:11px;text-decoration:none;color:var(--text);font-weight:600;font-size:calc(14px*var(--s,1));overflow-wrap:anywhere}
.ci{width:32px;height:32px;border-radius:calc(var(--r-btn) - 2px);display:grid;place-items:center;background:var(--accent-soft);color:var(--accent-strong);flex:none}
/* the card's foot: its source as a citation on the left, the quiet actions on the right */
.cf{display:flex;align-items:center;gap:6px;margin:12px -6px 0 0;min-width:0}
.cf .sc{display:inline-flex;align-items:center;gap:7px;min-width:0;border:1px solid var(--line);background:var(--bg);border-radius:var(--r-btn);padding:5px 9px 5px 7px;font:500 var(--fs-sm)/1.25 var(--sans);color:var(--muted);transition:border-color var(--t1),color var(--t1)}
.cf button.sc:hover{border-color:var(--accent-line2);color:var(--text)}
.dot{width:14px;height:14px;border-radius:4px;flex:none;box-shadow:inset 0 0 0 1px rgba(0,0,0,.18)}
.where{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.where b{color:var(--text);font-weight:650}
.acts{display:flex;margin-left:auto;flex:none}
.acts .ib{width:32px;height:32px}
.fb{display:flex;align-items:center;gap:2px;font-size:var(--fs-sm);color:var(--muted);padding-left:14px}
.fb>span:first-child{margin-right:4px}
.fb .ib{width:28px;height:28px}
.more{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}
.more .lbl{width:100%;margin:0 0 2px}
.more .chip{display:inline-flex;align-items:center;gap:6px;padding:7px 10px 7px 13px;font:550 var(--fs-ui)/1.35 var(--sans)}
.more .chip .ic{color:var(--muted)}
/* not found and failed: calm replies, with a next step */
.none{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:14px 16px 16px}
.none .nh{display:flex;align-items:flex-start;gap:8px;font:600 calc(16px*var(--s,1))/1.35 var(--serif);margin:0 0 6px;color:var(--text)}
.nh .ic{color:var(--accent-strong);margin-top:1px}
.none p{margin:0 0 12px;color:var(--muted);font-size:var(--fs-ui)}
.none .row{display:flex;flex-wrap:wrap;gap:8px}
.none[role=alert] .nh{font:500 var(--fs-body)/1.5 var(--sans);margin-bottom:12px}
.none[role=alert] .ic{color:var(--danger)}

/* searching: a needle stitches a line */
.stitching{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:var(--fs-ui);padding:2px;min-width:0;animation:fade var(--t3) var(--out) both}
.stitching span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.stitching svg{overflow:visible;flex:none}
.stitching .d{stroke:var(--accent);stroke-width:2;stroke-linecap:round;opacity:0;animation:stitch 2s linear infinite;animation-delay:calc(var(--i)*.25s)}
.stitching .thread{stroke:var(--accent-line);stroke-width:1;fill:none}
.stitching .nx{animation:needle 2s linear infinite}
.stitching .ny{animation:bob .25s ease-in-out infinite alternate}
.stitching .eye{fill:var(--bg)}
.stitching .needle{fill:var(--text)}

/* composer */
.composer{flex:none;padding:10px 12px 12px;position:relative;background:linear-gradient(to bottom,transparent,var(--bg) 14px)}
.ctx{display:flex;gap:6px;flex-wrap:wrap;margin:0 2px 8px}
.ctxc{display:inline-flex;align-items:center;gap:6px;max-width:100%;font-size:var(--fs-sm);color:var(--muted);background:var(--surface);border:1px solid var(--accent-line);border-radius:var(--r-pill);padding:3px 4px 3px 10px;animation:pop var(--t2) var(--spring) both}
.ctxc span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ctxc b{color:var(--text);font-weight:650}
.ctx .pick{padding:3px 8px 3px 9px;font:500 var(--fs-sm)/1.5 var(--sans);color:var(--muted)}
.pick .ic:last-child{transform:rotate(90deg);transition:transform var(--t2) var(--out)}
.pick[aria-expanded="true"] .ic:last-child{transform:rotate(-90deg)}
.pickw{position:relative}
.pop{position:absolute;left:0;bottom:calc(100% + 6px);min-width:220px;max-width:300px;max-height:240px;overflow-y:auto;margin:0;padding:6px;list-style:none;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-bub);box-shadow:var(--e2);z-index:6;animation:rise var(--t2) var(--out) both}
.pop:focus{outline:0}
.pop li{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:var(--r-sm);cursor:pointer;font-size:var(--fs-ui)}
.pop li[aria-selected="true"],.pop li:hover{background:var(--hover)}
.pop:focus-visible li[aria-selected="true"]{box-shadow:inset 0 0 0 2px var(--accent-strong)}
.ctxc button{width:22px;height:22px;border-radius:50%;border:0;background:transparent;color:var(--muted);display:grid;place-items:center;padding:0;flex:none}
.ctxc button:hover{background:var(--hover);color:var(--text)}
.field{display:flex;align-items:center;gap:4px;min-height:48px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-bub);padding:3px 4px 3px 16px;position:relative;box-shadow:var(--e1);transition:border-color var(--t1),box-shadow var(--t2)}
.field:focus-within{border-color:var(--accent-line2);box-shadow:0 0 0 3px var(--accent-soft),var(--e1)}
.inp{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--text);font:450 calc(14.5px*var(--s,1))/1.4 var(--sans);padding:9px 0}
.inp::placeholder{color:var(--muted);opacity:1}
.inp:focus-visible{outline:0}
.mic,.send{position:relative;width:40px;height:40px;border-radius:calc(var(--r-btn) + 1px);border:0;display:grid;place-items:center;flex:none;padding:0}
.mic{background:transparent;color:var(--muted)}
.mic:hover{background:var(--hover);color:var(--text)}
.mic.on{background:var(--accent);color:var(--accent-text)}
.mic .halo{position:absolute;inset:-3px;border-radius:calc(var(--r-btn) + 3px);border:2px solid var(--accent);animation:halo 1.5s ease-out infinite;pointer-events:none}
.ring{position:absolute;inset:0;pointer-events:none}
.ring i{position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px;border-radius:50%;background:var(--accent-strong);transform:rotate(calc(var(--k)*30deg)) translateY(-23px);animation:tick calc(var(--d,1.2s)/12) linear forwards;animation-delay:calc(var(--k)*var(--d,1.2s)/12)}
.send{background:var(--accent);color:var(--accent-text)}
/* empty: a quiet square; ready: the accent, popping in */
.root .send:disabled{background:var(--hover);color:var(--muted);cursor:default}
.send:not(:disabled){animation:pop var(--t2) var(--spring)}
.send:not(:disabled):hover{transform:translateY(-1px)}
.send{transition:transform var(--t1)}
.jump{position:absolute;left:50%;top:-46px;width:36px;height:36px;margin-left:-18px;border-radius:50%;border:1px solid var(--line);background:var(--surface);display:grid;place-items:center;padding:0;box-shadow:var(--e2);z-index:4;animation:pop var(--t2) var(--out) both}
/* 16px text in fields on touch screens: iOS Safari zooms the whole page into anything smaller */
@media (pointer:coarse){.inp,.form input[type],.form textarea{font-size:max(16px,calc(14.5px*var(--s,1)))}}
.vbar{display:flex;align-items:center;gap:12px;margin:0 4px 8px;font-size:var(--fs-sm);color:var(--muted);animation:fade var(--t2) var(--out) both}
.wave{width:110px;height:26px;overflow:hidden;flex:none;position:relative;-webkit-mask:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent);mask:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent)}
.wave .amp{position:absolute;inset:0;transform-origin:center;transition:transform .09s linear}
.wave svg{position:absolute;left:0;top:0;animation:flow 1.1s linear infinite}
.wave path{fill:none;stroke:var(--accent);stroke-width:2;stroke-linecap:round}
.wave path.b{stroke:var(--accent-line);stroke-width:1.2}
.foot{display:flex;justify-content:center;align-items:center;gap:6px;font-size:var(--fs-cap);color:var(--muted);margin:8px 0 0;letter-spacing:.02em}
.foot a{color:inherit;text-decoration:none;font-weight:650}

/* type-ahead */
.ta{position:absolute;left:12px;right:12px;bottom:calc(100% - 6px);background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);box-shadow:var(--e2);padding:6px;z-index:5;animation:rise var(--t2) var(--out) both;margin:0;list-style:none}
.ta b{font-weight:650}
.ta li{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:var(--r-sm);cursor:pointer;font-size:calc(13.5px*var(--s,1));line-height:1.35}
.ta li[aria-selected="true"],.ta li:hover{background:var(--hover)}
.ta li .ic{color:var(--muted)}
.ta .dym{color:var(--muted);font-size:var(--fs-sm)}
.ta .dym b{color:var(--accent-strong);font-weight:650}

/* sheets, menus, toasts */
.sheet{position:absolute;left:10px;right:10px;bottom:10px;background:var(--surface);border:1px solid var(--line);border-radius:calc(var(--r-card) + 3px);padding:18px;box-shadow:0 24px 60px -18px var(--shadow);z-index:8;animation:rise var(--t3) var(--out) both}
.sheet h3{font:600 calc(17px*var(--s,1))/1.25 var(--serif);margin:0 0 6px}
.sheet p{margin:0 0 10px;color:var(--muted);font-size:calc(13px*var(--s,1));line-height:1.55}
.sheet ol{margin:0 0 12px;padding-left:18px;color:var(--muted);font-size:calc(13px*var(--s,1));line-height:1.6}
.sheet .row{display:flex;gap:8px;justify-content:flex-end;margin-top:6px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:var(--r-btn);padding:10px 16px;font:650 13.5px/1 var(--sans);border:1px solid transparent}
.btn.pri{background:var(--accent);color:var(--accent-text)}
.btn.pri:hover{transform:translateY(-1px)}
.btn.pri{transition:transform var(--t1)}
.btn.gh{background:transparent;border-color:var(--line);color:var(--text)}
.btn.gh:hover{background:var(--hover)}
.btn:disabled{opacity:.5;cursor:default;transform:none}
.btn.wide{width:100%}
.menu{position:absolute;top:62px;right:12px;min-width:236px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:6px;box-shadow:var(--e2);z-index:9;transform-origin:top right;animation:pop var(--t2) var(--out) both}
.mi{display:flex;align-items:center;gap:12px;width:100%;padding:10px 12px;border:0;background:transparent;border-radius:var(--r-sm);text-align:left}
.mi:hover,.mi:focus-visible{background:var(--hover)}
.mi .ic{color:var(--muted)}
.mi:disabled{opacity:.45;cursor:default}
.sizes{display:flex;align-items:center;gap:8px;padding:6px 12px 8px;font-size:calc(12px*var(--s,1));color:var(--muted);border-bottom:1px dashed var(--line);margin-bottom:4px}
.sizes span{flex:1}
.sizes button{width:34px;height:30px;border-radius:calc(var(--r-btn) - 3px);border:1px solid var(--line);background:transparent;font:700 12px/1 var(--serif)}
.sizes button:hover{background:var(--hover)}
.sizes button:disabled{opacity:.4;cursor:default}
.toast{position:absolute;left:50%;bottom:96px;background:var(--text);color:var(--bg);padding:8px 14px;border-radius:var(--r-pill);font-size:var(--fs-sm);font-weight:600;white-space:nowrap;z-index:10;box-shadow:0 10px 30px -10px var(--shadow);animation:toast 2.4s ease both;pointer-events:none}

/* source view, forms, person chat */
.back{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--muted);font-size:12.5px;font-weight:650;padding:4px 6px 4px 0;margin:-4px 0 10px}
.back:hover{color:var(--text)}
.sv{display:flex;flex-direction:column;height:100%;min-height:0}
.sv-top{flex:none}
.sv-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;margin:0 -6px;padding:0 6px 6px;border-top:1px dashed var(--line);padding-top:12px}
.sv-t{font:600 calc(19px*var(--s,1))/1.25 var(--serif);margin:0 0 3px}
.sv-m{color:var(--muted);font-size:var(--fs-sm);margin:0 0 14px}
.sec{padding:12px 14px;border-radius:calc(var(--r-card) - 2px);margin:0 0 8px;color:var(--muted);font-size:calc(13.5px*var(--s,1));line-height:1.62;white-space:pre-line;overflow-wrap:anywhere}
.sec h4{margin:0 0 4px;font:650 var(--fs-sm)/1.3 var(--sans);color:var(--text)}
.sec.target{background:var(--surface);color:var(--text);border:1.5px dashed var(--accent-line2);animation:rise var(--t3) var(--out) both}
.sec mark{background:var(--marker);color:inherit;border-radius:3px;padding:0 1px}
.sv-acts{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 14px}
.sk{position:relative;overflow:hidden;background:var(--surface);border-radius:8px;height:12px;margin:10px 0}
.sk::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 15%,var(--hover) 35%,rgba(255,255,255,.16) 50%,var(--hover) 65%,transparent 85%);transform:translateX(-100%);animation:silk 1.5s ease-in-out infinite}
.form label{display:block;font-size:calc(12px*var(--s,1));font-weight:650;color:var(--muted);margin:12px 0 5px}
.form input[type=text],.form input[type=email],.form input[type=tel],.form textarea{width:100%;border:1px solid var(--line);background:var(--surface);color:var(--text);border-radius:min(var(--r-btn),14px);padding:10px 12px;font:450 calc(14px*var(--s,1))/1.4 var(--sans);outline:0}
.form textarea{min-height:76px;resize:vertical}
.form input:focus,.form textarea:focus{border-color:var(--accent-line2);box-shadow:0 0 0 3px var(--accent-soft)}
.form .two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.consent{display:flex;gap:10px;align-items:flex-start;font-size:var(--fs-sm);color:var(--muted);margin:14px 0 14px;line-height:1.5}
.consent input{width:18px;height:18px;accent-color:var(--accent);margin:1px 0 0;flex:none}
.ferr{color:var(--danger);font-size:var(--fs-sm);margin:0 0 10px}
.intro{font:500 calc(20px*var(--s,1))/1.25 var(--serif);margin:0 0 4px}
.intro:focus{outline:0}
.sv-t:focus{outline:0}
.hd-title:focus{outline:0}
.pm{display:flex;flex-direction:column;margin:0 0 10px}
.pm.v{align-items:flex-end}
.pm .b{max-width:85%;padding:9px 13px;border-radius:calc(var(--r-card) + 1px);font-size:calc(14px*var(--s,1));white-space:pre-line;overflow-wrap:anywhere}
.pm.v .b{background:var(--accent);color:var(--accent-text);border-bottom-right-radius:5px}
.pm.o .b{background:var(--surface);border:1px solid var(--line);border-bottom-left-radius:5px;animation:rise var(--t3) var(--out) both}
.pm .who{font-size:var(--fs-cap);color:var(--muted);margin:4px 4px 0}
.note{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:calc(var(--r-card) - 2px);background:var(--surface);border:1px solid var(--line);color:var(--muted);font-size:var(--fs-sm);line-height:1.5;margin:0 0 14px}
.saved{list-style:none;margin:0;padding:0}
.saved li{background:var(--surface);border:1px solid var(--line);border-radius:calc(var(--r-card) - 1px);padding:12px 14px;margin:0 0 10px}
.saved .sq{font-size:calc(12px*var(--s,1));color:var(--muted);margin:0 0 4px}
.saved .st{margin:0;font-size:calc(13.5px*var(--s,1));line-height:1.55;white-space:pre-line}
.saved .ss{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:var(--fs-cap);color:var(--muted);margin:8px 0 0}
.empty{text-align:center;color:var(--muted);font-size:calc(13px*var(--s,1));padding:26px 10px}
.empty svg{margin:0 auto 10px;color:var(--accent-strong)}

@keyframes open{from{opacity:0;transform:translateY(16px) scale(.94)}to{opacity:1;transform:none}}
@keyframes close{to{opacity:0;transform:translateY(12px) scale(.96)}}
@keyframes sheet{from{transform:translateY(100%)}to{transform:none}}
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes lpop{from{opacity:0;transform:scale(.4) translateY(20px)}to{opacity:1;transform:none}}
@keyframes pop{from{opacity:0;transform:scale(.85)}to{opacity:1;transform:none}}
@keyframes send{from{opacity:0;transform:translateY(10px) scale(.98)}}
@keyframes ink{from{-webkit-mask:linear-gradient(#000 40%,transparent 60%) 0 100%/100% 250%;mask:linear-gradient(#000 40%,transparent 60%) 0 100%/100% 250%}to{-webkit-mask:linear-gradient(#000 40%,transparent 60%) 0 0/100% 250%;mask:linear-gradient(#000 40%,transparent 60%) 0 0/100% 250%}}
@keyframes sweep{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes stitch{0%,4%{opacity:0}12%,72%{opacity:1}86%,100%{opacity:0}}
@keyframes needle{from{transform:translateX(-6px)}to{transform:translateX(82px)}}
@keyframes bob{from{transform:translateY(-3px)}to{transform:translateY(3px)}}
@keyframes halo{from{opacity:.7;transform:scale(.92)}to{opacity:0;transform:scale(1.35)}}
@keyframes tick{to{opacity:0}}
@keyframes flow{from{transform:translateX(0)}to{transform:translateX(-36px)}}
@keyframes silk{to{transform:translateX(100%)}}
@keyframes toast{0%{opacity:0;transform:translate(-50%,8px)}10%,85%{opacity:1;transform:translate(-50%,0)}100%{opacity:0;transform:translate(-50%,4px)}}
@media (prefers-reduced-motion:reduce){.root *,.root *::before,.root *::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}.stitching .d{opacity:1}}
`;
