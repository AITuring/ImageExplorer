import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSpotlightSmartPath,
  createSmartFolderItem,
  normalizeSmartFolders,
} from "../src/lib/smartFolders.ts";

test("buildSpotlightSmartPath serializes query, kind, scope, and content flags", () => {
  const path = buildSpotlightSmartPath({
    query: "  bronze vessel ",
    kind: "documents",
    scope: "/Users/test/Documents",
    content: true,
  });

  assert.equal(
    path,
    'smart://spotlight:{"query":"bronze vessel","content":true,"kind":"documents","scope":"/Users/test/Documents"}'
  );
});

test("normalizeSmartFolders filters invalid entries and deduplicates by id", () => {
  const normalized = normalizeSmartFolders([
    { id: "a", name: "PDFs", query: "invoice", kind: "documents", content: true },
    { id: "a", name: "Duplicate", query: "dup", content: true },
    { id: "b", name: "Empty Query", query: "   ", content: true },
    { id: "c", name: "Only Images", query: "", kind: "images", content: false },
    null,
  ]);

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].id, "a");
  assert.equal(normalized[1].id, "c");
  assert.equal(normalized[1].kind, "images");
  assert.equal(normalized[1].content, false);
});

test("createSmartFolderItem validates non-empty name and query or kind", () => {
  assert.equal(createSmartFolderItem({ id: "1", name: "  ", query: "test" }), null);
  assert.equal(createSmartFolderItem({ id: "2", name: "Empty", query: "  ", kind: "all" }), null);

  const created = createSmartFolderItem({
    id: "3",
    name: "RAW Notes",
    query: "Sony",
    kind: "documents",
  });
  assert.deepEqual(created, {
    id: "3",
    name: "RAW Notes",
    query: "Sony",
    kind: "documents",
    scope: undefined,
    content: true,
  });
});
