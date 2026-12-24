import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_FOLDER_FILTER,
  filterFolderEntries,
} from "../src/lib/folderFilter.ts";
import {
  expandPairedEntries,
  pairRawAndJpegEntries,
  planLinkedCompanionRenames,
} from "../src/lib/rawJpegPairing.ts";

const entries = [
  { name: "DSC0001.ARW", path: "/shoot/DSC0001.ARW", is_dir: false, extension: "ARW", tags: ["Green"] },
  { name: "DSC0001.JPG", path: "/shoot/DSC0001.JPG", is_dir: false, extension: "JPG", tags: ["Green"] },
  { name: "DSC0002.ARW", path: "/shoot/DSC0002.ARW", is_dir: false, extension: "ARW", tags: ["Red"] },
  { name: "solo.jpg", path: "/shoot/solo.jpg", is_dir: false, extension: "jpg", tags: [] },
  { name: "clip.mov", path: "/shoot/clip.mov", is_dir: false, extension: "mov", tags: [] },
  { name: "Selects", path: "/shoot/Selects", is_dir: true, extension: null, tags: [] },
];

test("pairRawAndJpegEntries collapses same-stem RAW+JPG and expands linked operations", () => {
  const paired = pairRawAndJpegEntries(entries);
  assert.equal(paired.pairCount, 1);
  assert.deepEqual(
    paired.entries.map((entry) => entry.name),
    ["DSC0001.ARW", "DSC0002.ARW", "solo.jpg", "clip.mov", "Selects"]
  );
  assert.equal(paired.companionsByPrimaryPath.get("/shoot/DSC0001.ARW")?.[0]?.name, "DSC0001.JPG");
  assert.equal(paired.badgesByPrimaryPath.get("/shoot/DSC0001.ARW"), "ARW+JPG");

  const expanded = expandPairedEntries([entries[0]], paired.companionsByPrimaryPath);
  assert.deepEqual(
    expanded.map((entry) => entry.name),
    ["DSC0001.ARW", "DSC0001.JPG"]
  );
});

test("pairRawAndJpegEntries groups ARW+JPG+HIF+.xmp sidecars with dynamic badges and supports per-group expand", () => {
  const mixed = [
    { name: "DSC0100.ARW", path: "/museum/DSC0100.ARW", is_dir: false, extension: "ARW" },
    { name: "DSC0100.JPG", path: "/museum/DSC0100.JPG", is_dir: false, extension: "JPG" },
    { name: "DSC0100.HIF", path: "/museum/DSC0100.HIF", is_dir: false, extension: "HIF" },
    { name: "DSC0100.xmp", path: "/museum/DSC0100.xmp", is_dir: false, extension: "xmp" },
    { name: "DSC0100.ARW.xmp", path: "/museum/DSC0100.ARW.xmp", is_dir: false, extension: "xmp" },
    { name: "DSC0101.HIF", path: "/museum/DSC0101.HIF", is_dir: false, extension: "HIF" },
    { name: "DSC0101.xmp", path: "/museum/DSC0101.xmp", is_dir: false, extension: "xmp" },
  ];

  const collapsed = pairRawAndJpegEntries(mixed);
  assert.equal(collapsed.pairCount, 2);
  assert.deepEqual(
    collapsed.entries.map((e) => e.name),
    ["DSC0100.ARW", "DSC0101.HIF"]
  );
  assert.equal(collapsed.badgesByPrimaryPath.get("/museum/DSC0100.ARW"), "ARW+JPG+HIF+XMP");
  assert.equal(collapsed.badgesByPrimaryPath.get("/museum/DSC0101.HIF"), "HIF+XMP");
  assert.equal(collapsed.companionsByPrimaryPath.get("/museum/DSC0100.ARW")?.length, 4);

  // Expanding DSC0100 reveals its companions inline for individual selection and pauses linked expansion for that group.
  const expanded = pairRawAndJpegEntries(mixed, {
    expandedPrimaryPaths: new Set(["/museum/DSC0100.ARW"]),
  });
  assert.deepEqual(
    expanded.entries.map((e) => e.name),
    [
      "DSC0100.ARW",
      "DSC0100.JPG",
      "DSC0100.HIF",
      "DSC0100.xmp",
      "DSC0100.ARW.xmp",
      "DSC0101.HIF",
    ]
  );
  assert.equal(expanded.companionsByPrimaryPath.has("/museum/DSC0100.ARW"), false);
  assert.equal(expanded.companionsByPrimaryPath.has("/museum/DSC0101.HIF"), true);
  assert.equal(expanded.expandedMemberPrimaryPath.get("/museum/DSC0100.HIF"), "/museum/DSC0100.ARW");
});

