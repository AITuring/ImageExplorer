import { create } from "zustand";

export interface ConfirmDialogOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface PendingConfirm extends ConfirmDialogOptions {
  resolve: (accepted: boolean) => void;
}

interface ConfirmDialogState {
  pending: PendingConfirm | null;
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
  settle: (accepted: boolean) => void;
}

export const useConfirmDialog = create<ConfirmDialogState>((set, get) => ({
  pending: null,
  confirm: (options) =>
    new Promise<boolean>((resolve) => {
      const previous = get().pending;
      if (previous) {
        previous.resolve(false);
      }
      set({ pending: { ...options, resolve } });
    }),
  settle: (accepted) => {
    const current = get().pending;
    if (!current) return;
    set({ pending: null });
    current.resolve(accepted);
  },
}));

export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return useConfirmDialog.getState().confirm(options);
}
