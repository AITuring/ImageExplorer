import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStitchCliArgs,
  filterStitchablePaths,
  parseStitchProgressLine,
  suggestStitchOutputPath,
} from "../src/lib/stitchBridge.ts";

test("buildStitchCliArgs matches ROADMAP 3.2 CLI bridge protocol exactly", () => {
  const args = buildStitchCliArgs({
    inputPaths: ["img_01.tif", "img_02.tif", "img_03.tif"],
    outputPath: "/path/to/exhibition/长卷_aligned.psb",
    mode: "homography",
    bitDepth: 16,
    outputFormat: "auto-psd",
  });

  assert.deepEqual(args, [
    "--mode",
    "homography",
    "--bit-depth",
    "16",
    "--output-format",
    "auto-psd",
    "--output",
    "/path/to/exhibition/长卷_aligned.psb",
    "--progress-json",
    "img_01.tif",
    "img_02.tif",
    "img_03.tif",
  ]);
});

test("filterStitchablePaths and suggestStitchOutputPath normalize multi-frame sequences", () => {
  const filtered = filterStitchablePaths([
    "/exhibition/长卷_01.tif",
    "/exhibition/notes.txt",
    "/exhibition/长卷_02.tif",
    "/exhibition/长卷_01.tif",
  ]);
  assert.deepEqual(filtered, ["/exhibition/长卷_01.tif", "/exhibition/长卷_02.tif"]);

  assert.equal(
    suggestStitchOutputPath(filtered, { preferPsb: true }),
    "/exhibition/长卷_aligned.psb"
  );
  assert.equal(
    suggestStitchOutputPath(filtered, { preferPsb: false }),
    "/exhibition/长卷_aligned.psd"
  );
});

test("parseStitchProgressLine parses NDJSON events, clamps percent, and ignores plain logs", () => {
  assert.equal(parseStitchProgressLine("[DEBUG] RANSAC inliers=412"), null);
  assert.equal(parseStitchProgressLine(""), null);

  const blending = parseStitchProgressLine(
    JSON.stringify({
      stage: "blending",
      percent: 140.4,
      message: "Block Gain Compensation",
      output_path: "/exhibition/长卷_aligned.psb",
    })
  );
  assert.deepEqual(blending, {
    stage: "blending",
    percent: 100,
    message: "Block Gain Compensation",
    outputPath: "/exhibition/长卷_aligned.psb",
  });

  const done = parseStitchProgressLine(
    JSON.stringify({ stage: "completed", progress: 98, message: "Saved PSB" })
  );
  assert.equal(done.stage, "completed");
  assert.equal(done.percent, 100);
});
