import type { SharpnessMaskResult } from "@/lib/sharpnessAnalysis";
import type { PhotoHistogramData } from "@/lib/histogramAnalysis";

interface SharpnessWorkerSuccess {
  ok: true;
  kind?: "sharpness";
  width: number;
  height: number;
  rgba: ArrayBuffer | null;
  highlightedPixels: number;
  highlightedRatio: number;
}

interface HistogramWorkerSuccess {
  ok: true;
  kind: "histogram";
  width: number;
  height: number;
  r: ArrayBuffer;
  g: ArrayBuffer;
  b: ArrayBuffer;
  luma: ArrayBuffer;
  totalPixels: number;
  highlightClipRatio: number;
  shadowClipRatio: number;
  scalePeak: number;
  clippingRgba: ArrayBuffer | null;
}

interface SharpnessWorkerFailure {
  ok: false;
  message: string;
}

type SharpnessWorkerResponse =
  SharpnessWorkerSuccess | HistogramWorkerSuccess | SharpnessWorkerFailure;

const MAX_IDLE_WORKERS = 3;
const idleWorkers: Worker[] = [];

function acquireWorker(): Worker {
  return (
    idleWorkers.pop() ??
    new Worker(new URL("../workers/sharpnessAnalysis.worker.ts", import.meta.url), {
      type: "module",
      name: "sharpness-analysis",
    })
  );
}

function releaseWorker(worker: Worker, reusable: boolean) {
  worker.onmessage = null;
  worker.onerror = null;
  if (reusable && idleWorkers.length < MAX_IDLE_WORKERS) {
    idleWorkers.push(worker);
  } else {
    worker.terminate();
  }
}

function abortError() {
  return new DOMException("Sharpness analysis was cancelled", "AbortError");
}

function postWorkerTask<T>(
  message: unknown,
  transfer: Transferable[],
  signal: AbortSignal,
  timeoutMs: number,
  parse: (response: SharpnessWorkerSuccess | HistogramWorkerSuccess) => T
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());

  if (typeof Worker === "undefined") {
    return Promise.reject(new Error("Sharpness analysis requires a background worker"));
  }

  return new Promise((resolve, reject) => {
    const worker = acquireWorker();
    let settled = false;
    let timer: number | null = null;

    const cleanup = (reusable: boolean) => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      signal.removeEventListener("abort", handleAbort);
      releaseWorker(worker, reusable);
    };
    const finish = (reusable: boolean, callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup(reusable);
      callback();
    };
    const handleAbort = () => finish(false, () => reject(abortError()));
    timer = window.setTimeout(
      () => finish(false, () => reject(new Error("Sharpness worker timed out"))),
      timeoutMs
    );

    worker.onmessage = (event: MessageEvent<SharpnessWorkerResponse>) => {
      const response = event.data;
      if (!response.ok) {
        finish(true, () => reject(new Error(response.message)));
        return;
      }
      finish(true, () => resolve(parse(response)));
    };
    worker.onerror = (event) => {
      finish(false, () => reject(new Error(event.message || "Sharpness worker failed")));
    };
    signal.addEventListener("abort", handleAbort, { once: true });

    try {
      worker.postMessage(message, transfer);
    } catch (error) {
      finish(false, () =>
        reject(error instanceof Error ? error : new Error("Sharpness worker failed"))
      );
    }
  });
}

function runSharpnessWorker(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  signal: AbortSignal,
  verdictOnly: boolean
): Promise<SharpnessMaskResult> {
  const pixelBuffer = pixels.buffer as ArrayBuffer;
  return postWorkerTask(
    { type: "pixels", pixels: pixelBuffer, width, height, verdictOnly },
    [pixelBuffer],
    signal,
    12_000,
    (response) => {
      if (response.kind === "histogram") {
        throw new Error("Unexpected histogram response");
      }
      return {
        width: response.width,
        height: response.height,
        rgba: response.rgba ? new Uint8ClampedArray(response.rgba) : new Uint8ClampedArray(0),
        highlightedPixels: response.highlightedPixels,
        highlightedRatio: response.highlightedRatio,
      };
    }
  );
}

/**
 * Runs the CPU-heavy focus-peaking pass outside React's UI thread. Idle workers
 * are pooled so folder scans avoid per-photo module worker startup overhead,
 * while an aborted in-flight worker is still terminated immediately.
 */
export function computeSharpnessMaskOffThread(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  signal: AbortSignal
): Promise<SharpnessMaskResult> {
  return runSharpnessWorker(pixels, width, height, signal, false);
}

/** Lightweight variant for folder scanning that skips allocating/transferring the RGBA mask. */
export async function computeSharpnessVerdictOffThread(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  signal: AbortSignal
): Promise<boolean> {
  const result = await runSharpnessWorker(pixels, width, height, signal, true);
  return result.highlightedPixels > 0;
}

/**
 * Fetches, decodes, downscales on an OffscreenCanvas, and scores sharpness
 * entirely inside the worker thread so the UI main thread performs zero
 * Image decoding or Canvas GPU->CPU readbacks during background folder scans.
 */
export async function computeSharpnessVerdictFromUrlOffThread(
  url: string,
  maxEdge: number,
  signal: AbortSignal
): Promise<boolean> {
  const result = await postWorkerTask(
    { type: "url-verdict", url, maxEdge },
    [],
    signal,
    15_000,
    (response) => {
      if (response.kind === "histogram") {
        throw new Error("Unexpected histogram response");
      }
      return response.highlightedPixels > 0;
    }
  );
  return result;
}

export interface OffThreadHistogramResult {
  histogram: PhotoHistogramData;
  clippingMaskUrl: string | null;
}

function rgbaBufferToDataUrl(rgba: ArrayBuffer, width: number, height: number): string | null {
  if (typeof document === "undefined" || width <= 0 || height <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(new Uint8ClampedArray(rgba));
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * Computes Quick Look's RGB histogram (and optional highlight/shadow clipping
 * mask) off the main thread using the pooled image-analysis worker.
 */
export function computeHistogramFromUrlOffThread(
  url: string,
  maxDim: number,
  includeClippingMask: boolean,
  signal: AbortSignal
): Promise<OffThreadHistogramResult> {
  return postWorkerTask(
    { type: "url-histogram", url, maxDim, includeClippingMask },
    [],
    signal,
    12_000,
    (response) => {
      if (response.kind !== "histogram") {
        throw new Error("Unexpected sharpness response");
      }
      return {
        histogram: {
          r: new Uint32Array(response.r),
          g: new Uint32Array(response.g),
          b: new Uint32Array(response.b),
          luma: new Uint32Array(response.luma),
          totalPixels: response.totalPixels,
          highlightClipRatio: response.highlightClipRatio,
          shadowClipRatio: response.shadowClipRatio,
          scalePeak: response.scalePeak,
        },
        clippingMaskUrl: response.clippingRgba
          ? rgbaBufferToDataUrl(response.clippingRgba, response.width, response.height)
          : null,
      };
    }
  );
}
