import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  buildFileThumbnailUrl,
  loadHtmlImage,
  markFileThumbnailLoaded,
  waitForInteractiveThumbnailsIdle,
} from "@/lib/iconCache";
import { extractSharpnessRegionPixels } from "@/lib/sharpnessAnalysis";
import {
  computeSharpnessVerdictFromUrlOffThread,
  computeSharpnessVerdictOffThread,
} from "@/lib/sharpnessWorker";
import { IMAGE_EXTENSIONS } from "@/constants/fileTypes";
import type { FileEntry } from "@/types";

export type VisibleSharpness = "sharp" | "soft" | "unavailable";

const IMAGE_TYPES = new Set(IMAGE_EXTENSIONS.filter((type) => type !== "svg" && type !== "psd"));
const SOURCE_SIZE = 1024;
const SHARPNESS_CACHE_VERSION = 3;
const SHARPNESS_CONCURRENCY = 2;
const PUBLISH_INTERVAL_MS = 160;
const PUBLISH_BATCH_SIZE = 12;
const SQLITE_PERSIST_BATCH_SIZE = 16;
// Verdicts are tiny scalars; keep a whole large folder so scrolling back does
// not trigger another camera JPEG read for the same file.
const MAX_RESULTS = 5_000;
const results = new Map<string, VisibleSharpness>();
const latestVerdictByPath = new Map<string, VisibleSharpness>();
const sharpnessPathListeners = new Map<string, Set<() => void>>();
const sharpnessGlobalListeners = new Set<() => void>();
let sharpnessStoreVersion = 0;

function publishSharpnessUpdates(changedPaths: Iterable<string>) {
  let anyChanged = false;
  for (const path of changedPaths) {
    anyChanged = true;
    const bucket = sharpnessPathListeners.get(path);
    if (!bucket) continue;
    for (const listener of bucket) {
      listener();
    }
  }
  if (!anyChanged) return;
  sharpnessStoreVersion += 1;
  for (const listener of sharpnessGlobalListeners) {
    listener();
  }
}

function subscribeSharpnessPath(path: string, listener: () => void): () => void {
  let bucket = sharpnessPathListeners.get(path);
  if (!bucket) {
    bucket = new Set();
    sharpnessPathListeners.set(path, bucket);
  }
  bucket.add(listener);
  return () => {
    bucket?.delete(listener);
    if (bucket && bucket.size === 0) {
      sharpnessPathListeners.delete(path);
    }
  };
}

function subscribeSharpnessGlobal(listener: () => void): () => void {
  sharpnessGlobalListeners.add(listener);
  return () => {
    sharpnessGlobalListeners.delete(listener);
  };
}

const noopSubscribe = () => () => undefined;
const zeroSnapshot = () => 0;

export function getLatestSharpnessMap(): ReadonlyMap<string, VisibleSharpness> {
  return latestVerdictByPath;
}

