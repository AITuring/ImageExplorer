import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  expandPairedEntries,
  pairRawAndJpegEntries,
  planLinkedCompanionRenames,
} from "../src/lib/rawJpegPairing.ts";

function makeTempSandbox(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `imageexplorer-${prefix}-`));
}

function readDirEntries(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((dirent) => {
      const fullPath = path.join(dir, dirent.name);
      const stat = fs.statSync(fullPath);
      const dot = dirent.name.lastIndexOf(".");
      return {
        name: dirent.name,
        path: fullPath,
        is_dir: dirent.isDirectory(),
        extension: !dirent.isDirectory() && dot > 0 ? dirent.name.slice(dot + 1) : null,
        modified: Math.floor(stat.mtimeMs / 1000),
        created: Math.floor(stat.birthtimeMs / 1000),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

test("sandbox integration: linked move, rename, undo, and redo keep ARW+JPG+HIF+.xmp synchronized", () => {
  const root = makeTempSandbox("linked-ops");
  try {
    const inbox = path.join(root, "inbox");
    const archive = path.join(root, "archive");
    fs.mkdirSync(inbox);
    fs.mkdirSync(archive);

    const files = ["DSC0001.ARW", "DSC0001.JPG", "DSC0001.HIF", "DSC0001.xmp"];
    for (const file of files) {
      fs.writeFileSync(path.join(inbox, file), `payload:${file}`);
    }

    // 1. Pair and verify collapsed primary card + badge
    const initial = pairRawAndJpegEntries(readDirEntries(inbox));
    assert.equal(initial.pairCount, 1);
    assert.equal(initial.entries.length, 1);
    assert.equal(initial.badgesByPrimaryPath.get(path.join(inbox, "DSC0001.ARW")), "ARW+HIF+JPG+XMP");

    // 2. Linked rename on disk (primary + planned companions)
    const primary = initial.entries[0];
    const companions = initial.companionsByPrimaryPath.get(primary.path) ?? [];
    const renamePlans = planLinkedCompanionRenames(primary, "青铜爵.ARW", companions);
    const executedRenames = [
      { from: primary.path, to: path.join(inbox, "青铜爵.ARW") },
      ...renamePlans.map((plan) => ({ from: plan.path, to: path.join(inbox, plan.newName) })),
    ];
    for (const op of executedRenames) {
      fs.renameSync(op.from, op.to);
    }

    assert.deepEqual(
      fs.readdirSync(inbox).sort(),
      ["青铜爵.ARW", "青铜爵.HIF", "青铜爵.JPG", "青铜爵.xmp"]
    );

    // 3. Undo rename -> Redo rename
    for (const op of [...executedRenames].reverse()) {
      fs.renameSync(op.to, op.from);
    }
    assert.deepEqual(fs.readdirSync(inbox).sort(), [...files].sort());

    for (const op of executedRenames) {
      fs.renameSync(op.from, op.to);
    }
    assert.deepEqual(
      fs.readdirSync(inbox).sort(),
      ["青铜爵.ARW", "青铜爵.HIF", "青铜爵.JPG", "青铜爵.xmp"]
    );

    // 4. Linked move to archive folder -> zero files left in inbox
    const afterRename = pairRawAndJpegEntries(readDirEntries(inbox));
    const moveTargets = expandPairedEntries(afterRename.entries, afterRename.companionsByPrimaryPath);
    assert.equal(moveTargets.length, 4);
    for (const entry of moveTargets) {
      fs.renameSync(entry.path, path.join(archive, entry.name));
    }

    assert.deepEqual(fs.readdirSync(inbox), []);
    assert.deepEqual(
      fs.readdirSync(archive).sort(),
      ["青铜爵.ARW", "青铜爵.HIF", "青铜爵.JPG", "青铜爵.xmp"]
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sandbox integration: linked batch delete of 100 ARW+JPG+.xmp groups leaves zero orphans on disk", () => {
  const root = makeTempSandbox("linked-delete");
  try {
    for (let i = 1; i <= 100; i += 1) {
      const stem = `DSC${String(i).padStart(4, "0")}`;
      fs.writeFileSync(path.join(root, `${stem}.ARW`), "raw");
      fs.writeFileSync(path.join(root, `${stem}.JPG`), "jpg");
      fs.writeFileSync(path.join(root, `${stem}.xmp`), "xmp");
    }

    const paired = pairRawAndJpegEntries(readDirEntries(root));
    assert.equal(paired.pairCount, 100);
    assert.equal(paired.entries.length, 100);

    const toDelete = expandPairedEntries(paired.entries, paired.companionsByPrimaryPath);
    assert.equal(toDelete.length, 300);
    for (const entry of toDelete) {
      fs.unlinkSync(entry.path);
    }

    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
