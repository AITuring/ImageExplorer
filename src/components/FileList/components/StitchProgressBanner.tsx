import React from "react";
import { AlertCircle, CheckCircle2, Layers, Loader2, X } from "lucide-react";
import type { StitchProgressEvent } from "@/lib/stitchBridge";

interface StitchProgressBannerProps {
  job: StitchProgressEvent | null;
  outputFileName: string;
  onCancel: (jobId: string) => void;
  onDismiss: () => void;
}

const STAGE_LABELS: Record<string, string> = {
  queued: "排队中",
  loading: "读取帧",
  features: "提取特征",
  aligning: "配准对齐",
  blending: "光影拉平与融合",
  writing: "写入 PSD/PSB",
  completed: "拼接完成",
  failed: "拼接失败",
  cancelled: "已取消",
};

export const StitchProgressBanner: React.FC<StitchProgressBannerProps> = ({
  job,
  outputFileName,
  onCancel,
  onDismiss,
}) => {
  if (!job) return null;

  const isTerminal =
    job.stage === "completed" || job.stage === "failed" || job.stage === "cancelled";
  const stageLabel = STAGE_LABELS[job.stage] ?? job.stage;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 w-[340px] max-w-[92vw] rounded-xl border border-zinc-200 bg-white/95 p-3.5 shadow-xl backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {job.stage === "completed" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          ) : job.stage === "failed" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
          ) : (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-500" />
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <Layers className="h-3.5 w-3.5 text-zinc-400" />
              <span className="truncate">{outputFileName || "16-bit PSD/PSB"}</span>
            </div>
            <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
              {stageLabel} · {job.error ?? job.message}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={isTerminal ? onDismiss : () => job.jobId && onCancel(job.jobId)}
          aria-label={isTerminal ? "关闭" : "取消拼接"}
          title={isTerminal ? "关闭" : "取消拼接"}
          className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div
            className={`h-full rounded-full transition-all duration-200 ${
              job.stage === "failed"
                ? "bg-rose-500"
                : job.stage === "completed"
                  ? "bg-emerald-500"
                  : job.stage === "cancelled"
                    ? "bg-zinc-400"
                    : "bg-sky-500"
            }`}
            style={{ width: `${Math.min(100, Math.max(0, job.percent))}%` }}
          />
        </div>
        <span className="w-9 text-right font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
          {job.percent}%
        </span>
      </div>
    </div>
  );
};
