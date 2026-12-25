import { computeSharpnessMask } from "../lib/sharpnessAnalysis";
import { buildClippingMaskRgba, computeHistogramFromRgba } from "../lib/histogramAnalysis";

interface SharpnessPixelsRequest {
  type?: "pixels";
  pixels: ArrayBuffer;
  width: number;
  height: number;
  verdictOnly?: boolean;
}

interface SharpnessUrlVerdictRequest {
  type: "url-verdict";
  url: string;
  maxEdge: number;
}

interface HistogramUrlRequest {
  type: "url-histogram";
  url: string;
  maxDim: number;
  includeClippingMask: boolean;
}

type WorkerRequest = SharpnessPixelsRequest | SharpnessUrlVerdictRequest | HistogramUrlRequest;

interface SharpnessWorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
}

const workerScope = self as unknown as SharpnessWorkerScope;

let sharedCanvas: OffscreenCanvas | null = null;
let sharedContext: OffscreenCanvasRenderingContext2D | null = null;

function getWorkerCanvasContext(width: number, height: number): OffscreenCanvasRenderingContext2D {
  if (typeof OffscreenCanvas === "undefined") {
    throw new Error("OffscreenCanvas is unavailable in worker");
  }
  if (!sharedCanvas) {
    sharedCanvas = new OffscreenCanvas(width, height);
    sharedContext = sharedCanvas.getContext("2d", { willReadFrequently: true });
  } else if (sharedCanvas.width !== width || sharedCanvas.height !== height) {
    sharedCanvas.width = width;
    sharedCanvas.height = height;
  }
  if (!sharedContext) {
    throw new Error("OffscreenCanvas 2D context is unavailable");
  }
  return sharedContext;
}

async function decodeUrlToRgba(
  url: string,
  maxEdge: number
): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch image (${response.status})`);
  }
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    if (srcW <= 0 || srcH <= 0) {
      throw new Error("Decoded image has zero dimensions");
    }
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));
    const ctx = getWorkerCanvasContext(width, height);
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return { data: imageData.data, width, height };
  } finally {
    bitmap.close();
  }
}

workerScope.onmessage = (event) => {
  void (async () => {
    try {
      const request = event.data;

      if (request.type === "url-verdict") {
        const { data, width, height } = await decodeUrlToRgba(request.url, request.maxEdge);
        const result = computeSharpnessMask(data, width, height, { verdictOnly: true });
        workerScope.postMessage(
          {
            ok: true,
            width: result.width,
            height: result.height,
            rgba: null,
            highlightedPixels: result.highlightedPixels,
            highlightedRatio: result.highlightedRatio,
          },
          []
        );
        return;
      }

      if (request.type === "url-histogram") {
        const { data, width, height } = await decodeUrlToRgba(request.url, request.maxDim);
        const histogram = computeHistogramFromRgba(data, width, height);
        const clippingRgba = request.includeClippingMask
          ? (buildClippingMaskRgba(data, width, height).buffer as ArrayBuffer)
          : null;
        const rBuf = histogram.r.buffer as ArrayBuffer;
        const gBuf = histogram.g.buffer as ArrayBuffer;
        const bBuf = histogram.b.buffer as ArrayBuffer;
        const lumaBuf = histogram.luma.buffer as ArrayBuffer;
        const transfer: Transferable[] = [rBuf, gBuf, bBuf, lumaBuf];
        if (clippingRgba) transfer.push(clippingRgba);
        workerScope.postMessage(
          {
            ok: true,
            kind: "histogram",
            width,
            height,
            r: rBuf,
            g: gBuf,
            b: bBuf,
            luma: lumaBuf,
            totalPixels: histogram.totalPixels,
            highlightClipRatio: histogram.highlightClipRatio,
            shadowClipRatio: histogram.shadowClipRatio,
            scalePeak: histogram.scalePeak,
            clippingRgba,
          },
          transfer
        );
        return;
      }

      const { pixels, width, height, verdictOnly } = request;
      const result = computeSharpnessMask(new Uint8ClampedArray(pixels), width, height, {
        verdictOnly,
      });
      const rgba = verdictOnly ? null : (result.rgba.buffer as ArrayBuffer);
      workerScope.postMessage(
        {
          ok: true,
          width: result.width,
          height: result.height,
          rgba,
          highlightedPixels: result.highlightedPixels,
          highlightedRatio: result.highlightedRatio,
        },
        rgba ? [rgba] : []
      );
    } catch (error) {
      workerScope.postMessage(
        {
          ok: false,
          message: error instanceof Error ? error.message : "Sharpness worker failed",
        },
        []
      );
    }
  })();
};

export {};
