import { invoke } from "@tauri-apps/api/core";
import type { FileEntry } from "@/types";

export interface PhotoMetadata {
  width: number | null;
  height: number | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  iso: string | null;
  shutterSpeed: string | null;
  aperture: string | null;
  focalLength: string | null;
  capturedAt: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface PhotoMetadataSummary {
  dimensions: string | null;
  exposure: string[];
  camera: string[];
}

// Bump version when orientation/dimension extraction changes so stale SQLite rows auto-refresh.
const METADATA_CACHE_VERSION = 2;
const metadataCache = new Map<string, PhotoMetadata | null>();
const MAX_METADATA_CACHE_ENTRIES = 4000;
const metadataSubscribers = new Map<string, Set<(metadata: PhotoMetadata | null) => void>>();

interface CachedPhotoMetadataRecord {
  path: string;
  modified: number;
  fileSize: number;
  metadataJson: string;
}

const pendingMetadataWrites = new Map<string, CachedPhotoMetadataRecord>();
let metadataWriteTimer: ReturnType<typeof setTimeout> | null = null;
const METADATA_WRITE_DEBOUNCE_MS = 300;
const METADATA_WRITE_FLUSH_THRESHOLD = 24;

function flushMetadataWrites() {
  if (metadataWriteTimer !== null) {
    clearTimeout(metadataWriteTimer);
    metadataWriteTimer = null;
  }
  if (pendingMetadataWrites.size === 0) return;
  const records = Array.from(pendingMetadataWrites.values());
  pendingMetadataWrites.clear();
  void invoke("save_cached_photo_metadata", {
    records,
    metadataVersion: METADATA_CACHE_VERSION,
  }).catch(() => undefined);
}

function queueMetadataPersist(
  entry: { path: string; modified: number | null; size: number },
  metadata: PhotoMetadata | null
) {
  if (!metadata) return;
  const key = `${entry.path}:${entry.modified ?? 0}:${entry.size}`;
  pendingMetadataWrites.set(key, {
    path: entry.path,
    modified: entry.modified ?? 0,
    fileSize: entry.size,
    metadataJson: JSON.stringify(metadata),
  });
  if (pendingMetadataWrites.size >= METADATA_WRITE_FLUSH_THRESHOLD) {
    flushMetadataWrites();
    return;
  }
  if (metadataWriteTimer === null) {
    metadataWriteTimer = setTimeout(flushMetadataWrites, METADATA_WRITE_DEBOUNCE_MS);
  }
}

const anyMetadataSubscribers = new Set<() => void>();
let anyMetadataNotifyTimer: ReturnType<typeof setTimeout> | null = null;
const ANY_METADATA_NOTIFY_THROTTLE_MS = 240;

function scheduleAnyMetadataNotify() {
  if (anyMetadataSubscribers.size === 0 || anyMetadataNotifyTimer !== null) return;
  // Batch rapid per-card EXIF arrivals so large folders (3,000+ photos) do not
  // trigger dozens of synchronous whole-folder filter/sort passes per second.
  anyMetadataNotifyTimer = setTimeout(() => {
    anyMetadataNotifyTimer = null;
    for (const listener of anyMetadataSubscribers) {
      listener();
    }
  }, ANY_METADATA_NOTIFY_THROTTLE_MS);
}

function notifyMetadataSubscribers(key: string, metadata: PhotoMetadata | null) {
  scheduleAnyMetadataNotify();
  const listeners = metadataSubscribers.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(metadata);
  }
}

export function subscribeAnyPhotoMetadataUpdate(listener: () => void): () => void {
  anyMetadataSubscribers.add(listener);
  return () => {
    anyMetadataSubscribers.delete(listener);
  };
}

export function subscribePhotoMetadataCache(
  key: string,
  listener: (metadata: PhotoMetadata | null) => void
): () => void {
  let bucket = metadataSubscribers.get(key);
  if (!bucket) {
    bucket = new Set();
    metadataSubscribers.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    const current = metadataSubscribers.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      metadataSubscribers.delete(key);
    }
  };
}

/**
 * Batch-hydrate EXIF photo metadata from SQLite for all photos in a directory
 * so repeated folder visits render shooting parameters immediately without
 * per-file ImageIO/ExifTool IPC calls.
 */
