export interface PairableFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  extension?: string | null;
  modified?: number | null;
  created?: number | null;
}

export type PhotoGroupKind = "pair" | "pixel_shift" | "burst";

export interface PhotoGroupInfo<T extends PairableFileEntry> {
  primaryPath: string;
  kind: PhotoGroupKind;
  badge: string;
  frameCount: number;
  companions: T[];
  isExpanded: boolean;
}

export interface PairAndFoldOptions<T extends PairableFileEntry> {
  /** Also fold Sony Pixel Shift (4/16 frames) and burst/focus-bracket (<1.5s) sequences. */
  foldSequences?: boolean;
  /** Primary paths whose groups are currently expanded for individual selection. */
  expandedPrimaryPaths?: ReadonlySet<string>;
  /** Optional capture timestamp resolver (milliseconds since Unix epoch). */
  getCapturedTimestampMs?: (entry: T) => number | null | undefined;
  /** Maximum consecutive shot interval (ms) for burst/focus-bracket folding. Default: 1500ms. */
  burstThresholdMs?: number;
  /** Maximum consecutive shot interval (ms) for Sony 4/16-frame pixel-shift detection. Default: 2500ms. */
  pixelShiftMaxIntervalMs?: number;
}

export interface RawJpegPairingResult<T extends PairableFileEntry> {
  entries: T[];
  /**
   * Collapsed groups only: maps visible primary path -> hidden companions/frames
   * so delete/move/copy/tag/rename stay synchronized while collapsed, and operate
   * individually when a group is expanded.
   */
  companionsByPrimaryPath: Map<string, T[]>;
  /** All detected groups (both collapsed and expanded) keyed by primary path. */
  groupsByPrimaryPath: Map<string, PhotoGroupInfo<T>>;
  /** Badge label for every group primary (both collapsed and expanded). */
  badgesByPrimaryPath: Map<string, string>;
  /** For expanded groups, maps each revealed member path -> its primary path. */
  expandedMemberPrimaryPath: Map<string, string>;
  /** Number of same-stem RAW+JPG/HIF/XMP pairs detected. */
  pairCount: number;
  /** Number of folded pixel-shift or burst/focus-bracket sequences detected. */
  sequenceCount: number;
}

export interface PlannedCompanionRename {
  path: string;
  newName: string;
}

const RAW_PAIR_EXTENSIONS = new Set([
  "arw",
  "arq",
  "cr2",
  "cr3",
  "nef",
  "nrw",
  "raf",
  "orf",
  "rw2",
  "pef",
  "srw",
  "dcr",
  "kdc",
  "3fr",
  "iiq",
  "x3f",
  "dng",
]);

const COMPANION_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "hif", "heic", "heif"]);
const SIDECAR_EXTENSIONS = new Set(["xmp", "acr"]);
const SONY_PIXEL_SHIFT_FRAME_COUNTS = new Set([4, 16]);
const DEFAULT_BURST_THRESHOLD_MS = 1500;
const DEFAULT_PIXEL_SHIFT_MAX_INTERVAL_MS = 2500;

function getExtension(entry: PairableFileEntry): string {
  if (entry.extension) return entry.extension.toLowerCase();
  const dot = entry.name.lastIndexOf(".");
  return dot > 0 ? entry.name.slice(dot + 1).toLowerCase() : "";
}

function getRawExtensionCase(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

function getParentDir(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "/";
}

/**
 * Resolve the base stem of a file, supporting both `DSC0001.xmp` and
 * Lightroom/Darktable double-extension sidecars like `DSC0001.ARW.xmp`.
 */
function getBaseStem(name: string, ext: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const stem = name.slice(0, dot);
  if (SIDECAR_EXTENSIONS.has(ext)) {
    const innerDot = stem.lastIndexOf(".");
    if (innerDot > 0) {
      const innerExt = stem.slice(innerDot + 1).toLowerCase();
      if (RAW_PAIR_EXTENSIONS.has(innerExt) || COMPANION_IMAGE_EXTENSIONS.has(innerExt)) {
        return stem.slice(0, innerDot);
      }
    }
  }
  return stem;
}

function getStemKey(entry: PairableFileEntry): string | null {
  if (entry.is_dir || entry.name.startsWith("._")) return null;
  const ext = getExtension(entry);
  const stem = getBaseStem(entry.name, ext);
  if (!stem) return null;
  return `${getParentDir(entry.path)}\0${stem.toLowerCase()}`;
}

function normalizeBadgeExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case "jpeg":
      return "JPG";
    default:
      return ext.toUpperCase();
  }
}

