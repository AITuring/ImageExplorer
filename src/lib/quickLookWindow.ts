import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentMonitor, LogicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import type { FileEntry } from "@/types";
import type { PhotoAnalysisRecord } from "@/lib/photoAnalysis";
import type { PhotoCullingState, PhotoFlag } from "@/lib/photoCulling";

export const QUICK_LOOK_WINDOW_LABEL = "quicklook";
export const QUICK_LOOK_EVENT_READY = "quicklook:ready";
export const QUICK_LOOK_EVENT_STATE = "quicklook:state";
export const QUICK_LOOK_EVENT_ENTRIES = "quicklook:entries";
export const QUICK_LOOK_EVENT_ACTION = "quicklook:action";

export interface QuickLookWindowStatePayload {
  openerWindowId: string;
  entry: FileEntry | null;
  entries?: FileEntry[];
  entryAnalysis?: PhotoAnalysisRecord;
  cullingState?: PhotoCullingState;
  autoAdvance: boolean;
}

export interface QuickLookWindowEntriesPayload {
  openerWindowId: string;
  entries: FileEntry[];
}

export type QuickLookWindowAction =
  | { type: "close"; targetWindowId: string }
  | { type: "navigate"; targetWindowId: string; path: string }
  | { type: "toggleTag"; targetWindowId: string; path: string; tag: string }
  | { type: "setRating"; targetWindowId: string; path: string; rating: number }
  | { type: "setFlag"; targetWindowId: string; path: string; flag: PhotoFlag }
  | { type: "delete"; targetWindowId: string; path: string }
  | { type: "extract"; targetWindowId: string; path: string };

let quickLookReady = false;
let createPromise: Promise<WebviewWindow | null> | null = null;
let userAdjustedQuickLookWindow = false;
let lastProgrammaticRect: { x: number; y: number; width: number; height: number } | null = null;

const GEOMETRY_DRIFT_TOLERANCE_PX = 16;

export function resetQuickLookWindowGeometryTracking(): void {
  userAdjustedQuickLookWindow = false;
  lastProgrammaticRect = null;
}

async function readLogicalOuterRect(
  win: WebviewWindow
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  try {
    const [pos, size, scale] = await Promise.all([
      win.outerPosition(),
      win.outerSize(),
      win.scaleFactor().catch(() => 1),
    ]);
    const factor = scale || 1;
    return {
      x: pos.x / factor,
      y: pos.y / factor,
      width: size.width / factor,
      height: size.height / factor,
    };
  } catch {
    return null;
  }
}

export async function syncQuickLookWindowEntries(
  payload: QuickLookWindowEntriesPayload
): Promise<void> {
  try {
    const win = await WebviewWindow.getByLabel(QUICK_LOOK_WINDOW_LABEL);
    if (!win) return;
    await emitTo(QUICK_LOOK_WINDOW_LABEL, QUICK_LOOK_EVENT_ENTRIES, payload);
  } catch {
    // Ignore sync errors if window was closed mid-update
  }
}

async function computeQuickLookBounds(): Promise<{
  width: number;
  height: number;
  x?: number;
  y?: number;
}> {
  try {
    const monitor = await currentMonitor();
    if (monitor) {
      const scale = monitor.scaleFactor || 1;
      const monW = monitor.size.width / scale;
      const monH = monitor.size.height / scale;
      const monX = monitor.position.x / scale;
      const monY = monitor.position.y / scale;
      const width = Math.round(Math.min(2200, Math.max(920, monW * 0.86)));
      const height = Math.round(Math.min(1440, Math.max(660, monH * 0.86)));
      const x = Math.round(monX + (monW - width) / 2);
      const y = Math.round(monY + (monH - height) / 2);
      return { width, height, x, y };
    }
  } catch {
    // Fall back to sensible large defaults
  }
  return { width: 1280, height: 840 };
}

async function ensureQuickLookWindow(): Promise<WebviewWindow | null> {
  const existing = await WebviewWindow.getByLabel(QUICK_LOOK_WINDOW_LABEL);
  if (existing) {
    return existing;
  }

  if (createPromise) {
    return createPromise;
  }

  createPromise = (async () => {
    try {
      const bounds = await computeQuickLookBounds();
      const url = new URL(window.location.href);
      url.search = "mode=quicklook";
      url.hash = "";

      let resolveReady!: () => void;
      const readyPromise = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });

      const unlisten = await listen(QUICK_LOOK_EVENT_READY, () => {
        quickLookReady = true;
        resolveReady();
      });

      const win = new WebviewWindow(QUICK_LOOK_WINDOW_LABEL, {
        url: url.toString(),
        title: "Quick Look",
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        minWidth: 640,
        minHeight: 480,
        resizable: true,
        decorations: true,
        titleBarStyle: "overlay",
        hiddenTitle: true,
        trafficLightPosition: new LogicalPosition(14, 20),
        focus: true,
        visible: true,
      });

      await new Promise<void>((resolve, reject) => {
        void win.once("tauri://created", () => resolve());
        void win.once("tauri://error", (e) => reject(new Error(String(e.payload ?? e))));
      });

      // Wait briefly for the React host inside the new webview to mount its listener
      await Promise.race([
        readyPromise,
        new Promise<void>((resolve) => window.setTimeout(resolve, 1800)),
      ]);
      unlisten();
      return win;
    } catch (error) {
      console.error("[QuickLookWindow] Failed to create standalone QuickLook window:", error);
      return null;
    } finally {
      createPromise = null;
    }
  })();

  return createPromise;
}

