import { invoke } from "@tauri-apps/api/core";
import {
  EMPTY_GALLERY_XMP_METADATA,
  mapGalleryXmpToDraftPayload,
  validateGalleryXmp,
  type GalleryDraftMappingResult,
  type GalleryXmpMetadata,
} from "./galleryXmp.ts";

export const DEFAULT_GALLERY_BASE_URL = "https://gallery.aituring.xyz";

export interface GalleryDraftBatchItemRecord {
  batchId: string;
  position: number;
  filePath: string;
  fileName: string;
  contentType: string;
  status: "pending" | "uploaded" | "failed" | string;
  r2ObjectKey: string | null;
  publicUrl: string | null;
  xmpJson: string;
  lastError: string | null;
  updatedAt: number;
}

export interface GalleryDraftBatchRecord {
  batchId: string;
  action: "create_artifact_draft" | "update_artifact_draft" | string;
  artifactId: string | null;
  targetBaseUrl: string;
  status: "pending" | "uploading" | "submitted" | "failed" | string;
  draftResponseJson: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  items: GalleryDraftBatchItemRecord[];
}

export interface NewGalleryDraftBatchItem {
  position: number;
  filePath: string;
  fileName: string;
  contentType: string;
  xmpJson: string;
}

export interface NewGalleryDraftBatch {
  batchId: string;
  action: "create_artifact_draft" | "update_artifact_draft";
  artifactId: string | null;
  targetBaseUrl: string;
  items: NewGalleryDraftBatchItem[];
}

export interface UploadFilePayload {
  bytesBase64: string;
  sizeBytes: number;
  contentType: string;
  fileName: string;
}

export interface PresignResponse {
  upload_url: string;
  object_key: string;
  public_url: string;
  headers?: Record<string, string>;
}

export interface GalleryDraftQueueAdapter {
  createOrResumeBatch(batch: NewGalleryDraftBatch): Promise<GalleryDraftBatchRecord>;
  getBatch(batchId: string): Promise<GalleryDraftBatchRecord | null>;
  markItemUploaded(
    batchId: string,
    position: number,
    r2ObjectKey: string,
    publicUrl: string
  ): Promise<void>;
  markItemFailed(batchId: string, position: number, errorMessage: string): Promise<void>;
  markBatchStatus(
    batchId: string,
    status: "pending" | "uploading" | "submitted" | "failed",
    draftResponseJson: string | null,
    lastError: string | null
  ): Promise<void>;
}

export interface GalleryDraftPushPhotoInput {
  filePath: string;
  fileName: string;
  contentType?: string;
  xmp: GalleryXmpMetadata;
}

export interface GalleryDraftPushProgress {
  batchId: string;
  completed: number;
  skipped: number;
  total: number;
  currentFileName?: string;
}

export interface ExecuteGalleryDraftPushOptions {
  baseUrl?: string;
  authToken?: string;
  /** Pass an existing batchId to resume an interrupted upload idempotently. */
  resumeBatchId?: string;
  /** Required when starting a new batch (omitted when resuming). */
  photos?: GalleryDraftPushPhotoInput[];
  queue?: GalleryDraftQueueAdapter;
  readFileBytes?: (filePath: string) => Promise<{ bytes: Uint8Array; contentType: string }>;
  fetchImpl?: typeof fetch;
  generateBatchId?: () => string;
  onProgress?: (progress: GalleryDraftPushProgress) => void;
}

export interface GalleryDraftPushResult {
  batchId: string;
  action: "create_artifact_draft" | "update_artifact_draft";
  uploadedCount: number;
  skippedCount: number;
  draftResponse: unknown;
}

