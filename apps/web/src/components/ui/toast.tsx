'use client';
import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

type Tone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  tone: Tone;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  duration: number;
}
interface ToastApi {
  show: (t: Omit<ToastItem, 'id' | 'duration'> & { duration?: number }) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  /** A toast with Undo; `onUndo` runs if the person clicks it within the window. */
  undo: (title: string, onUndo: () => void, seconds?: number) => void;
}

const Ctx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const c = useContext(Ctx);
  if (!c) throw new Error('useToast outside ToastProvider');
  return c;
}

function ToastView({ t, onDone }: { t: ToastItem; onDone: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useCallback(() => {
    timer.current = setTimeout(onDone, t.duration);
  }, [onDone, t.duration]);
  useEffect(() => {
    start();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [start]);
  const Icon = t.tone === 'success' ? CheckCircle2 : t.tone === 'error' ? CircleAlert : Info;
  return (
    <div
      role={t.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => timer.current && clearTimeout(timer.current)}
      onMouseLeave={start}
      className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line-strong bg-elev px-4 py-3 shadow-[var(--shadow-lift)]"
      style={{ animation: 'toast-in 260ms var(--ease-out-soft) both' }}
    >
      <Icon size={18} className={`mt-0.5 shrink-0 ${t.tone === 'success' ? 'text-success' : t.tone === 'error' ? 'text-danger' : 'text-accent-text'}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-text">{t.title}</p>
        {t.description && <p className="mt-0.5 text-xs text-muted">{t.description}</p>}
      </div>
      {t.action && (
        <button type="button"
          onClick={() => {
            t.action!.onClick();
            onDone();
          }}
          className="shrink-0 rounded-md px-2 py-1 text-xs font-bold text-accent-text hover:bg-accent-soft"
        >
          {t.action.label}
        </button>
      )}
      <button type="button" onClick={onDone} className="shrink-0 rounded-md p-1 text-faint hover:text-text" aria-label="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const remove = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback<ToastApi['show']>((t) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-3), { ...t, id, duration: t.duration ?? (t.tone === 'error' ? 7000 : 4500) }]);
  }, []);
  const apiValue: ToastApi = {
    show,
    success: (title, description) => show({ tone: 'success', title, description }),
    error: (title, description) => show({ tone: 'error', title, description }),
    undo: (title, onUndo, seconds = 8) => show({ tone: 'info', title, action: { label: 'Undo', onClick: onUndo }, duration: seconds * 1000 }),
  };
  return (
    <Ctx.Provider value={apiValue}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex flex-col items-center gap-2 p-4 sm:items-end">
        {items.map((t) => (
          <ToastView key={t.id} t={t} onDone={() => remove(t.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}
