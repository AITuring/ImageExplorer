export type ToastVariant = "info" | "success" | "error";

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
  durationMs: number;
}

export const MAX_TOASTS = 4;

export function createToastItem(
  id: string,
  variant: ToastVariant,
  message: string,
  durationMs?: number
): ToastItem | null {
  const trimmed = message.trim();
  if (!trimmed) return null;
  const fallbackDuration = variant === "error" ? 5500 : 3200;
  return {
    id,
    variant,
    message: trimmed,
    durationMs: durationMs ?? fallbackDuration,
  };
}

export function appendToastItem(items: ToastItem[], next: ToastItem): ToastItem[] {
  const deduped = items.filter(
    (item) => !(item.variant === next.variant && item.message === next.message)
  );
  return [...deduped, next].slice(-MAX_TOASTS);
}
