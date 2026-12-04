import { STORAGE_NS } from '@sutra/shared';

/** Small, failure-proof wrappers around the visitor's own storage (it can be blocked or full). */
function read<T>(area: Storage | null, key: string, fallback: T): T {
  try {
    const raw = area?.getItem(`${STORAGE_NS}:${key}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(area: Storage | null, key: string, value: unknown): void {
  try {
    if (value === null || value === undefined) area?.removeItem(`${STORAGE_NS}:${key}`);
    else area?.setItem(`${STORAGE_NS}:${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable: the widget still works, it just forgets
  }
}

function area(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export const local = {
  get: <T>(key: string, fallback: T): T => read(area('local'), key, fallback),
  set: (key: string, value: unknown): void => write(area('local'), key, value),
};

export const session = {
  get: <T>(key: string, fallback: T): T => read(area('session'), key, fallback),
  set: (key: string, value: unknown): void => write(area('session'), key, value),
};

/** An anonymous id for this browser, so a visitor's questions group into one conversation. */
export function visitorId(): string {
  let id = local.get<string>('vid', '');
  if (!/^[a-z0-9]{24}$/.test(id)) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    local.set('vid', id);
  }
  return id;
}
