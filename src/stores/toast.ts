import { create } from "zustand";
import { nanoid } from "nanoid";
import { appendToastItem, createToastItem, type ToastItem, type ToastVariant } from "@/lib/toast";

interface ToastState {
  toasts: ToastItem[];
  push: (variant: ToastVariant, message: string, durationMs?: number) => void;
  dismiss: (id: string) => void;
  clear: () => void;
}

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (variant, message, durationMs) => {
    const item = createToastItem(nanoid(8), variant, message, durationMs);
    if (!item) return;
    set((state) => ({ toasts: appendToastItem(state.toasts, item) }));
  },
  dismiss: (id) => {
    set((state) => ({
      toasts: state.toasts.filter((item) => item.id !== id),
    }));
  },
  clear: () => set({ toasts: [] }),
}));

export const toast = {
  info: (message: string, durationMs?: number) =>
    useToastStore.getState().push("info", message, durationMs),
  success: (message: string, durationMs?: number) =>
    useToastStore.getState().push("success", message, durationMs),
  error: (message: string, durationMs?: number) =>
    useToastStore.getState().push("error", message, durationMs),
};