/** Record a sharpness verdict computed externally (e.g. Quick Look) and notify subscribed cards. */
export function recordPhotoSharpnessVerdict(entry: FileEntry, verdict: VisibleSharpness): void {
  const key = keyFor(entry);
  results.delete(key);
  results.set(key, verdict);
  while (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
  const changed = latestVerdictByPath.get(entry.path) !== verdict;
  latestVerdictByPath.set(entry.path, verdict);
  if (verdict === "sharp" || verdict === "soft") {
    persistSharpnessBatch([
      {
        path: entry.path,
        modified: entry.modified ?? 0,
        fileSize: entry.size,
        verdict,
      },
    ]);
  }
  if (changed) {
    publishSharpnessUpdates([entry.path]);
  }
}

export function useSharpnessStoreVersion(enabled = true): number {
  return useSyncExternalStore(
    enabled ? subscribeSharpnessGlobal : noopSubscribe,
    enabled ? () => sharpnessStoreVersion : zeroSnapshot,
    enabled ? () => sharpnessStoreVersion : zeroSnapshot
  );
}

/** Per-path sharpness subscription so scanning a folder only re-renders the card whose verdict arrived. */
export function usePhotoSharpness(
  path: string | null | undefined,
  enabled = true
): VisibleSharpness | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled || !path) return () => undefined;
      return subscribeSharpnessPath(path, listener);
    },
    [enabled, path]
  );
  const getSnapshot = useCallback(
    () => (enabled && path ? latestVerdictByPath.get(path) : undefined),
    [enabled, path]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

interface PersistedSharpnessRecord {
  path: string;
  modified: number;
  fileSize: number;
  verdict: string;
}

function isPersistedVerdict(value: string): value is VisibleSharpness {
  return value === "sharp" || value === "soft" || value === "unavailable";
}

function persistSharpnessBatch(records: PersistedSharpnessRecord[]) {
  if (records.length === 0) return;
  void invoke("save_cached_photo_sharpness", {
    records,
    sharpnessVersion: SHARPNESS_CACHE_VERSION,
  }).catch(() => undefined);
}

function keyFor(entry: FileEntry) {
  return `${entry.path}\u0000${entry.modified ?? 0}\u0000${entry.size}`;
}

export function isSharpnessAnalyzable(entry: FileEntry) {
  return !entry.is_dir && IMAGE_TYPES.has((entry.extension ?? "").toLowerCase());
}

let workerUrlDecodeSupported =
  typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function";

async function measure(
  entry: FileEntry,
  signal: AbortSignal,
  lowPriority: boolean
): Promise<VisibleSharpness> {
  const url = buildFileThumbnailUrl(
    entry.path,
    entry.modified,
    entry.size,
    SOURCE_SIZE,
    true,
    false,
    lowPriority
  );

  // Prefer decoding + OffscreenCanvas pixel extraction inside the worker so
  // background folder scanning causes zero main-thread GPU->CPU readback jank.
  if (workerUrlDecodeSupported) {
    try {
      const isSharp = await computeSharpnessVerdictFromUrlOffThread(url, SOURCE_SIZE, signal);
      if (signal.aborted) return "unavailable";
      markFileThumbnailLoaded(entry.path, entry.modified, entry.size, SOURCE_SIZE, url);
      return isSharp ? "sharp" : "soft";
    } catch (error) {
      if (signal.aborted) return "unavailable";
      // If the WebView blocks custom scheme fetch() inside a Worker, fall back
      // cleanly to HTMLImageElement for this and future photos.
      if (error instanceof TypeError) {
        workerUrlDecodeSupported = false;
      }
    }
  }

  let image: HTMLImageElement;
  try {
    image = await loadHtmlImage(url, signal, 15_000);
  } catch {
    return "unavailable";
  }
  if (signal.aborted) return "unavailable";
  markFileThumbnailLoaded(entry.path, entry.modified, entry.size, SOURCE_SIZE, url);
  const region = extractSharpnessRegionPixels(
    image,
    { x: 0, y: 0, width: 1, height: 1 },
    SOURCE_SIZE
  );
  const isSharp = await computeSharpnessVerdictOffThread(
    region.pixels,
    region.width,
    region.height,
    signal
  );
  return isSharp ? "sharp" : "soft";
}

/**
 * Compact dual-lane FNV-1a signature over analyzable entries so large folders
 * (3,000+ photos) avoid allocating a ~300 KB concatenated string on every render.
 */
function computeAnalyzableEntriesSignature(entries: FileEntry[]): string {
  let count = 0;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!isSharpnessAnalyzable(entry)) continue;
    count += 1;
    const path = entry.path;
    for (let j = 0; j < path.length; j += 1) {
      const code = path.charCodeAt(j);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ (code + j), 0x85ebca6b);
    }
    const mod = entry.modified ?? 0;
    const size = entry.size;
    h1 = Math.imul(h1 ^ (mod & 0xffffffff), 0x01000193);
    h2 = Math.imul(h2 ^ (size & 0xffffffff), 0x85ebca6b);
  }
  return `${count}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

export function useVisibleSharpness(
  entries: FileEntry[],
  enabled: boolean,
  priorityPaths: string[] | MutableRefObject<string[]> = [],
  subscribeToMap = true
) {
  const signature = useMemo(() => computeAnalyzableEntriesSignature(entries), [entries]);
  const storeVersion = useSharpnessStoreVersion(enabled && subscribeToMap);
  const prioritySourceRef = useRef(priorityPaths);
  const entriesRef = useRef(entries);
  useEffect(() => {
    prioritySourceRef.current = priorityPaths;
  }, [priorityPaths]);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const currentEntries = entriesRef.current;
    const verdicts = new Map<string, VisibleSharpness>();
    const missingFromMemory: FileEntry[] = [];
    const hydratedPaths: string[] = [];
    for (const entry of currentEntries) {
      if (!isSharpnessAnalyzable(entry)) continue;
      const cached = results.get(keyFor(entry));
      if (cached) {
        verdicts.set(entry.path, cached);
        if (latestVerdictByPath.get(entry.path) !== cached) {
          latestVerdictByPath.set(entry.path, cached);
          hydratedPaths.push(entry.path);
        }
      } else {
        missingFromMemory.push(entry);
      }
    }
    if (hydratedPaths.length > 0) {
      publishSharpnessUpdates(hydratedPaths);
    }
    const pendingPersist: PersistedSharpnessRecord[] = [];
    const pendingPublishPaths = new Set<string>();
    let unpublishedCount = 0;
    let lastPublishedAt = performance.now();

    const flush = (immediate = false) => {
      if (unpublishedCount === 0 || controller.signal.aborted) return;
      unpublishedCount = 0;
      lastPublishedAt = performance.now();
      const changed = Array.from(pendingPublishPaths);
      pendingPublishPaths.clear();
      if (changed.length > 0) {
        if (immediate) {
          publishSharpnessUpdates(changed);
        } else {
          startTransition(() => {
            publishSharpnessUpdates(changed);
          });
        }
      }
    };
    const flushTimer = window.setInterval(() => {
      if (unpublishedCount > 0) {
        flush(false);
      }
    }, PUBLISH_INTERVAL_MS);

    const run = async () => {
      // Hydrate persisted sharpness verdicts from SQLite before decoding any
      // 1024px previews so revisits to large photo folders finish instantly.
      let pending = missingFromMemory;
      if (missingFromMemory.length > 0) {
        try {
          const rows = await invoke<PersistedSharpnessRecord[]>("get_cached_photo_sharpness", {
            items: missingFromMemory.map((entry) => ({
              path: entry.path,
              modified: entry.modified ?? 0,
              fileSize: entry.size,
            })),
            sharpnessVersion: SHARPNESS_CACHE_VERSION,
          });
          if (controller.signal.aborted) return;

          if (rows.length > 0) {
            const entryByPath = new Map(missingFromMemory.map((entry) => [entry.path, entry]));
            for (const row of rows) {
              if (!isPersistedVerdict(row.verdict)) continue;
              const entry = entryByPath.get(row.path);
              if (!entry) continue;
              const key = keyFor(entry);
              results.delete(key);
              results.set(key, row.verdict);
              while (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
              verdicts.set(entry.path, row.verdict);
              latestVerdictByPath.set(entry.path, row.verdict);
              pendingPublishPaths.add(entry.path);
              unpublishedCount += 1;
            }
            flush();
            pending = missingFromMemory.filter((entry) => !verdicts.has(entry.path));
          }
        } catch {
          // SQLite cache is best-effort; continue computing uncached items.
        }
      }

      if (controller.signal.aborted || pending.length === 0) return;

      // Brief yield so the initial viewport render commits before sharpness workers start.
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 80);
        controller.signal.addEventListener(
          "abort",
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      if (controller.signal.aborted) return;

      const pendingByPath = new Map(pending.map((entry) => [entry.path, entry]));
      let next = 0;

      const worker = async () => {
        while (!controller.signal.aborted) {
          let entry: FileEntry | undefined;
          let isViewportPriority = false;
          const activePriorityPaths = Array.isArray(prioritySourceRef.current)
            ? prioritySourceRef.current
            : prioritySourceRef.current.current;
          for (const path of activePriorityPaths) {
            entry = pendingByPath.get(path);
            if (entry) {
              isViewportPriority = true;
              break;
            }
          }
          while (!entry && next < pending.length) {
            const candidate = pending[next++];
            entry = pendingByPath.get(candidate.path);
          }
          if (!entry) break;
          pendingByPath.delete(entry.path);
          if (!isViewportPriority) {
            await waitForInteractiveThumbnailsIdle(controller.signal);
            if (controller.signal.aborted) return;
          }

          let verdict: VisibleSharpness;
          try {
            verdict = await measure(entry, controller.signal, !isViewportPriority);
          } catch {
            if (controller.signal.aborted) return;
            verdict = "unavailable";
          }
          if (controller.signal.aborted) return;
          const key = keyFor(entry);
          results.delete(key);
          results.set(key, verdict);
          while (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
          verdicts.set(entry.path, verdict);
          latestVerdictByPath.set(entry.path, verdict);
          pendingPublishPaths.add(entry.path);
          if (verdict === "sharp" || verdict === "soft") {
            pendingPersist.push({
              path: entry.path,
              modified: entry.modified ?? 0,
              fileSize: entry.size,
              verdict,
            });
            if (pendingPersist.length >= SQLITE_PERSIST_BATCH_SIZE) {
              persistSharpnessBatch(pendingPersist.splice(0, pendingPersist.length));
            }
          }
          unpublishedCount += 1;
          if (isViewportPriority || (unpublishedCount === 1 && verdicts.size === 1)) {
            flush(true);
          } else if (
            unpublishedCount >= PUBLISH_BATCH_SIZE ||
            performance.now() - lastPublishedAt >= PUBLISH_INTERVAL_MS
          ) {
            flush(false);
          }
        }
      };

      const workerCount = Math.min(SHARPNESS_CONCURRENCY, pending.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (pendingPersist.length > 0) {
        persistSharpnessBatch(pendingPersist.splice(0, pendingPersist.length));
      }
      flush();
    };
    void run();
    return () => {
      window.clearInterval(flushTimer);
      controller.abort();
      if (pendingPersist.length > 0) {
        persistSharpnessBatch(pendingPersist.splice(0, pendingPersist.length));
      }
    };
  }, [enabled, signature]);

  return useMemo(() => {
    void storeVersion;
    if (!enabled || !subscribeToMap) return new Map<string, VisibleSharpness>();
    const map = new Map<string, VisibleSharpness>();
    for (const entry of entries) {
      const cached = results.get(keyFor(entry));
      if (cached) map.set(entry.path, cached);
    }
    return map;
  }, [enabled, entries, storeVersion, subscribeToMap]);
}