test("pairRawAndJpegEntries folds Sony 4/16-frame pixel shift and <1.5s focus-bracket bursts", () => {
  const baseTs = 1_700_000_000_000;
  // 4-frame Sony Pixel Shift sequence (1.8s cadence) with JPG + xmp companions
  const pixelShift = Array.from({ length: 4 }, (_, i) => {
    const id = `DSC020${i + 1}`;
    const ts = baseTs + i * 1800;
    return [
      { name: `${id}.ARW`, path: `/ps/${id}.ARW`, is_dir: false, extension: "ARW", created: ts },
      { name: `${id}.JPG`, path: `/ps/${id}.JPG`, is_dir: false, extension: "JPG", created: ts },
      { name: `${id}.xmp`, path: `/ps/${id}.xmp`, is_dir: false, extension: "xmp", created: ts },
    ];
  }).flat();

  // 3-frame focus bracket (< 1.5s cadence: 600ms apart) + 1 standalone shot 10s later
  const focusBracket = [
    { name: "DSC0301.ARW", path: "/ps/DSC0301.ARW", is_dir: false, extension: "ARW", created: baseTs + 30_000 },
    { name: "DSC0302.ARW", path: "/ps/DSC0302.ARW", is_dir: false, extension: "ARW", created: baseTs + 30_600 },
    { name: "DSC0303.ARW", path: "/ps/DSC0303.ARW", is_dir: false, extension: "ARW", created: baseTs + 31_200 },
    { name: "DSC0304.ARW", path: "/ps/DSC0304.ARW", is_dir: false, extension: "ARW", created: baseTs + 42_000 },
  ];

  const folded = pairRawAndJpegEntries([...pixelShift, ...focusBracket], {
    foldSequences: true,
  });

  assert.equal(folded.sequenceCount, 2);
  assert.deepEqual(
    folded.entries.map((e) => e.name),
    ["DSC0201.ARW", "DSC0301.ARW", "DSC0304.ARW"]
  );
  assert.equal(folded.badgesByPrimaryPath.get("/ps/DSC0201.ARW"), "PS 4F");
  assert.equal(folded.groupsByPrimaryPath.get("/ps/DSC0201.ARW")?.kind, "pixel_shift");
  assert.equal(folded.badgesByPrimaryPath.get("/ps/DSC0301.ARW"), "ARW ×3");
  assert.equal(folded.groupsByPrimaryPath.get("/ps/DSC0301.ARW")?.kind, "burst");

  // Deleting collapsed PS 4F card expands to all 12 files (4 ARW + 4 JPG + 4 xmp).
  const expandedDelete = expandPairedEntries([pixelShift[0]], folded.companionsByPrimaryPath);
  assert.equal(expandedDelete.length, 12);
});

test("planLinkedCompanionRenames syncs same-stem companions, double-ext sidecars, and sequence frames", () => {
  const primary = { name: "DSC0100.ARW", path: "/museum/DSC0100.ARW", is_dir: false, extension: "ARW" };
  const companions = [
    { name: "DSC0100.JPG", path: "/museum/DSC0100.JPG", is_dir: false, extension: "JPG" },
    { name: "DSC0100.HIF", path: "/museum/DSC0100.HIF", is_dir: false, extension: "HIF" },
    { name: "DSC0100.xmp", path: "/museum/DSC0100.xmp", is_dir: false, extension: "xmp" },
    { name: "DSC0100.ARW.xmp", path: "/museum/DSC0100.ARW.xmp", is_dir: false, extension: "xmp" },
    { name: "DSC0101.ARW", path: "/museum/DSC0101.ARW", is_dir: false, extension: "ARW" },
    { name: "DSC0101.xmp", path: "/museum/DSC0101.xmp", is_dir: false, extension: "xmp" },
  ];

  const plans = planLinkedCompanionRenames(primary, "青铜鼎.ARW", companions);
  assert.deepEqual(plans, [
    { path: "/museum/DSC0100.JPG", newName: "青铜鼎.JPG" },
    { path: "/museum/DSC0100.HIF", newName: "青铜鼎.HIF" },
    { path: "/museum/DSC0100.xmp", newName: "青铜鼎.xmp" },
    { path: "/museum/DSC0100.ARW.xmp", newName: "青铜鼎.ARW.xmp" },
    { path: "/museum/DSC0101.ARW", newName: "青铜鼎_02.ARW" },
    { path: "/museum/DSC0101.xmp", newName: "青铜鼎_02.xmp" },
  ]);
});

test("culling 500 ARW+JPG+.xmp groups leaves zero orphan companions or sidecars", () => {
  const bulk = [];
  for (let i = 1; i <= 500; i += 1) {
    const stem = `DSC${String(i).padStart(4, "0")}`;
    bulk.push(
      { name: `${stem}.ARW`, path: `/bulk/${stem}.ARW`, is_dir: false, extension: "ARW" },
      { name: `${stem}.JPG`, path: `/bulk/${stem}.JPG`, is_dir: false, extension: "JPG" },
      { name: `${stem}.xmp`, path: `/bulk/${stem}.xmp`, is_dir: false, extension: "xmp" }
    );
  }
  const paired = pairRawAndJpegEntries(bulk);
  assert.equal(paired.pairCount, 500);
  assert.equal(paired.entries.length, 500);

  const deleted = expandPairedEntries(paired.entries, paired.companionsByPrimaryPath);
  assert.equal(deleted.length, 1500);
  const deletedPaths = new Set(deleted.map((e) => e.path));
  const leftovers = bulk.filter((e) => !deletedPaths.has(e.path));
  assert.equal(leftovers.length, 0);
});

test("filterFolderEntries combines keyword, format, sharpness, and Finder tag filters", () => {
  const sharpness = new Map([
    ["/shoot/DSC0001.ARW", "sharp"],
    ["/shoot/DSC0002.ARW", "soft"],
  ]);

  assert.deepEqual(
    filterFolderEntries(entries, { ...DEFAULT_FOLDER_FILTER, format: "raw" }, sharpness).map(
      (e) => e.name
    ),
    ["DSC0001.ARW", "DSC0002.ARW"]
  );

  assert.deepEqual(
    filterFolderEntries(entries, { ...DEFAULT_FOLDER_FILTER, sharpness: "soft" }, sharpness).map(
      (e) => e.name
    ),
    ["DSC0002.ARW"]
  );

  assert.deepEqual(
    filterFolderEntries(
      entries,
      { ...DEFAULT_FOLDER_FILTER, tagId: "Green", format: "raw" },
      sharpness
    ).map((e) => e.name),
    ["DSC0001.ARW"]
  );
});
