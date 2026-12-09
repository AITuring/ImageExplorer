import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/stores/confirmDialog";

export function ConfirmDialog() {
  const { t } = useTranslation();
  const pending = useConfirmDialog((state) => state.pending);
  const settle = useConfirmDialog((state) => state.settle);

  return (
    <Dialog
      open={Boolean(pending)}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
    >
      {pending && (
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{pending.title}</DialogTitle>
            <DialogDescription className="whitespace-pre-line">
              {pending.description}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => settle(false)}>
              {pending.cancelLabel ?? t("common.cancel")}
            </Button>
            <Button
              variant={pending.destructive ? "destructive" : "default"}
              onClick={() => settle(true)}
            >
              {pending.confirmLabel ?? t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