export async function hydratePhotoMetadataCache(entries: FileEntry[]): Promise<void> {
  const missing: Array<{ path: string; modified: number; fileSize: number }> = [];
  for (const entry of entries) {
    if (entry.is_dir || !entry.extension || entry.name.startsWith("._")) continue;
    const key = getPhotoMetadataKey(entry);
    if (metadataCache.has(key)) continue;
    missing.push({
      path: entry.path,
      modified: entry.modified ?? 0,
      fileSize: entry.size,
    });
  }
  if (missing.length === 0) return;

  try {
    const cachedRecords = await invoke<CachedPhotoMetadataRecord[]>("get_cached_photo_metadata", {
      items: missing,
      metadataVersion: METADATA_CACHE_VERSION,
    });
    for (const record of cachedRecords) {
      try {
        const parsed = JSON.parse(record.metadataJson) as PhotoMetadata;
        const key = `${record.path}:${record.modified}:${record.fileSize}`;
        cacheMetadata(key, parsed);
        notifyMetadataSubscribers(key, parsed);
      } catch {
        // Ignore malformed JSON rows.
      }
    }
  } catch {
    // SQLite cache is best-effort; individual loads still fall back to read_image_metadata.
  }
}

interface PendingMetadataLoad {
  promise: Promise<PhotoMetadata | null>;
  cacheKey: string;
  path: string;
  modified: number | null;
  size: number;
  consumers: Set<symbol>;
  started: boolean;
  settled: boolean;
  resolve: (metadata: PhotoMetadata | null) => void;
  cancelQueued: () => void;
}

const pendingMetadata = new Map<string, PendingMetadataLoad>();
const metadataQueue: PendingMetadataLoad[] = [];
const METADATA_BATCH_SIZE = 12;
const MAX_CONCURRENT_METADATA_BATCHES = 2;
const METADATA_BATCH_COALESCE_MS = 16;
let activeMetadataBatches = 0;
let metadataPumpTimer: ReturnType<typeof setTimeout> | null = null;

function cacheMetadata(key: string, metadata: PhotoMetadata | null) {
  metadataCache.delete(key);
  metadataCache.set(key, metadata);
  while (metadataCache.size > MAX_METADATA_CACHE_ENTRIES) {
    const oldest = metadataCache.keys().next().value as string | undefined;
    if (!oldest) break;
    metadataCache.delete(oldest);
  }
}

export function getPhotoMetadataKey(entry: FileEntry) {
  return `${entry.path}:${entry.modified ?? 0}:${entry.size}`;
}

export function getCachedPhotoMetadata(entry: FileEntry): PhotoMetadata | null | undefined {
  return metadataCache.get(getPhotoMetadataKey(entry));
}

export function invalidatePhotoMetadataCache(paths?: string[]) {
  if (!paths || paths.length === 0) {
    metadataCache.clear();
    scheduleAnyMetadataNotify();
    return;
  }
  const prefixes = paths.map((p) => `${p}:`);
  for (const key of Array.from(metadataCache.keys())) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      metadataCache.delete(key);
    }
  }
  scheduleAnyMetadataNotify();
}

function finishMetadataItem(pending: PendingMetadataLoad, metadata: PhotoMetadata | null) {
  cacheMetadata(pending.cacheKey, metadata);
  queueMetadataPersist(
    { path: pending.path, modified: pending.modified, size: pending.size },
    metadata
  );
  notifyMetadataSubscribers(pending.cacheKey, metadata);
  pending.resolve(metadata);
  pending.settled = true;
  pendingMetadata.delete(pending.cacheKey);
}

function scheduleMetadataPump() {
  if (metadataQueue.length >= METADATA_BATCH_SIZE) {
    if (metadataPumpTimer !== null) {
      clearTimeout(metadataPumpTimer);
      metadataPumpTimer = null;
    }
    pumpMetadataQueue();
    return;
  }
  if (metadataPumpTimer !== null) return;
  metadataPumpTimer = setTimeout(() => {
    metadataPumpTimer = null;
    pumpMetadataQueue();
  }, METADATA_BATCH_COALESCE_MS);
}

function pumpMetadataQueue() {
  while (activeMetadataBatches < MAX_CONCURRENT_METADATA_BATCHES && metadataQueue.length > 0) {
    const batch: PendingMetadataLoad[] = [];
    while (batch.length < METADATA_BATCH_SIZE && metadataQueue.length > 0) {
      const next = metadataQueue.shift();
      if (!next || next.settled) continue;
      next.started = true;
      batch.push(next);
    }
    if (batch.length === 0) return;

    activeMetadataBatches += 1;
    const paths = batch.map((item) => item.path);
    const request = invoke<[string, PhotoMetadata | null][]>("read_image_metadata_batch", {
      paths,
    })
      .then((results) => {
        const byPath = new Map<string, PhotoMetadata | null>(results);
        for (const item of batch) {
          finishMetadataItem(item, byPath.get(item.path) ?? null);
        }
      })
      .catch(async () => {
        // Fallback to single-file IPC if batch command is unavailable in a mocked/older runtime.
        await Promise.all(
          batch.map((item) =>
            invoke<PhotoMetadata | null>("read_image_metadata", { path: item.path })
              .catch((error) => {
                console.warn("Failed to read image metadata", error);
                return null;
              })
              .then((metadata) => {
                finishMetadataItem(item, metadata);
              })
          )
        );
      })
      .finally(() => {
        activeMetadataBatches = Math.max(0, activeMetadataBatches - 1);
        pumpMetadataQueue();
      });

    void request;
  }
}

