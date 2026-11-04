import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, X } from "lucide-react";
import { cn } from "../lib/utils";

type ToastTone = "success" | "error";

interface ToastItem {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastApi {
  toast: (input: { title: string; description?: string; tone?: ToastTone }) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi["toast"] {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx.toast;
}

/**
 * Minimal toast host. Successes fade out on their own; the close button lets
 * someone clear a message immediately. Rendered above modals (z-70).
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef<number[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback<ToastApi["toast"]>(
    (input) => {
      const id = ++seq.current;
      setItems((prev) => [
        ...prev,
        {
          id,
          title: input.title,
          description: input.description,
          tone: input.tone ?? "success",
        },
      ]);
      timers.current.push(window.setTimeout(() => dismiss(id), 5200));
    },
    [dismiss],
  );

  useEffect(
    () => () => {
      timers.current.forEach((timer) => window.clearTimeout(timer));
    },
    [],
  );

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[70] flex flex-col items-center gap-2 px-4 sm:bottom-6"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              "pointer-events-auto relative flex w-full max-w-sm items-start gap-3 overflow-hidden rounded-xl border bg-card p-3.5 shadow-lg",
              "animate-in slide-in-from-bottom-2 fade-in duration-200 motion-reduce:animate-none",
              item.tone === "success" ? "border-success/30" : "border-destructive/30",
            )}
          >
            {item.tone === "success" ? (
              <span
                className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success"
                aria-hidden
              >
                <Check className="check-draw size-3.5" strokeWidth={3} />
              </span>
            ) : (
              <AlertCircle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{item.title}</p>
              {item.description && <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss"
              className="-m-1 inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
            <span
              aria-hidden
              className={cn(
                "toast-countdown absolute inset-x-0 bottom-0 h-0.5",
                item.tone === "success" ? "bg-success/70" : "bg-destructive/70",
              )}
            />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}