export function formatPairBadge<T extends PairableFileEntry>(
  primary: T,
  companions: readonly T[]
): string {
  const labels: string[] = [];
  const seen = new Set<string>();
  const push = (ext: string) => {
    const label = normalizeBadgeExt(ext);
    if (!label || seen.has(label)) return;
    seen.add(label);
    labels.push(label);
  };

  push(getExtension(primary));

  // Show companion image formats before sidecars (e.g. ARW+JPG+XMP, ARW+HIF+XMP).
  for (const companion of companions) {
    const ext = getExtension(companion);
    if (COMPANION_IMAGE_EXTENSIONS.has(ext) || RAW_PAIR_EXTENSIONS.has(ext)) {
      push(ext);
    }
  }
  for (const companion of companions) {
    const ext = getExtension(companion);
    if (SIDECAR_EXTENSIONS.has(ext)) {
      push(ext);
    }
  }

  return labels.join("+");
}

function normalizeTimestampMs(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? value * 1000 : value;
}

function resolveEntryTimestampMs<T extends PairableFileEntry>(
  entry: T,
  getCapturedTimestampMs?: (entry: T) => number | null | undefined
): number | null {
  const custom = normalizeTimestampMs(getCapturedTimestampMs?.(entry));
  if (custom !== null) return custom;
  return normalizeTimestampMs(entry.created) ?? normalizeTimestampMs(entry.modified);
}

interface FrameNumberParts {
  prefix: string;
  num: number;
}

function parseFrameNumber(entry: PairableFileEntry): FrameNumberParts | null {
  const ext = getExtension(entry);
  const stem = getBaseStem(entry.name, ext);
  if (!stem) return null;
  const match = /^(.*?)(\d+)$/.exec(stem);
  if (!match) return null;
  const num = Number.parseInt(match[2], 10);
  if (!Number.isFinite(num)) return null;
  return {
    prefix: match[1].toLowerCase(),
    num,
  };
}

interface SequenceCandidate<T extends PairableFileEntry> {
  entry: T;
  ext: string;
  parentDir: string;
  timestampMs: number | null;
  frame: FrameNumberParts | null;
}

interface DetectedSequence<T extends PairableFileEntry> {
  kind: "pixel_shift" | "burst";
  frames: T[];
}

