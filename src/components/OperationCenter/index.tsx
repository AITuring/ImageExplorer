import { useMemo, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock3,
  Copy,
  FolderInput,
  FolderPlus,
  FilePlus2,
  Loader2,
  Pencil,
  PackageOpen,
  RotateCcw,
  Trash2,
  Redo2,
  Undo2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { FileOperationSnapshot } from "@/types";
import { isTerminalOperationStatus, useOperationCenter } from "@/hooks/useOperationCenter";

function itemName(path: string | null): string {
  if (!path) return "";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

function OperationIcon({ kind }: { kind: FileOperationSnapshot["kind"] }) {
  if (kind === "create_file")
    return (
      <FilePlus2 className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    );
  if (kind === "create_directory")
    return (
      <FolderPlus className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    );
  if (kind === "rename")
    return <Pencil className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />;
  if (kind === "copy")
    return <Copy className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />;
  if (kind === "move") {
    return (
      <FolderInput className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    );
  }
  if (kind === "compress") {
    return <Archive className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />;
  }
  if (kind === "extract") {
    return (
      <PackageOpen className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    );
  }
  return <Trash2 className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />;
}

function progressPercent(operation: FileOperationSnapshot): number {
  if (operation.status === "completed") return 100;
  if (operation.total_items === 0) return 0;
  const itemPercent =
    ((operation.completed_items + operation.failed_items + operation.skipped_items) /
      operation.total_items) *
    100;
  const bytePercent =
    operation.total_bytes > 0 ? (operation.completed_bytes / operation.total_bytes) * 100 : 0;
  return Math.min(100, Math.round(Math.max(itemPercent, bytePercent)));
}

function OperationRow({
  operation,
  onCancel,
  onClear,
  onRetry,
  onUndo,
  onRedo,
  actionError,
}: {
  operation: FileOperationSnapshot;
  onCancel: (id: string) => void;
  onClear: (id: string) => void;
  onRetry: (id: string) => void;
  onUndo: (id: string) => void;
  onRedo: (id: string) => void;
  actionError?: string;
}) {
  const { t } = useTranslation();
  const terminal = isTerminalOperationStatus(operation.status);
  const percent = progressPercent(operation);
  const statusKey = `operations.status_${operation.status}`;
  const canUndo = operation.undo_status === "available" || operation.undo_status === "failed";
  const undoInProgress = operation.undo_status === "queued" || operation.undo_status === "running";
  const canClear = terminal && !undoInProgress;

  return (
    <div className="border-border/50 space-y-2 border-b px-3 py-3 last:border-b-0">
      <div className="flex items-start gap-2">
        <OperationIcon kind={operation.kind} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">{t(`operations.kind_${operation.kind}`)}</span>
            <span className="text-muted-foreground text-xs">
              {operation.completed_items + operation.failed_items + operation.skipped_items}/
              {operation.total_items}
            </span>
          </div>
          <div
            className="text-muted-foreground mt-0.5 truncate text-xs"
            title={operation.current_item || undefined}
          >
            {operation.current_item ? itemName(operation.current_item) : t(statusKey)}
          </div>
        </div>
        {terminal ? (
          operation.status === "failed" ? (
            <CircleAlert className="text-destructive h-4 w-4 shrink-0" aria-hidden="true" />
          ) : operation.status === "completed" ? (
            <Check className="h-4 w-4 shrink-0 text-green-500" aria-hidden="true" />
          ) : (
            <X className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden="true" />
          )
        ) : (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground inline-flex min-h-8 min-w-8 items-center justify-center rounded"
            onClick={() => onCancel(operation.id)}
            aria-label={t("operations.cancel")}
            title={t("operations.cancel")}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden="true">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200",
            operation.status === "failed" ? "bg-destructive" : "bg-primary"
          )}
          style={{ width: `${percent}%` }}
        />
      </div>

      {operation.errors.length > 0 && (
        <p className="text-destructive line-clamp-2 text-xs" title={operation.errors.join("\n")}>
          {operation.error_details[0] && (
            <span className="font-medium">
              {t(`operations.error_code_${operation.error_details[0].code}`)}:{" "}
            </span>
          )}
          {operation.errors[0]}
        </p>
      )}

      {actionError && (
        <p className="text-destructive text-xs" role="alert">
          {actionError}
        </p>
      )}

      {operation.retryable && (
        <button
          type="button"
          className="text-primary hover:text-primary/80 inline-flex min-h-8 items-center gap-1 text-xs"
          onClick={() => onRetry(operation.id)}
          aria-label={t("operations.retry")}
          title={t("operations.retry")}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {t("operations.retry")}
        </button>
      )}

      {canUndo && (
        <button
          type="button"
          className="text-primary hover:text-primary/80 inline-flex min-h-8 items-center gap-1 text-xs"
          onClick={() => onUndo(operation.id)}
          aria-label={t("operations.undo")}
          title={t("operations.undo")}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          {operation.undo_status === "failed" ? t("operations.undo_retry") : t("operations.undo")}
        </button>
      )}

      {operation.undo_status === "queued" || operation.undo_status === "running" ? (
        <p className="text-muted-foreground text-xs">{t("operations.undo_in_progress")}</p>
      ) : operation.undo_status === "completed" ? (
        <div className="flex items-center gap-3">
          <p className="text-muted-foreground text-xs">{t("operations.undo_completed")}</p>
          <button
            type="button"
            className="text-primary hover:text-primary/80 inline-flex min-h-7 items-center gap-1 text-xs"
            onClick={() => onRedo(operation.id)}
            aria-label={t("operations.redo")}
            title={t("operations.redo")}
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t("operations.redo")}
          </button>
        </div>
      ) : null}

      {canClear && (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground inline-flex min-h-8 items-center text-xs"
          onClick={() => onClear(operation.id)}
        >
          {t("operations.clear")}
        </button>
      )}
    </div>
  );
}

export function OperationCenter() {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const {
    operations,
    actionErrors,
    cancelOperation,
    retryOperation,
    undoOperation,
    redoOperation,
    clearOperation,
    clearCompleted,
  } = useOperationCenter();
  const activeCount = useMemo(
    () => operations.filter((operation) => !isTerminalOperationStatus(operation.status)).length,
    [operations]
  );
  const hasClearable = useMemo(
    () =>
      operations.some(
        (operation) =>
          isTerminalOperationStatus(operation.status) &&
          operation.undo_status !== "queued" &&
          operation.undo_status !== "running"
      ),
    [operations]
  );
  const hasFailed = useMemo(
    () => operations.some((operation) => operation.status === "failed"),
    [operations]
  );

  if (operations.length === 0) return null;

  if (!expanded) {
    return (
      <div
        className="bg-popover/95 text-popover-foreground fixed right-4 bottom-10 z-50 flex items-center gap-1 rounded-full border py-1 pr-1.5 pl-2.5 shadow-lg backdrop-blur-xs"
        aria-label={t("operations.title")}
      >
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="hover:text-foreground inline-flex items-center gap-1.5 text-xs font-medium"
        >
          {activeCount > 0 ? (
            <Loader2 className="text-primary h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : hasFailed ? (
            <CircleAlert className="text-destructive h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          )}
          <span>{t("operations.title")}</span>
          <span className="bg-muted text-muted-foreground rounded-full px-1.5 py-0.25 text-[11px] tabular-nums">
            {activeCount > 0 ? activeCount : operations.length}
          </span>
          <ChevronUp className="text-muted-foreground h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {activeCount === 0 && hasClearable && (
          <button
            type="button"
            onClick={clearCompleted}
            aria-label={t("operations.clear_completed")}
            title={t("operations.clear_completed")}
            className="text-muted-foreground hover:bg-accent hover:text-foreground flex h-5 w-5 items-center justify-center rounded-full transition-colors"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  return (
    <section
      className="bg-popover text-popover-foreground fixed right-4 bottom-10 z-50 w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border shadow-xl"
      aria-label={t("operations.title")}
    >
      <header className="border-border/50 flex items-center justify-between border-b px-3 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="flex items-center gap-2 text-sm font-semibold"
        >
          <Clock3 className="text-muted-foreground h-4 w-4" aria-hidden="true" />
          {t("operations.title")}
          {activeCount > 0 && (
            <span className="bg-primary/15 text-primary rounded-full px-1.5 py-0.5 text-xs">
              {activeCount}
            </span>
          )}
          <ChevronDown className="text-muted-foreground h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {hasClearable && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground inline-flex min-h-8 items-center text-xs"
            onClick={clearCompleted}
          >
            {t("operations.clear_completed")}
          </button>
        )}
      </header>
      <div className="max-h-[min(60vh,420px)] overflow-y-auto">
        {operations.map((operation) => (
          <OperationRow
            key={operation.id}
            operation={operation}
            actionError={actionErrors[operation.id]}
            onCancel={cancelOperation}
            onClear={clearOperation}
            onRetry={retryOperation}
            onUndo={undoOperation}
            onRedo={redoOperation}
          />
        ))}
      </div>
    </section>
  );
}
