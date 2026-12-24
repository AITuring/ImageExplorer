import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_GALLERY_XMP_METADATA,
  GALLERY_ARTIFACT_TYPES,
  GALLERY_XMP_NAMESPACE,
  mapGalleryXmpToDraftPayload,
  validateGalleryXmp,
} from "../src/lib/galleryXmp.ts";

test("galleryXmp exposes canonical namespace and 17 artifact types", () => {
  assert.equal(GALLERY_XMP_NAMESPACE, "https://gallery.aituring.xyz/ns/1.0/");
  assert.equal(GALLERY_ARTIFACT_TYPES.length, 17);
});

test("mapGalleryXmpToDraftPayload never infers capture_museum from collection_museum and downgrades date-only values", () => {
  const draft = mapGalleryXmpToDraftPayload({
    ...EMPTY_GALLERY_XMP_METADATA,
    artifactName: "错金银云纹铜犀尊",
    era: "西汉",
    artifactType: "青铜器",
    collectionMuseum: "中国国家博物馆",
    excavationPlace: "陕西兴平豆马村",
    captureMuseum: null,
    dateTimeOriginal: "2026-10-05",
    editMethod: "PixelShift",
    tags: ["西汉", "错金银"],
    specsDimensions: "高34.1cm",
    sources: ["https://www.chnmuseum.cn/zp/1"],
  });

  assert.equal(draft.action, "create_artifact_draft");
  assert.equal(draft.museum_name, "中国国家博物馆");
  assert.equal(draft.Place_of_Excavation, "陕西兴平豆马村");
  assert.equal(draft.photo.capture_museum_name, undefined);
  assert.equal(draft.photo.capture_date, "2026-10-05");
  assert.equal(draft.photo.captured_at, undefined);
  assert.equal(draft.photo.edit_method, "PixelShift");
  assert.deepEqual(draft.specs, { dimensions: "高34.1cm" });
});

test("mapGalleryXmpToDraftPayload routes to update_artifact_draft when artifactId is set and preserves full datetime", () => {
  const draft = mapGalleryXmpToDraftPayload({
    ...EMPTY_GALLERY_XMP_METADATA,
    artifactId: "175",
    captureMuseum: "上海博物馆",
    archiveExhibitionId: "exh-99",
    dateTimeOriginal: "2026:10:05 14:22:10",
    editMethod: "FocusStack",
  });

  assert.equal(draft.action, "update_artifact_draft");
  assert.equal(draft.artifact_id, "175");
  assert.equal(draft.photo.capture_museum_name, "上海博物馆");
  assert.equal(draft.photo.exhibition_id, "exh-99");
  assert.equal(draft.photo.captured_at, "2026-10-05 14:22:10");
  assert.equal(draft.photo.capture_date, undefined);
});

test("validateGalleryXmp enforces tag/source caps, URL scheme, edit_method, and date format", () => {
  assert.equal(validateGalleryXmp(EMPTY_GALLERY_XMP_METADATA).length, 0);

  const tooManyTags = {
    ...EMPTY_GALLERY_XMP_METADATA,
    tags: Array.from({ length: 51 }, (_, i) => `t${i}`),
  };
  assert.ok(validateGalleryXmp(tooManyTags).some((e) => e.includes("50")));

  const tooManySources = {
    ...EMPTY_GALLERY_XMP_METADATA,
    sources: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`),
  };
  assert.ok(validateGalleryXmp(tooManySources).some((e) => e.includes("10")));

  const badFields = {
    ...EMPTY_GALLERY_XMP_METADATA,
    editMethod: "UnknownMethod",
    dateTimeOriginal: "2026/10/05",
    sources: ["ftp://example.com/a"],
  };
  assert.equal(validateGalleryXmp(badFields).length, 3);
});