export function inferImageContentType(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "heic":
      return "image/heic";
    case "heif":
    case "hif":
      return "image/heif";
    case "tif":
    case "tiff":
      return "image/tiff";
    default:
      return "application/octet-stream";
  }
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const tauriGalleryDraftQueue: GalleryDraftQueueAdapter = {
  createOrResumeBatch: (batch) =>
    invoke<GalleryDraftBatchRecord>("create_gallery_draft_batch", { batch }),
  getBatch: (batchId) =>
    invoke<GalleryDraftBatchRecord | null>("get_gallery_draft_batch", { batchId }),
  markItemUploaded: (batchId, position, r2ObjectKey, publicUrl) =>
    invoke<void>("mark_gallery_draft_item_uploaded", {
      batchId,
      position,
      r2ObjectKey,
      publicUrl,
    }),
  markItemFailed: (batchId, position, errorMessage) =>
    invoke<void>("mark_gallery_draft_item_failed", { batchId, position, errorMessage }),
  markBatchStatus: (batchId, status, draftResponseJson, lastError) =>
    invoke<void>("mark_gallery_draft_batch_status", {
      batchId,
      status,
      draftResponseJson,
      lastError,
    }),
};

export async function listRecentGalleryDraftBatches(
  limit = 20
): Promise<GalleryDraftBatchRecord[]> {
  return invoke<GalleryDraftBatchRecord[]>("list_gallery_draft_batches", { limit });
}

async function defaultReadFileBytes(
  filePath: string
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const payload = await invoke<UploadFilePayload>("read_upload_file_base64", { path: filePath });
  return {
    bytes: decodeBase64ToBytes(payload.bytesBase64),
    contentType: payload.contentType,
  };
}

function buildCombinedDraftBody(
  batch: GalleryDraftBatchRecord,
  uploadedByPosition: Map<number, { r2ObjectKey: string; publicUrl: string }>
) {
  const sortedItems = [...batch.items].sort((a, b) => a.position - b.position);
  let primaryMapping: GalleryDraftMappingResult | null = null;

  const photos = sortedItems.map((item) => {
    const parsedXmp = {
      ...EMPTY_GALLERY_XMP_METADATA,
      ...(JSON.parse(item.xmpJson || "{}") as Partial<GalleryXmpMetadata>),
    };
    const mapped = mapGalleryXmpToDraftPayload(parsedXmp);
    if (!primaryMapping) primaryMapping = mapped;
    const uploaded = uploadedByPosition.get(item.position);
    return {
      position: item.position,
      filename: item.fileName,
      url: uploaded?.publicUrl ?? item.publicUrl,
      r2_object_key: uploaded?.r2ObjectKey ?? item.r2ObjectKey,
      ...mapped.photo,
    };
  });

  const itemPayload: Record<string, unknown> = {
    photos,
  };
  if (primaryMapping) {
    const m: GalleryDraftMappingResult = primaryMapping;
    if (m.artifact_id) itemPayload.artifact_id = m.artifact_id;
    if (m.name) itemPayload.name = m.name;
    if (m.era) itemPayload.era = m.era;
    if (m.type) itemPayload.type = m.type;
    if (m.museum_name) itemPayload.museum_name = m.museum_name;
    if (m.Place_of_Excavation) itemPayload.Place_of_Excavation = m.Place_of_Excavation;
    if (m.tags) itemPayload.tags = m.tags;
    if (m.sources) itemPayload.sources = m.sources;
    if (m.specs) itemPayload.specs = m.specs;
  }

  return {
    batch_id: batch.batchId,
    items: [itemPayload],
  };
}

/**
 * Push finalized photos to Cloudflare R2 via `POST /api/admin/uploads/presign`
 * and submit a My Gallery draft (`create_artifact_draft` or `update_artifact_draft`).
 *
 * Persists a fixed UUID `batch_id` and per-photo upload status in local SQLite.
 * On retry (`resumeBatchId`), reuses the original `batch_id` and photo order
 * while skipping photos already uploaded to R2.
 */
