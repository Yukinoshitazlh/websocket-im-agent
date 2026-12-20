import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Info, X, XCircle } from 'lucide-react';
import { registerToastBridge } from '../stores/chat';
import {
  humanizeToast,
  type ToastAction,
  type ToastOptions,
  type ToastTone
} from '../utils/userFeedback';

interface ActiveToast {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
  action?: ToastAction;
  duration: number;
  leaving: boolean;
}

const MAX_VISIBLE_TOASTS = 3;

export function LiquidToastHost() {
  const [items, setItems] = useState<ActiveToast[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());
  const pausedRef = useRef<Set<number>>(new Set());

  const clearTimer = useCallback((id: number) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      clearTimer(id);
      pausedRef.current.delete(id);
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, leaving: true } : item))
      );
      window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, 220);
    },
    [clearTimer]
  );

  const scheduleDismiss = useCallback(
    (id: number, ms: number) => {
      clearTimer(id);
      if (ms <= 0) return;
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        if (!pausedRef.current.has(id)) {
          dismiss(id);
        }
      }, ms);
      timersRef.current.set(id, timer);
    },
    [clearTimer, dismiss]
  );

  const push = useCallback(
    (rawText: string, rawTone: ToastTone = 'info', options?: ToastOptions) => {
      const normalized = humanizeToast(rawText, rawTone, options?.description);
      const duration =
        options?.duration ??
        (normalized.tone === 'error' ? 4600 : normalized.tone === 'warning' ? 4200 : 3000);
      const id = nextIdRef.current++;

      setItems((prev) => {
        // 短时间内重复推送相同文案时直接刷新该条而非刷屏堆叠
        const duplicate = prev.find(
          (it) =>
            !it.leaving &&
            it.title === normalized.title &&
            it.description === normalized.description &&
            it.tone === normalized.tone
        );
        if (duplicate) {
          scheduleDismiss(duplicate.id, duration);
          return prev.map((it) =>
            it.id === duplicate.id ? { ...it, action: options?.action ?? it.action } : it
          );
        }

        const next: ActiveToast[] = [
          ...prev.filter((it) => !it.leaving),
          {
            id,
            title: normalized.title,
            description: normalized.description,
            tone: normalized.tone,
            action: options?.action,
            duration,
            leaving: false
          }
        ];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          evicted.forEach((it) => clearTimer(it.id));
          return next.slice(-MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      scheduleDismiss(id, duration);
    },
    [clearTimer, scheduleDismiss]
  );

  useEffect(() => {
    registerToastBridge((text, tone, options) => {
      push(text, tone, options);
    });
    return () => {
      registerToastBridge(null);
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
    };
  }, [push]);

  if (items.length === 0) return null;

  return (
    <div className="liquid-toast-viewport" role="region" aria-label="系统提醒" aria-live="polite">
      {items.map((item) => (
        <div
          key={item.id}
          role={item.tone === 'error' ? 'alert' : 'status'}
          className={`liquid-toast-card is-${item.tone}${item.leaving ? ' is-leaving' : ''}${
            item.description ? ' has-desc' : ''
          }`}
          onMouseEnter={() => {
            pausedRef.current.add(item.id);
            clearTimer(item.id);
          }}
          onMouseLeave={() => {
            pausedRef.current.delete(item.id);
            scheduleDismiss(item.id, 1800);
          }}
        >
          <span className="liquid-toast-sheen" aria-hidden="true" />
          <span className={`liquid-toast-badge is-${item.tone}`} aria-hidden="true">
            {item.tone === 'success' ? (
              <Check size={15} strokeWidth={2.5} />
            ) : item.tone === 'error' ? (
              <XCircle size={15} strokeWidth={2.2} />
            ) : item.tone === 'warning' ? (
              <AlertTriangle size={15} strokeWidth={2.2} />
            ) : (
              <Info size={15} strokeWidth={2.2} />
            )}
          </span>

          <div className="liquid-toast-body">
            <div className="liquid-toast-title">{item.title}</div>
            {item.description ? <div className="liquid-toast-desc">{item.description}</div> : null}
          </div>

          {item.action ? (
            <button
              type="button"
              className="liquid-toast-action"
              onClick={() => {
                const fn = item.action?.onClick;
                dismiss(item.id);
                fn?.();
              }}
            >
              {item.action.label}
            </button>
          ) : null}

          <button
            type="button"
            className="liquid-toast-close"
            aria-label="关闭提醒"
            onClick={() => dismiss(item.id)}
          >
            <X size={13} strokeWidth={2.2} />
          </button>
        </div>
      ))}
    </div>
  );
}