function detectPhotoSequences<T extends PairableFileEntry>(
  entries: T[],
  options: PairAndFoldOptions<T>
): DetectedSequence<T>[] {
  const burstThresholdMs = options.burstThresholdMs ?? DEFAULT_BURST_THRESHOLD_MS;
  const pixelShiftMaxIntervalMs =
    options.pixelShiftMaxIntervalMs ?? DEFAULT_PIXEL_SHIFT_MAX_INTERVAL_MS;

  const buckets = new Map<string, SequenceCandidate<T>[]>();
  for (const entry of entries) {
    if (entry.is_dir || entry.name.startsWith("._")) continue;
    const ext = getExtension(entry);
    if (!RAW_PAIR_EXTENSIONS.has(ext) && !COMPANION_IMAGE_EXTENSIONS.has(ext)) continue;
    const parentDir = getParentDir(entry.path);
    const bucketKey = `${parentDir}\0${ext}`;
    const candidate: SequenceCandidate<T> = {
      entry,
      ext,
      parentDir,
      timestampMs: resolveEntryTimestampMs(entry, options.getCapturedTimestampMs),
      frame: parseFrameNumber(entry),
    };
    const list = buckets.get(bucketKey);
    if (list) list.push(candidate);
    else buckets.set(bucketKey, [candidate]);
  }

  const sequences: DetectedSequence<T>[] = [];

  for (const candidates of buckets.values()) {
    if (candidates.length < 2) continue;

    candidates.sort((a, b) => {
      if (a.timestampMs !== null && b.timestampMs !== null && a.timestampMs !== b.timestampMs) {
        return a.timestampMs - b.timestampMs;
      }
      if (a.frame && b.frame && a.frame.prefix === b.frame.prefix && a.frame.num !== b.frame.num) {
        return a.frame.num - b.frame.num;
      }
      return a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true });
    });

    // Walk contiguous runs within the broader Sony pixel-shift cadence window first,
    // then classify exact 4/16-frame sequential Sony ARW runs as pixel_shift and
    // split remaining runs strictly by the < 1.5s burst/focus-bracket threshold.
    let runStart = 0;
    while (runStart < candidates.length) {
      let runEnd = runStart;
      while (runEnd + 1 < candidates.length) {
        const prev = candidates[runEnd];
        const next = candidates[runEnd + 1];
        if (prev.timestampMs === null || next.timestampMs === null) break;
        const delta = next.timestampMs - prev.timestampMs;
        if (delta < 0) break;

        const isSequentialSonyArw =
          prev.ext === "arw" &&
          prev.frame !== null &&
          next.frame !== null &&
          prev.frame.prefix === next.frame.prefix &&
          next.frame.num === prev.frame.num + 1;

        const allowedDelta = isSequentialSonyArw
          ? Math.max(burstThresholdMs, pixelShiftMaxIntervalMs)
          : burstThresholdMs;

        if (delta <= allowedDelta) {
          runEnd += 1;
        } else {
          break;
        }
      }

      const run = candidates.slice(runStart, runEnd + 1);
      if (run.length >= 2) {
        const isAllSequentialSonyArw =
          run[0].ext === "arw" &&
          SONY_PIXEL_SHIFT_FRAME_COUNTS.has(run.length) &&
          run.every((item, idx) => {
            if (!item.frame) return false;
            if (idx === 0) return true;
            const prev = run[idx - 1].frame!;
            return item.frame.prefix === prev.prefix && item.frame.num === prev.num + 1;
          });

        if (isAllSequentialSonyArw) {
          sequences.push({
            kind: "pixel_shift",
            frames: run.map((item) => item.entry),
          });
        } else {
          // Split by strict burstThresholdMs (default 1500ms).
          let subStart = 0;
          while (subStart < run.length) {
            let subEnd = subStart;
            while (subEnd + 1 < run.length) {
              const prevTs = run[subEnd].timestampMs;
              const nextTs = run[subEnd + 1].timestampMs;
              if (prevTs !== null && nextTs !== null && nextTs - prevTs <= burstThresholdMs) {
                subEnd += 1;
              } else {
                break;
              }
            }
            const subLen = subEnd - subStart + 1;
            if (subLen >= 2) {
              sequences.push({
                kind: "burst",
                frames: run.slice(subStart, subEnd + 1).map((item) => item.entry),
              });
            }
            subStart = subEnd + 1;
          }
        }
      }

      runStart = runEnd + 1;
    }
  }

  return sequences;
}

/**
 * Collapse matching same-stem RAW + JPG/HIF/HEIC + .xmp/.acr sidecar files into
 * a single primary card, and optionally fold Sony Pixel Shift (4/16 frames) and
 * burst/focus-bracket (< 1.5s) sequences. Supports per-group expansion for
 * individual file selection.
 */
