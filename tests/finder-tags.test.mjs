import assert from "node:assert/strict";
import test from "node:test";
import {
  FINDER_TAG_PRESETS,
  MUSEUM_WORKFLOW_TAG_PRESETS,
  getFinderTagColor,
  getFinderTagDisplayLabel,
  hasFinderTag,
  matchFinderTagPreset,
  matchMuseumWorkflowRole,
} from "../src/lib/finderTags.ts";

test("Finder tag matching resolves English, Chinese, and custom tags consistently", () => {
  assert.equal(FINDER_TAG_PRESETS.length, 7);
  assert.equal(matchFinderTagPreset("Red")?.id, "Red");
  assert.equal(matchFinderTagPreset("红色")?.id, "Red");
  assert.equal(getFinderTagColor("蓝色"), getFinderTagColor("Blue"));
  assert.equal(getFinderTagColor("CustomTag"), "#8e8e93");

  assert.equal(hasFinderTag(["红色", "Project"], "Red"), true);
  assert.equal(hasFinderTag(["Blue"], "Red"), false);
  assert.equal(hasFinderTag(["Project"], "project"), true);
  assert.equal(hasFinderTag(undefined, "Red"), false);
});

test("Museum workflow presets map Red/Yellow/Green Finder tags to retouching roles", () => {
  assert.deepEqual(
    MUSEUM_WORKFLOW_TAG_PRESETS.map((p) => [p.id, p.workflowRole]),
    [
      ["Red", "reject"],
      ["Yellow", "needs_retouch"],
      ["Green", "archive_ready"],
    ]
  );

  assert.equal(matchMuseumWorkflowRole(["红色"]), "reject");
  assert.equal(matchMuseumWorkflowRole(["Yellow"]), "needs_retouch");
  assert.equal(matchMuseumWorkflowRole(["绿色", "Blue"]), "archive_ready");
  assert.equal(matchMuseumWorkflowRole(["Blue"]), null);

  const dict = {
    "tags.red": "红色",
    "tags.museum_red": "废片",
    "tags.yellow": "黄色",
    "tags.museum_yellow": "待拼接/去反光",
    "tags.green": "绿色",
    "tags.museum_green": "可入库成品",
    "tags.blue": "蓝色",
  };
  const t = (key) => dict[key] ?? key;

  assert.equal(getFinderTagDisplayLabel(matchFinderTagPreset("Red"), t), "红色 · 废片");
  assert.equal(
    getFinderTagDisplayLabel(matchFinderTagPreset("Yellow"), t),
    "黄色 · 待拼接/去反光"
  );
  assert.equal(getFinderTagDisplayLabel(matchFinderTagPreset("Green"), t), "绿色 · 可入库成品");
  assert.equal(getFinderTagDisplayLabel(matchFinderTagPreset("Blue"), t), "蓝色");
});
