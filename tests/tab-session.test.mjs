import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_FOLDER_VIEW_PREFS,
  MAX_PERSISTED_TABS,
  normalizeFolderPrefPath,
  parseTabSession,
  serializeTabSession,
  updateFolderViewPrefs,
} from "../src/lib/tabSession.ts";

test("serializeTabSession and parseTabSession round-trip active index and filter invalid entries", () => {
  const tabs = [
    { id: "t1", path: "/Users/me/Desktop", history: [], historyIndex: 0, title: "Desktop" },
    { id: "t2", path: "/Users/me/Pictures", history: [], historyIndex: 0, title: "Pictures" },
    { id: "t3", path: "/Users/me/Downloads", history: [], historyIndex: 0, title: "Downloads" },
  ];

  const serialized = serializeTabSession(tabs, "t2");
  assert.deepEqual(serialized, {
    paths: ["/Users/me/Desktop", "/Users/me/Pictures", "/Users/me/Downloads"],
    activeIndex: 1,
  });

  const parsed = parseTabSession(JSON.stringify(serialized));
  assert.deepEqual(parsed, serialized);

  assert.equal(parseTabSession("not-json"), null);
  assert.equal(parseTabSession(JSON.stringify({ paths: [] })), null);
  assert.deepEqual(parseTabSession(JSON.stringify({ paths: ["/tmp"], activeIndex: 99 })), {
    paths: ["/tmp"],
    activeIndex: 0,
  });
});

test("serializeTabSession caps persisted tabs at MAX_PERSISTED_TABS", () => {
  const tabs = Array.from({ length: MAX_PERSISTED_TABS + 5 }, (_, idx) => ({
    id: `t${idx}`,
    path: `/dir/${idx}`,
    history: [],
    historyIndex: 0,
    title: `${idx}`,
  }));
  const serialized = serializeTabSession(tabs, `t${MAX_PERSISTED_TABS + 2}`);
  assert.equal(serialized?.paths.length, MAX_PERSISTED_TABS);
  assert.equal(serialized?.activeIndex, 0);
});

test("folder view preferences normalize trailing slashes, ignore smart folders, and cap LRU size", () => {
  assert.equal(normalizeFolderPrefPath("/Users/me/Photos///"), "/Users/me/Photos");
  assert.equal(normalizeFolderPrefPath("/"), "/");
  assert.equal(normalizeFolderPrefPath("smart://tag:Red"), null);

  let prefs = {};
  prefs = updateFolderViewPrefs(prefs, "/Users/me/Photos/", "gallery");
  assert.equal(prefs["/Users/me/Photos"], "gallery");

  const unchanged = updateFolderViewPrefs(prefs, "smart://images", "icon");
  assert.deepEqual(unchanged, prefs);

  for (let i = 0; i < MAX_FOLDER_VIEW_PREFS + 25; i += 1) {
    prefs = updateFolderViewPrefs(prefs, `/folder/${i}`, "icon");
  }
  assert.equal(Object.keys(prefs).length, MAX_FOLDER_VIEW_PREFS);
  assert.equal(prefs["/folder/0"], undefined);
  assert.equal(prefs[`/folder/${MAX_FOLDER_VIEW_PREFS + 24}`], "icon");
});