export async function openOrUpdateQuickLookWindow(
  payload: QuickLookWindowStatePayload,
  shouldFocus: boolean
): Promise<boolean> {
  const win = await ensureQuickLookWindow();
  if (!win) return false;

  try {
    if (shouldFocus) {
      const visible = await win.isVisible().catch(() => false);
      if (!visible) {
        resetQuickLookWindowGeometryTracking();
        const bounds = await computeQuickLookBounds();
        await win.setSize(new LogicalSize(bounds.width, bounds.height)).catch(() => {});
        if (bounds.x !== undefined && bounds.y !== undefined) {
          await win.setPosition(new LogicalPosition(bounds.x, bounds.y)).catch(() => {});
        }
        lastProgrammaticRect = await readLogicalOuterRect(win);
      }
    }

    if (payload.entry?.name) {
      await win.setTitle(payload.entry.name).catch(() => {});
    }

    await emitTo(QUICK_LOOK_WINDOW_LABEL, QUICK_LOOK_EVENT_STATE, payload);
    if (!quickLookReady) {
      // Fallback broadcast if targeted emit arrived before mount
      await emit(QUICK_LOOK_EVENT_STATE, payload).catch(() => {});
    }

    if (shouldFocus) {
      await win.show();
      await win.setFocus();
    }
    return true;
  } catch (error) {
    console.error("[QuickLookWindow] Failed to update QuickLook window:", error);
    return false;
  }
}

export const QUICK_LOOK_CHROME_HEIGHT = 80; // 40px title bar + 40px EXIF footer

export async function fitQuickLookWindowToImage(
  imageWidth: number,
  imageHeight: number
): Promise<void> {
  if (imageWidth <= 0 || imageHeight <= 0 || userAdjustedQuickLookWindow) return;
  try {
    const win = await WebviewWindow.getByLabel(QUICK_LOOK_WINDOW_LABEL);
    if (!win) return;
    if (lastProgrammaticRect) {
      const currentRect = await readLogicalOuterRect(win);
      if (
        currentRect &&
        (Math.abs(currentRect.x - lastProgrammaticRect.x) > GEOMETRY_DRIFT_TOLERANCE_PX ||
          Math.abs(currentRect.y - lastProgrammaticRect.y) > GEOMETRY_DRIFT_TOLERANCE_PX ||
          Math.abs(currentRect.width - lastProgrammaticRect.width) > GEOMETRY_DRIFT_TOLERANCE_PX ||
          Math.abs(currentRect.height - lastProgrammaticRect.height) > GEOMETRY_DRIFT_TOLERANCE_PX)
      ) {
        userAdjustedQuickLookWindow = true;
        return;
      }
    }
    const monitor = await currentMonitor();
    const scale = monitor?.scaleFactor || 1;
    const monW = monitor ? monitor.size.width / scale : 1512;
    const monH = monitor ? monitor.size.height / scale : 982;
    const monX = monitor ? monitor.position.x / scale : 0;
    const monY = monitor ? monitor.position.y / scale : 0;

    const maxW = Math.min(2200, Math.round(monW * 0.88));
    const maxH = Math.min(1440, Math.round(monH * 0.88));
    const maxImgW = maxW;
    const maxImgH = Math.max(360, maxH - QUICK_LOOK_CHROME_HEIGHT);

    const fitScale = Math.min(maxImgW / imageWidth, maxImgH / imageHeight);
    const fitImgW = Math.round(imageWidth * fitScale);
    const fitImgH = Math.round(imageHeight * fitScale);

    const width = Math.min(maxW, Math.max(680, fitImgW));
    const height = Math.min(maxH, Math.max(480, fitImgH + QUICK_LOOK_CHROME_HEIGHT));
    const x = Math.round(monX + (monW - width) / 2);
    const y = Math.round(monY + (monH - height) / 2);

    await win.setSize(new LogicalSize(width, height));
    await win.setPosition(new LogicalPosition(x, y));
    lastProgrammaticRect = await readLogicalOuterRect(win);
  } catch {
    // Ignore resize errors
  }
}

export async function hideQuickLookWindow(openerWindowId?: string): Promise<void> {
  resetQuickLookWindowGeometryTracking();
  try {
    const win = await WebviewWindow.getByLabel(QUICK_LOOK_WINDOW_LABEL);
    if (!win) return;
    await emitTo(QUICK_LOOK_WINDOW_LABEL, QUICK_LOOK_EVENT_STATE, {
      openerWindowId: openerWindowId ?? "",
      entry: null,
      entries: [],
      autoAdvance: false,
    } satisfies QuickLookWindowStatePayload).catch(() => {});
    await win.hide();
    if (openerWindowId) {
      const opener = await WebviewWindow.getByLabel(openerWindowId);
      await opener?.setFocus().catch(() => {});
    }
  } catch {
    // Ignore hide errors
  }
}