export function pairRawAndJpegEntries<T extends PairableFileEntry>(
  entries: T[],
  options: PairAndFoldOptions<T> = {}
): RawJpegPairingResult<T> {
  const { foldSequences = false, expandedPrimaryPaths } = options;

  const rawsByStem = new Map<string, T>();
  const imagesByStem = new Map<string, T[]>();
  const sidecarsByStem = new Map<string, T[]>();

  for (const entry of entries) {
    const stemKey = getStemKey(entry);
    if (!stemKey) continue;
    const ext = getExtension(entry);
    if (RAW_PAIR_EXTENSIONS.has(ext)) {
      if (!rawsByStem.has(stemKey)) {
        rawsByStem.set(stemKey, entry);
      }
    } else if (COMPANION_IMAGE_EXTENSIONS.has(ext)) {
      const list = imagesByStem.get(stemKey);
      if (list) list.push(entry);
      else imagesByStem.set(stemKey, [entry]);
    } else if (SIDECAR_EXTENSIONS.has(ext)) {
      const list = sidecarsByStem.get(stemKey);
      if (list) list.push(entry);
      else sidecarsByStem.set(stemKey, [entry]);
    }
  }

  // Stage 1: Same-stem pairing (RAW + JPG/HIF/HEIC + XMP/ACR, or JPG/HIF + XMP/ACR).
  const stemCompanionsByPrimaryPath = new Map<string, T[]>();
  const hiddenByStem = new Set<string>();

  for (const [stemKey, primaryRaw] of rawsByStem.entries()) {
    const companions: T[] = [
      ...(imagesByStem.get(stemKey) ?? []),
      ...(sidecarsByStem.get(stemKey) ?? []),
    ];
    if (companions.length === 0) continue;
    stemCompanionsByPrimaryPath.set(primaryRaw.path, companions);
    for (const companion of companions) {
      hiddenByStem.add(companion.path);
    }
  }

  for (const [stemKey, images] of imagesByStem.entries()) {
    if (rawsByStem.has(stemKey)) continue;
    const sidecars = sidecarsByStem.get(stemKey);
    if (!sidecars || sidecars.length === 0) continue;
    const primaryImage = images[0];
    const companions: T[] = [...images.slice(1), ...sidecars];
    stemCompanionsByPrimaryPath.set(primaryImage.path, companions);
    for (const companion of companions) {
      hiddenByStem.add(companion.path);
    }
  }

  const pairCount = stemCompanionsByPrimaryPath.size;
  const stage1Entries =
    hiddenByStem.size === 0
      ? entries
      : entries.filter((entry) => !hiddenByStem.has(entry.path));

  // Stage 2: Optional sequence folding (Sony Pixel Shift 4/16F & <1.5s burst/focus bracket).
  const groupsByPrimaryPath = new Map<string, PhotoGroupInfo<T>>();
  const hiddenBySequence = new Set<string>();
  let sequenceCount = 0;

  if (foldSequences) {
    const detectedSequences = detectPhotoSequences(stage1Entries, options);
    for (const seq of detectedSequences) {
      const [primary, ...restFrames] = seq.frames;
      if (!primary || restFrames.length === 0) continue;
      sequenceCount += 1;

      const allMembers: T[] = [];
      const seen = new Set<string>([primary.path]);
      const pushMember = (member: T) => {
        if (seen.has(member.path)) return;
        seen.add(member.path);
        allMembers.push(member);
      };

      for (const comp of stemCompanionsByPrimaryPath.get(primary.path) ?? []) {
        pushMember(comp);
      }
      for (const frame of restFrames) {
        hiddenBySequence.add(frame.path);
        pushMember(frame);
        for (const comp of stemCompanionsByPrimaryPath.get(frame.path) ?? []) {
          pushMember(comp);
        }
      }

      const primaryExt = normalizeBadgeExt(getExtension(primary));
      const badge =
        seq.kind === "pixel_shift"
          ? `PS ${seq.frames.length}F`
          : `${primaryExt} ×${seq.frames.length}`;

      groupsByPrimaryPath.set(primary.path, {
        primaryPath: primary.path,
        kind: seq.kind,
        badge,
        frameCount: seq.frames.length,
        companions: allMembers,
        isExpanded: expandedPrimaryPaths?.has(primary.path) ?? false,
      });
    }
  }

  // Register remaining same-stem pairs that were not absorbed into a folded sequence.
  for (const [primaryPath, companions] of stemCompanionsByPrimaryPath.entries()) {
    if (groupsByPrimaryPath.has(primaryPath) || hiddenBySequence.has(primaryPath)) continue;
    const primary = stage1Entries.find((e) => e.path === primaryPath);
    if (!primary) continue;
    groupsByPrimaryPath.set(primaryPath, {
      primaryPath,
      kind: "pair",
      badge: formatPairBadge(primary, companions),
      frameCount: 1,
      companions,
      isExpanded: expandedPrimaryPaths?.has(primaryPath) ?? false,
    });
  }

  const badgesByPrimaryPath = new Map<string, string>();
  const companionsByPrimaryPath = new Map<string, T[]>();
  const expandedMemberPrimaryPath = new Map<string, string>();

  for (const [primaryPath, group] of groupsByPrimaryPath.entries()) {
    badgesByPrimaryPath.set(primaryPath, group.badge);
    if (group.isExpanded) {
      for (const member of group.companions) {
        expandedMemberPrimaryPath.set(member.path, primaryPath);
      }
    } else {
      companionsByPrimaryPath.set(primaryPath, group.companions);
    }
  }

  if (groupsByPrimaryPath.size === 0) {
    return {
      entries,
      companionsByPrimaryPath,
      groupsByPrimaryPath,
      badgesByPrimaryPath,
      expandedMemberPrimaryPath,
      pairCount: 0,
      sequenceCount: 0,
    };
  }

  // Build final visible entries list, inserting expanded group members immediately
  // after their primary entry for individual selection.
  const finalEntries: T[] = [];
  for (const entry of stage1Entries) {
    if (hiddenBySequence.has(entry.path)) continue;
    finalEntries.push(entry);
    const group = groupsByPrimaryPath.get(entry.path);
    if (group?.isExpanded) {
      for (const member of group.companions) {
        finalEntries.push(member);
      }
    }
  }

  return {
    entries: finalEntries,
    companionsByPrimaryPath,
    groupsByPrimaryPath,
    badgesByPrimaryPath,
    expandedMemberPrimaryPath,
    pairCount,
    sequenceCount,
  };
}

