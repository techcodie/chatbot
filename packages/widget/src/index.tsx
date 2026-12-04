import { WIDGET_TAG, type Appearance } from '@sutra/shared';
import { render } from 'preact';
import { App, type Controller } from './app';
import { readBoot, type Boot } from './boot';
import { CSS } from './styles';

interface SutraApi {
  open(): void;
  close(): void;
  ask(question: string): void;
  setAppearance(appearance: Partial<Appearance>): void;
}

declare global {
  interface Window {
    Sutra?: SutraApi;
  }
}

class SutraElement extends HTMLElement {}

function mount(boot: Boot): void {
  if (document.querySelector(`${WIDGET_TAG}[data-key="${CSS_escape(boot.key)}"][data-mode="${boot.mode}"]`)) return;
  if (!customElements.get(WIDGET_TAG)) customElements.define(WIDGET_TAG, SutraElement);

  const host = document.createElement(WIDGET_TAG);
  host.dataset.key = boot.key;
  host.dataset.mode = boot.mode;
  if (boot.mode === 'inline') {
    const target = boot.target ? document.querySelector<HTMLElement>(boot.target) : null;
    if (!target) {
      console.warn(`[Sutra] data-mode="inline" needs data-target pointing at an element on the page${boot.target ? ` (nothing matches "${boot.target}")` : ''}.`);
      return;
    }
    host.style.cssText = 'display:block;width:100%;height:100%;';
    target.appendChild(host);
    // Single-page sites may re-render the container: put the live widget back when it reappears.
    const selector = boot.target as string;
    new MutationObserver(() => {
      if (host.isConnected) return;
      const again = document.querySelector<HTMLElement>(selector);
      if (again) again.appendChild(host);
    }).observe(document.body, { childList: true, subtree: true });
  } else {
    if (boot.mode === 'page') host.style.cssText = 'display:block;position:fixed;inset:0;';
    document.body.appendChild(host);
  }

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  shadow.appendChild(style);
  const container = document.createElement('div');
  if (boot.mode !== 'bubble') container.style.height = '100%';
  shadow.appendChild(container);

  const ctl: Controller = {};
  render(<App boot={boot} ctl={ctl} />, container);

  if (!window.Sutra) {
    window.Sutra = {
      open: () => ctl.open?.(),
      close: () => ctl.close?.(),
      ask: (q: string) => ctl.ask?.(q),
      setAppearance: (a: Partial<Appearance>) => ctl.setAppearance?.(a),
    };
  }
}

function CSS_escape(s: string): string {
  return s.replace(/["\\]/g, '\\$&');
}

// Read the script tag now, while document.currentScript still points at it; mount once the page is parsed.
const boot = readBoot();
if (boot) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => mount(boot), { once: true });
  else mount(boot);
}
