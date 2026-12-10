import assert from "node:assert/strict";
import test from "node:test";
import { filterRawEditorPaths, isRawPhotoExtension } from "../src/lib/rawEditor.ts";

test("isRawPhotoExtension recognizes common camera RAW formats", () => {
  assert.equal(isRawPhotoExtension("ARW"), true);
  assert.equal(isRawPhotoExtension(".cr3"), true);
  assert.equal(isRawPhotoExtension("dng"), true);
  assert.equal(isRawPhotoExtension("jpg"), false);
  assert.equal(isRawPhotoExtension(null), false);
});

test("filterRawEditorPaths returns only non-directory RAW file paths", () => {
  const paths = filterRawEditorPaths([
    { path: "/photos/DSC0001.ARW", extension: "ARW", is_dir: false },
    { path: "/photos/DSC0001.JPG", extension: "JPG", is_dir: false },
    { path: "/photos/raw.arw", extension: "arw", is_dir: true },
    { path: "/photos/L1000012.DNG", extension: "dng", is_dir: false },
  ]);
  assert.deepEqual(paths, ["/photos/DSC0001.ARW", "/photos/L1000012.DNG"]);
});