/**
 * Expand selected entries to also include any stacked companion/sequence files
 * so delete/move/copy/tag operations stay synchronized across collapsed groups.
 */
export function expandPairedEntries<T extends PairableFileEntry>(
  targets: T[],
  companionsByPrimaryPath: ReadonlyMap<string, T[]>
): T[] {
  if (companionsByPrimaryPath.size === 0 || targets.length === 0) return targets;
  const seen = new Set<string>();
  const expanded: T[] = [];
  for (const target of targets) {
    if (!seen.has(target.path)) {
      seen.add(target.path);
      expanded.push(target);
    }
    const companions = companionsByPrimaryPath.get(target.path);
    if (companions) {
      for (const companion of companions) {
        if (!seen.has(companion.path)) {
          seen.add(companion.path);
          expanded.push(companion);
        }
      }
    }
  }
  return expanded;
}

/**
 * Plan collision-free linked renames for all companions/sidecars (and folded
 * sequence frames) when a collapsed group's primary file is renamed.
 */
export function planLinkedCompanionRenames<T extends PairableFileEntry>(
  primary: T,
  newPrimaryName: string,
  companions: readonly T[]
): PlannedCompanionRename[] {
  if (companions.length === 0) return [];
  const trimmedNewName = newPrimaryName.trim();
  if (!trimmedNewName) return [];

  const primaryExt = getExtension(primary);
  const oldPrimaryStem = getBaseStem(primary.name, primaryExt);
  const newPrimaryExt = getRawExtensionCase(trimmedNewName).toLowerCase();
  const newPrimaryStem =
    getBaseStem(trimmedNewName, newPrimaryExt) ?? trimmedNewName;

  if (!oldPrimaryStem || !newPrimaryStem) return [];
  if (oldPrimaryStem.toLowerCase() === newPrimaryStem.toLowerCase()) return [];

  const oldPrimaryStemLower = oldPrimaryStem.toLowerCase();
  const usedNames = new Set<string>([trimmedNewName.toLowerCase()]);
  const plans: PlannedCompanionRename[] = [];

  const sameStemCompanions: T[] = [];
  const otherFrameStemsOrder: string[] = [];
  const otherFramesByStem = new Map<string, T[]>();

  for (const companion of companions) {
    const ext = getExtension(companion);
    const stem = getBaseStem(companion.name, ext);
    if (!stem) continue;
    const stemLower = stem.toLowerCase();
    if (stemLower === oldPrimaryStemLower) {
      sameStemCompanions.push(companion);
    } else {
      let bucket = otherFramesByStem.get(stemLower);
      if (!bucket) {
        bucket = [];
        otherFramesByStem.set(stemLower, bucket);
        otherFrameStemsOrder.push(stemLower);
      }
      bucket.push(companion);
    }
  }

  const computeCompanionNewName = (
    companion: T,
    targetStem: string,
    targetPrimaryFullName: string
  ): string | null => {
    const extLower = getExtension(companion);
    const extOriginal = getRawExtensionCase(companion.name);
    if (!extOriginal) return null;

    // Preserve Lightroom/Darktable double-extension sidecar (e.g. DSC0001.ARW.xmp -> NewName.ARW.xmp)
    if (SIDECAR_EXTENSIONS.has(extLower)) {
      const withoutSidecar = companion.name.slice(0, -(extOriginal.length + 1));
      const innerDot = withoutSidecar.lastIndexOf(".");
      if (innerDot > 0) {
        const innerExt = withoutSidecar.slice(innerDot + 1);
        if (
          RAW_PAIR_EXTENSIONS.has(innerExt.toLowerCase()) ||
          COMPANION_IMAGE_EXTENSIONS.has(innerExt.toLowerCase())
        ) {
          const base =
            targetPrimaryFullName.toLowerCase().endsWith(`.${innerExt.toLowerCase()}`)
              ? targetPrimaryFullName
              : `${targetStem}.${innerExt}`;
          return `${base}.${extOriginal}`;
        }
      }
    }

    return `${targetStem}.${extOriginal}`;
  };

  for (const companion of sameStemCompanions) {
    const targetName = computeCompanionNewName(companion, newPrimaryStem, trimmedNewName);
    if (!targetName || targetName === companion.name) continue;
    const key = targetName.toLowerCase();
    if (usedNames.has(key)) continue;
    usedNames.add(key);
    plans.push({ path: companion.path, newName: targetName });
  }

  if (otherFrameStemsOrder.length > 0) {
    const totalFrames = otherFrameStemsOrder.length + 1;
    const padWidth = Math.max(2, String(totalFrames).length);
    otherFrameStemsOrder.forEach((stemLower, idx) => {
      const frameIndex = idx + 2;
      const frameStem = `${newPrimaryStem}_${String(frameIndex).padStart(padWidth, "0")}`;
      const frameFiles = otherFramesByStem.get(stemLower) ?? [];
      const framePrimary =
        frameFiles.find((f) => RAW_PAIR_EXTENSIONS.has(getExtension(f))) ?? frameFiles[0];
      const framePrimaryExt = framePrimary ? getRawExtensionCase(framePrimary.name) : "";
      const framePrimaryName = framePrimaryExt ? `${frameStem}.${framePrimaryExt}` : frameStem;

      for (const file of frameFiles) {
        const targetName = computeCompanionNewName(file, frameStem, framePrimaryName);
        if (!targetName || targetName === file.name) continue;
        const key = targetName.toLowerCase();
        if (usedNames.has(key)) continue;
        usedNames.add(key);
        plans.push({ path: file.path, newName: targetName });
      }
    });
  }

  return plans;
}