function subscribeToMetadataLoad(
  pending: PendingMetadataLoad,
  signal?: AbortSignal
): Promise<PhotoMetadata | null> {
  const consumer = Symbol("photo-metadata-consumer");
  pending.consumers.add(consumer);

  return new Promise((resolve) => {
    let finished = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", handleAbort);
      pending.consumers.delete(consumer);
    };

    const finish = (value: PhotoMetadata | null) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(value);
    };

    const handleAbort = () => {
      finish(null);
      if (pending.consumers.size === 0) pending.cancelQueued();
    };

    if (signal?.aborted) {
      handleAbort();
      return;
    }

    signal?.addEventListener("abort", handleAbort, { once: true });
    pending.promise.then(finish, () => finish(null));
  });
}

export function loadPhotoMetadata(
  entry: FileEntry,
  signal?: AbortSignal
): Promise<PhotoMetadata | null> {
  if (signal?.aborted) return Promise.resolve(null);

  const cacheKey = getPhotoMetadataKey(entry);
  const cached = metadataCache.get(cacheKey);
  if (cached !== undefined) return Promise.resolve(cached);

  const existing = pendingMetadata.get(cacheKey);
  if (existing) return subscribeToMetadataLoad(existing, signal);

  let resolvePending!: (metadata: PhotoMetadata | null) => void;
  const pending: PendingMetadataLoad = {
    promise: new Promise<PhotoMetadata | null>((resolve) => {
      resolvePending = resolve;
    }),
    cacheKey,
    path: entry.path,
    modified: entry.modified,
    size: entry.size,
    consumers: new Set<symbol>(),
    started: false,
    settled: false,
    resolve: (metadata) => resolvePending(metadata),
    cancelQueued: () => undefined,
  };

  pending.cancelQueued = () => {
    if (pending.started || pending.settled) return;
    const queueIndex = metadataQueue.indexOf(pending);
    if (queueIndex >= 0) metadataQueue.splice(queueIndex, 1);
    pending.settled = true;
    pendingMetadata.delete(cacheKey);
    pending.resolve(null);
    pumpMetadataQueue();
  };

  pendingMetadata.set(cacheKey, pending);
  metadataQueue.push(pending);
  scheduleMetadataPump();
  return subscribeToMetadataLoad(pending, signal);
}

function firstNumber(value: string | null) {
  if (!value) return null;
  const match = value.match(/[-+]?\d*\.?\d+/);
  return match ? Number(match[0]) : null;
}

export function formatAperture(value: string | null) {
  const number = firstNumber(value);
  return number !== null && Number.isFinite(number) ? `f/${Number(number.toFixed(1))}` : null;
}

export function formatFocalLength(value: string | null) {
  const number = firstNumber(value);
  return number !== null && Number.isFinite(number) ? `${Number(number.toFixed(1))}mm` : null;
}

export function formatShutterSpeed(value: string | null) {
  if (!value) return null;
  if (value.includes("/")) return value;
  const number = firstNumber(value);
  if (number === null || !Number.isFinite(number) || number <= 0) return null;
  if (number < 1) return `1/${Math.max(1, Math.round(1 / number))}`;
  return `${number}s`;
}

export function getPhotoMetadataSummary(
  metadata: PhotoMetadata | null | undefined
): PhotoMetadataSummary | null {
  if (!metadata) return null;

  const exposureLine = [
    metadata.iso ? `ISO ${firstNumber(metadata.iso) ?? metadata.iso}` : null,
    formatAperture(metadata.aperture),
    formatShutterSpeed(metadata.shutterSpeed),
    formatFocalLength(metadata.focalLength),
  ].filter(Boolean) as string[];
  const dimensionLine =
    metadata.width && metadata.height ? `${metadata.width} × ${metadata.height}` : null;
  return {
    dimensions: dimensionLine,
    exposure: exposureLine,
    camera: [metadata.model || metadata.make, metadata.lens].filter(Boolean) as string[],
  };
}
