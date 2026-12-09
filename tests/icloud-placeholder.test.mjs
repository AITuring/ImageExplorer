import assert from "node:assert/strict";
import test from "node:test";
import {
  extractIcloudPlaceholderDisplayName,
  isIcloudPlaceholderName,
} from "../src/lib/icloudPlaceholder.ts";

test("isIcloudPlaceholderName identifies .icloud placeholder files", () => {
  assert.equal(isIcloudPlaceholderName(".IMG_1024.ARW.icloud"), true);
  assert.equal(isIcloudPlaceholderName(".icloud"), false);
  assert.equal(isIcloudPlaceholderName("IMG_1024.ARW"), false);
  assert.equal(isIcloudPlaceholderName("notes.icloud"), false);
});

test("extractIcloudPlaceholderDisplayName strips leading dot and .icloud suffix", () => {
  assert.equal(extractIcloudPlaceholderDisplayName(".IMG_1024.ARW.icloud"), "IMG_1024.ARW");
  assert.equal(extractIcloudPlaceholderDisplayName("IMG_1024.ARW"), "IMG_1024.ARW");
});
