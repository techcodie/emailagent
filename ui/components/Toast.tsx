/** Short messages after an action ("Saved", "Reply sent"), read out by screen readers. */
import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useMemo, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './Icon.js';

export type ToastTone = 'neutral' | 'good' | 'attention' | 'problem';

export interface ToastOptions {
  tone?: ToastTone;
  /** e.g. { label: 'Undo', onClick } */
  action?: { label: string; onClick: () => void };
  /** Milliseconds on screen; problems stay a little longer. */
  duration?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, 'tone'>> {
  id: number;
  message: string;
  action?: ToastOptions['action'];
}

export interface ToastApi {
  show: (message: string, options?: ToastOptions) => void;
  good: (message: string) => void;
  problem: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const ICONS: Record<ToastTone, IconName> = { neutral: 'info', good: 'check-circle', attention: 'alert', problem: 'alert' };

export function ToastProvider(props: { children: ComponentChildren }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (message: string, options: ToastOptions = {}) => {
      const id = nextId.current++;
      const tone = options.tone ?? 'neutral';
      setItems((list) => [...list.slice(-2), { id, message, tone, action: options.action }]);
      window.setTimeout(() => dismiss(id), options.duration ?? (tone === 'problem' ? 8000 : 5000));
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(() => ({ show, good: (m) => show(m, { tone: 'good' }), problem: (m) => show(m, { tone: 'problem' }) }), [show]);
  return (
    <ToastContext.Provider value={api}>
      {props.children}
      <div class="toasts" role="status" aria-live="polite" aria-relevant="additions">
        {items.map((t) => (
          <div key={t.id} class={`toast toast-${t.tone}`}>
            <Icon name={ICONS[t.tone]} size="sm" />
            <div class="toast-text">{t.message}</div>
            {t.action && (
              <button
                type="button"
                class="toast-action"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" class="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <Icon name="x" size="sm" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast() needs <ToastProvider> above it.');
  return api;
}
