export type StitchMode = "homography" | "translation" | "cylindrical";
export type StitchBitDepth = 8 | 16;
export type StitchOutputFormat = "auto-psd" | "psd" | "psb" | "tiff";
export type StitchStage =
  | "queued"
  | "loading"
  | "features"
  | "aligning"
  | "blending"
  | "writing"
  | "completed"
  | "failed"
  | "cancelled";

export interface StitchJobRequest {
  inputPaths: string[];
  outputPath: string;
  mode?: StitchMode;
  bitDepth?: StitchBitDepth;
  outputFormat?: StitchOutputFormat;
  /** Optional explicit path to the stitch-cli executable */
  cliPath?: string;
}

export interface StitchProgressEvent {
  jobId?: string;
  stage: StitchStage;
  /** Normalized progress in 0..100 */
  percent: number;
  message: string;
  outputPath?: string;
  error?: string;
}

const STITCHABLE_EXTENSIONS = new Set([
  "tif",
  "tiff",
  "png",
  "jpg",
  "jpeg",
  "arw",
  "dng",
  "cr2",
  "cr3",
  "nef",
  "raf",
  "orf",
  "rw2",
  "hif",
  "heif",
  "psd",
  "psb",
]);

const KNOWN_STAGES = new Set<StitchStage>([
  "queued",
  "loading",
  "features",
  "aligning",
  "blending",
  "writing",
  "completed",
  "failed",
  "cancelled",
]);

function getExtension(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function filterStitchablePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!STITCHABLE_EXTENSIONS.has(getExtension(trimmed))) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function suggestStitchOutputPath(
  inputPaths: readonly string[],
  options?: { preferPsb?: boolean; suffix?: string }
): string {
  const filtered = filterStitchablePaths(inputPaths);
  const first = filtered[0] ?? "";
  if (!first) return "";

  const sepIdx = Math.max(first.lastIndexOf("/"), first.lastIndexOf("\\"));
  const dir = sepIdx >= 0 ? first.slice(0, sepIdx) : ".";
  const sep = sepIdx >= 0 ? first[sepIdx] : "/";
  const base = sepIdx >= 0 ? first.slice(sepIdx + 1) : first;
  const stem = base.replace(/\.[^.]+$/, "");

  // Strip trailing numeric sequence index like _01 / -001 when possible.
  const cleanedStem = stem.replace(/[_-]\d{1,4}$/, "") || stem;
  const suffix = options?.suffix ?? "_aligned";
  const ext = options?.preferPsb ? "psb" : "psd";
  return `${dir}${sep}${cleanedStem}${suffix}.${ext}`;
}

/**
 * Builds the exact CLI arguments for `stitch-cli` per ROADMAP_2027.md section 3.2:
 * stitch-cli --mode homography --bit-depth 16 --output-format auto-psd
 *            --output "<path>" --progress-json img_01.tif img_02.tif img_03.tif
 */
export function buildStitchCliArgs(request: StitchJobRequest): string[] {
  const inputs = filterStitchablePaths(request.inputPaths);
  if (inputs.length < 2) {
    throw new Error("At least 2 stitchable image frames are required.");
  }
  const outputPath = request.outputPath.trim();
  if (!outputPath) {
    throw new Error("Output path is required.");
  }

  const mode = request.mode ?? "homography";
  const bitDepth = request.bitDepth ?? 16;
  const outputFormat = request.outputFormat ?? "auto-psd";

  return [
    "--mode",
    mode,
    "--bit-depth",
    String(bitDepth),
    "--output-format",
    outputFormat,
    "--output",
    outputPath,
    "--progress-json",
    ...inputs,
  ];
}

function clampPercent(value: unknown): number {
  const num = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.min(100, Math.max(0, Math.round(num)));
}

/**
 * Parses a single NDJSON line emitted by `stitch-cli --progress-json`.
 * Returns null for blank lines or non-JSON diagnostic log lines.
 */
export function parseStitchProgressLine(line: string): StitchProgressEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(trimmed);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    parsed = raw as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawStage = typeof parsed.stage === "string" ? parsed.stage.toLowerCase() : "";
  const stage: StitchStage = KNOWN_STAGES.has(rawStage as StitchStage)
    ? (rawStage as StitchStage)
    : "aligning";

  const event: StitchProgressEvent = {
    stage,
    percent: stage === "completed" ? 100 : clampPercent(parsed.percent ?? parsed.progress),
    message: typeof parsed.message === "string" ? parsed.message : stage,
  };

  if (typeof parsed.job_id === "string") {
    event.jobId = parsed.job_id;
  }
  if (typeof parsed.output_path === "string") {
    event.outputPath = parsed.output_path;
  } else if (typeof parsed.output === "string") {
    event.outputPath = parsed.output;
  }
  if (typeof parsed.error === "string") {
    event.error = parsed.error;
  }

  return event;
}
