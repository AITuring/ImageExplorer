import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useToastStore } from "@/stores/toast";
import type { ToastItem } from "@/lib/toast";

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  useEffect(() => {
    if (item.durationMs <= 0) return;
    const timer = window.setTimeout(() => onDismiss(item.id), item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.durationMs, item.id, onDismiss]);

  const Icon =
    item.variant === "error" ? AlertCircle : item.variant === "success" ? CheckCircle2 : Info;
  const accentClass =
    item.variant === "error"
      ? "border-destructive/40 text-destructive"
      : item.variant === "success"
        ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
        : "border-primary/35 text-primary";

  return (
    <div
      role={item.variant === "error" ? "alert" : "status"}
      className={`bg-popover/95 text-popover-foreground pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-md ${accentClass}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="text-foreground min-w-0 flex-1 leading-relaxed break-words whitespace-pre-line">
        {item.message}
      </p>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        aria-label="Dismiss notification"
        className="text-muted-foreground hover:text-foreground -mr-1 rounded p-0.5 transition-colors"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastHost() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed top-14 right-4 z-[80] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  );
}
