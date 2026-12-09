import assert from "node:assert/strict";
import test from "node:test";
import {
  getPreviewZoomFactor,
  shouldUpgradeNativePreview,
  snapThumbnailSize,
} from "../src/lib/quickLookPreview.ts";

test("snapThumbnailSize snaps up to next step or caps at max step", () => {
  const steps = [128, 256, 512, 1024];
  assert.equal(snapThumbnailSize(100, steps), 128);
  assert.equal(snapThumbnailSize(256, steps), 256);
  assert.equal(snapThumbnailSize(300, steps), 512);
  assert.equal(snapThumbnailSize(2048, steps), 1024);
});

test("getPreviewZoomFactor clamps zoom between 1 and 4", () => {
  assert.equal(getPreviewZoomFactor(0.5), 1);
  assert.equal(getPreviewZoomFactor(2.25), 2.25);
  assert.equal(getPreviewZoomFactor(6), 4);
});

test("shouldUpgradeNativePreview upgrades only when threshold >= 1.2x", () => {
  assert.equal(shouldUpgradeNativePreview(0, 512), true);
  assert.equal(shouldUpgradeNativePreview(1000, 900), false);
  assert.equal(shouldUpgradeNativePreview(1000, 1100), false);
  assert.equal(shouldUpgradeNativePreview(1000, 1200), true);
});