export async function executeGalleryDraftPush(
  options: ExecuteGalleryDraftPushOptions
): Promise<GalleryDraftPushResult> {
  const queue = options.queue ?? tauriGalleryDraftQueue;
  const readFileBytes = options.readFileBytes ?? defaultReadFileBytes;
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = (options.baseUrl ?? DEFAULT_GALLERY_BASE_URL).replace(/\/+$/, "");

  let batch: GalleryDraftBatchRecord;
  if (options.resumeBatchId) {
    const existing = await queue.getBatch(options.resumeBatchId);
    if (!existing) {
      throw new Error(`Draft batch not found: ${options.resumeBatchId}`);
    }
    batch = existing;
  } else {
    const photos = options.photos ?? [];
    if (photos.length === 0) {
      throw new Error("At least one photo is required to push a gallery draft");
    }
    for (const photo of photos) {
      const errors = validateGalleryXmp(photo.xmp);
      if (errors.length > 0) {
        throw new Error(`Invalid XMP for ${photo.fileName}: ${errors[0]}`);
      }
    }

    const firstMapped = mapGalleryXmpToDraftPayload(photos[0].xmp);
    const batchId = options.generateBatchId ? options.generateBatchId() : crypto.randomUUID();
    batch = await queue.createOrResumeBatch({
      batchId,
      action: firstMapped.action,
      artifactId: firstMapped.artifact_id ?? null,
      targetBaseUrl: baseUrl,
      items: photos.map((photo, index) => ({
        position: index,
        filePath: photo.filePath,
        fileName: photo.fileName,
        contentType: photo.contentType ?? inferImageContentType(photo.fileName),
        xmpJson: JSON.stringify(photo.xmp),
      })),
    });
  }

  const effectiveBaseUrl = batch.targetBaseUrl.replace(/\/+$/, "");
  const authHeaders: Record<string, string> = options.authToken
    ? { Authorization: `Bearer ${options.authToken}` }
    : {};

  const orderedItems = [...batch.items].sort((a, b) => a.position - b.position);
  const uploadedByPosition = new Map<number, { r2ObjectKey: string; publicUrl: string }>();
  let uploadedCount = 0;
  let skippedCount = 0;

  for (const item of orderedItems) {
    if (item.status === "uploaded" && item.publicUrl && item.r2ObjectKey) {
      uploadedByPosition.set(item.position, {
        r2ObjectKey: item.r2ObjectKey,
        publicUrl: item.publicUrl,
      });
      skippedCount += 1;
      options.onProgress?.({
        batchId: batch.batchId,
        completed: uploadedCount + skippedCount,
        skipped: skippedCount,
        total: orderedItems.length,
        currentFileName: item.fileName,
      });
      continue;
    }

    try {
      const { bytes, contentType } = await readFileBytes(item.filePath);
      const effectiveContentType = item.contentType || contentType;

      const presignRes = await fetchImpl(`${effectiveBaseUrl}/api/admin/uploads/presign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({
          batch_id: batch.batchId,
          position: item.position,
          filename: item.fileName,
          content_type: effectiveContentType,
          size_bytes: bytes.byteLength,
        }),
      });
      if (!presignRes.ok) {
        throw new Error(`Presign failed (${presignRes.status})`);
      }
      const presign = (await presignRes.json()) as PresignResponse;

      const putRes = await fetchImpl(presign.upload_url, {
        method: "PUT",
        headers: {
          "Content-Type": effectiveContentType,
          ...(presign.headers ?? {}),
        },
        body: bytes as BodyInit,
      });
      if (!putRes.ok) {
        throw new Error(`R2 upload failed (${putRes.status})`);
      }

      await queue.markItemUploaded(
        batch.batchId,
        item.position,
        presign.object_key,
        presign.public_url
      );
      uploadedByPosition.set(item.position, {
        r2ObjectKey: presign.object_key,
        publicUrl: presign.public_url,
      });
      uploadedCount += 1;
      options.onProgress?.({
        batchId: batch.batchId,
        completed: uploadedCount + skippedCount,
        skipped: skippedCount,
        total: orderedItems.length,
        currentFileName: item.fileName,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await queue.markItemFailed(batch.batchId, item.position, message);
      throw error;
    }
  }

  const action =
    batch.action === "update_artifact_draft" ? "update_artifact_draft" : "create_artifact_draft";
  const draftBody = buildCombinedDraftBody(batch, uploadedByPosition);

  const draftRes = await fetchImpl(`${effectiveBaseUrl}/api/admin/drafts/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify(draftBody),
  });
  if (!draftRes.ok) {
    const message = `Draft submission failed (${draftRes.status})`;
    await queue.markBatchStatus(batch.batchId, "failed", null, message);
    throw new Error(message);
  }

  const draftResponse = await draftRes.json();
  await queue.markBatchStatus(batch.batchId, "submitted", JSON.stringify(draftResponse), null);

  return {
    batchId: batch.batchId,
    action,
    uploadedCount,
    skippedCount,
    draftResponse,
  };
}
