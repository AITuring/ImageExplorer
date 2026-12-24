import assert from "node:assert/strict";
import test from "node:test";
import { executeGalleryDraftPush } from "../src/lib/galleryDraftPush.ts";
import { EMPTY_GALLERY_XMP_METADATA } from "../src/lib/galleryXmp.ts";

function createInMemoryQueue() {
  const batches = new Map();
  return {
    async createOrResumeBatch(seed) {
      const existing = batches.get(seed.batchId);
      if (existing) return structuredClone(existing);
      const now = Date.now();
      const created = {
        batchId: seed.batchId,
        action: seed.action,
        artifactId: seed.artifactId,
        targetBaseUrl: seed.targetBaseUrl,
        status: "pending",
        draftResponseJson: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
        items: seed.items.map((item) => ({
          batchId: seed.batchId,
          position: item.position,
          filePath: item.filePath,
          fileName: item.fileName,
          contentType: item.contentType,
          status: "pending",
          r2ObjectKey: null,
          publicUrl: null,
          xmpJson: item.xmpJson,
          lastError: null,
          updatedAt: now,
        })),
      };
      batches.set(seed.batchId, created);
      return structuredClone(created);
    },
    async getBatch(batchId) {
      const found = batches.get(batchId);
      return found ? structuredClone(found) : null;
    },
    async markItemUploaded(batchId, position, r2ObjectKey, publicUrl) {
      const batch = batches.get(batchId);
      if (!batch) return;
      const item = batch.items.find((i) => i.position === position);
      if (item) {
        item.status = "uploaded";
        item.r2ObjectKey = r2ObjectKey;
        item.publicUrl = publicUrl;
        item.lastError = null;
      }
      batch.status = "uploading";
    },
    async markItemFailed(batchId, position, errorMessage) {
      const batch = batches.get(batchId);
      if (!batch) return;
      const item = batch.items.find((i) => i.position === position);
      if (item) {
        item.status = "failed";
        item.lastError = errorMessage;
      }
      batch.status = "failed";
      batch.lastError = errorMessage;
    },
    async markBatchStatus(batchId, status, draftResponseJson, lastError) {
      const batch = batches.get(batchId);
      if (!batch) return;
      batch.status = status;
      if (draftResponseJson !== null) batch.draftResponseJson = draftResponseJson;
      batch.lastError = lastError;
    },
  };
}

test("executeGalleryDraftPush resumes interrupted R2 upload reusing batch_id and skipping uploaded photos", async () => {
  const queue = createInMemoryQueue();
  const uploadedFiles = [];
  let failSecondOnce = true;
  let submittedBody = null;

  const mockFetch = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/admin/uploads/presign")) {
      const body = JSON.parse(String(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            upload_url: `https://r2.upload/${body.batch_id}/${body.filename}`,
            object_key: `staging/${body.batch_id}/${body.filename}`,
            public_url: `https://cdn.gallery.aituring.xyz/staging/${body.batch_id}/${body.filename}`,
          };
        },
      };
    }
    if (target.startsWith("https://r2.upload/")) {
      const fileName = target.split("/").pop();
      if (fileName === "02.jpg" && failSecondOnce) {
        failSecondOnce = false;
        return { ok: false, status: 503, async json() { return {}; } };
      }
      uploadedFiles.push(fileName);
      return { ok: true, status: 200, async json() { return {}; } };
    }
    if (target.includes("/api/admin/drafts/")) {
      submittedBody = JSON.parse(String(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return { draft_id: "draft-101", status: "pending_review" };
        },
      };
    }
    throw new Error(`Unexpected URL: ${target}`);
  };

  const photos = ["01.jpg", "02.jpg", "03.jpg"].map((fileName) => ({
    filePath: `/exports/${fileName}`,
    fileName,
    xmp: {
      ...EMPTY_GALLERY_XMP_METADATA,
      artifactName: "错金银铜犀尊",
      era: "西汉",
      artifactType: "青铜器",
      collectionMuseum: "中国国家博物馆",
      captureMuseum: null,
      dateTimeOriginal: "2026-10-05",
      editMethod: "PixelShift",
    },
  }));

  const fixedBatchId = "11111111-2222-4333-8444-555555555555";

  // Attempt 1: 01.jpg uploads, 02.jpg fails with 503
  await assert.rejects(
    () =>
      executeGalleryDraftPush({
        photos,
        queue,
        fetchImpl: mockFetch,
        generateBatchId: () => fixedBatchId,
        readFileBytes: async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" }),
      }),
    /R2 upload failed \(503\)/
  );
  assert.deepEqual(uploadedFiles, ["01.jpg"]);

  // Attempt 2: resume same batchId -> skips 01.jpg, uploads only 02.jpg & 03.jpg, submits in original order
  const result = await executeGalleryDraftPush({
    resumeBatchId: fixedBatchId,
    queue,
    fetchImpl: mockFetch,
    readFileBytes: async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" }),
  });

  assert.equal(result.batchId, fixedBatchId);
  assert.equal(result.action, "create_artifact_draft");
  assert.equal(result.skippedCount, 1);
  assert.equal(result.uploadedCount, 2);
  assert.deepEqual(uploadedFiles, ["01.jpg", "02.jpg", "03.jpg"]);
  assert.equal(submittedBody.batch_id, fixedBatchId);
  assert.deepEqual(
    submittedBody.items[0].photos.map((p) => p.filename),
    ["01.jpg", "02.jpg", "03.jpg"]
  );
  assert.equal(submittedBody.items[0].photos[0].capture_museum_name, undefined);
  assert.equal(submittedBody.items[0].photos[0].capture_date, "2026-10-05");
});

test("executeGalleryDraftPush routes to update_artifact_draft when mg:ArtifactId is present", async () => {
  const queue = createInMemoryQueue();
  let submittedUrl = "";
  const mockFetch = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/admin/uploads/presign")) {
      const body = JSON.parse(String(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            upload_url: `https://r2.upload/${body.filename}`,
            object_key: `staging/${body.filename}`,
            public_url: `https://cdn.gallery.aituring.xyz/staging/${body.filename}`,
          };
        },
      };
    }
    if (target.startsWith("https://r2.upload/")) {
      return { ok: true, status: 200, async json() { return {}; } };
    }
    submittedUrl = target;
    return {
      ok: true,
      status: 200,
      async json() {
        return { draft_id: "draft-update-175" };
      },
    };
  };

  const result = await executeGalleryDraftPush({
    photos: [
      {
        filePath: "/exports/extra.jpg",
        fileName: "extra.jpg",
        xmp: {
          ...EMPTY_GALLERY_XMP_METADATA,
          artifactId: "175",
          captureMuseum: "上海博物馆",
          editMethod: "FocusStack",
        },
      },
    ],
    queue,
    fetchImpl: mockFetch,
    generateBatchId: () => "22222222-3333-4444-8555-666666666666",
    readFileBytes: async () => ({ bytes: new Uint8Array([9, 8]), contentType: "image/jpeg" }),
  });

  assert.equal(result.action, "update_artifact_draft");
  assert.ok(submittedUrl.endsWith("/api/admin/drafts/update_artifact_draft"));
});
