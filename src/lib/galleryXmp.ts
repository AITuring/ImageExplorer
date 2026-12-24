import { invoke } from "@tauri-apps/api/core";

export const GALLERY_XMP_NAMESPACE = "https://gallery.aituring.xyz/ns/1.0/";
export const MAX_GALLERY_TAGS = 50;
export const MAX_GALLERY_SOURCES = 10;

/** 17 canonical artifact categories aligned with My Gallery backend enums. */
export const GALLERY_ARTIFACT_TYPES = [
  "青铜器",
  "陶瓷器",
  "玉器",
  "金银器",
  "漆木器",
  "石刻雕塑",
  "绘画",
  "书法",
  "织绣",
  "钱币",
  "印章",
  "文房",
  "兵器",
  "玻璃器",
  "珐琅器",
  "古籍善本",
  "其他",
] as const;

export type GalleryEditMethod = "PixelShift" | "FocusStack" | "MatrixStitch";

export const GALLERY_EDIT_METHODS: readonly GalleryEditMethod[] = [
  "PixelShift",
  "FocusStack",
  "MatrixStitch",
] as const;

export interface GalleryXmpMetadata {
  artifactId: string | null;
  artifactName: string | null;
  era: string | null;
  artifactType: string | null;
  collectionMuseum: string | null;
  excavationPlace: string | null;
  /** Actual shooting venue; NEVER auto-inferred from collectionMuseum. */
  captureMuseum: string | null;
  catalogExhibitionId: string | null;
  exhibitionName: string | null;
  archiveExhibitionId: string | null;
  /** Local capture datetime (`YYYY-MM-DDTHH:MM:SS`) or date-only (`YYYY-MM-DD`). */
  dateTimeOriginal: string | null;
  editMethod: GalleryEditMethod | string | null;
  tags: string[];
  specsDimensions: string | null;
  specsMaterial: string | null;
  specsWeight: string | null;
  specsExcavationCode: string | null;
  specsExcavationYear: string | null;
  sources: string[];
}

export const EMPTY_GALLERY_XMP_METADATA: GalleryXmpMetadata = {
  artifactId: null,
  artifactName: null,
  era: null,
  artifactType: null,
  collectionMuseum: null,
  excavationPlace: null,
  captureMuseum: null,
  catalogExhibitionId: null,
  exhibitionName: null,
  archiveExhibitionId: null,
  dateTimeOriginal: null,
  editMethod: null,
  tags: [],
  specsDimensions: null,
  specsMaterial: null,
  specsWeight: null,
  specsExcavationCode: null,
  specsExcavationYear: null,
  sources: [],
};

const DATE_ONLY_RE = /^\d{4}[-:]\d{2}[-:]\d{2}$/;
const FULL_DATETIME_RE =
  /^\d{4}[-:]\d{2}[-:]\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

function cleanStr(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanList(items: readonly string[] | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function validateGalleryXmp(meta: GalleryXmpMetadata): string[] {
  const errors: string[] = [];
  const tags = cleanList(meta.tags);
  const sources = cleanList(meta.sources);

  if (tags.length > MAX_GALLERY_TAGS) {
    errors.push(`Tags cannot exceed ${MAX_GALLERY_TAGS} items`);
  }
  if (sources.length > MAX_GALLERY_SOURCES) {
    errors.push(`Sources cannot exceed ${MAX_GALLERY_SOURCES} links`);
  }
  for (const url of sources) {
    if (!url.startsWith("https://") && !url.startsWith("http://")) {
      errors.push(`Invalid source URL: ${url}`);
    }
  }
  const editMethod = cleanStr(meta.editMethod);
  if (editMethod && !(GALLERY_EDIT_METHODS as readonly string[]).includes(editMethod)) {
    errors.push(`Invalid edit method: ${editMethod}`);
  }
  const dt = cleanStr(meta.dateTimeOriginal);
  if (dt && !DATE_ONLY_RE.test(dt) && !FULL_DATETIME_RE.test(dt)) {
    errors.push(`Invalid capture date/time: ${dt}`);
  }
  return errors;
}

export interface GalleryDraftPhotoPayload {
  capture_museum_name?: string;
  catalog_exhibition_id?: string;
  exhibition_name?: string;
  exhibition_id?: string;
  captured_at?: string;
  capture_date?: string;
  edit_method?: string;
}

export interface GalleryDraftSpecsPayload {
  dimensions?: string;
  material?: string;
  weight?: string;
  excavation_code?: string;
  excavation_year?: string;
}

export interface GalleryDraftMappingResult {
  action: "create_artifact_draft" | "update_artifact_draft";
  artifact_id?: string;
  name?: string;
  era?: string;
  type?: string;
  museum_name?: string;
  Place_of_Excavation?: string;
  tags?: string[];
  sources?: string[];
  specs?: GalleryDraftSpecsPayload;
  photo: GalleryDraftPhotoPayload;
}

/**
 * Map `.xmp` sidecar metadata to My Gallery draft API fields.
 * - Routes to `update_artifact_draft` when `mg:ArtifactId` is present, else `create_artifact_draft`.
 * - NEVER infers `photos[].capture_museum_name` from `collectionMuseum`.
 * - Downgrades date-only `exif:DateTimeOriginal` (`YYYY-MM-DD`) to `capture_date` without padding `HH:MM:SS`.
 */
export function mapGalleryXmpToDraftPayload(meta: GalleryXmpMetadata): GalleryDraftMappingResult {
  const artifactId = cleanStr(meta.artifactId);
  const photo: GalleryDraftPhotoPayload = {};

  // Strictly read captureMuseum only — never fall back to collectionMuseum.
  const captureMuseum = cleanStr(meta.captureMuseum);
  if (captureMuseum) photo.capture_museum_name = captureMuseum;

  const catalogExhibitionId = cleanStr(meta.catalogExhibitionId);
  if (catalogExhibitionId) photo.catalog_exhibition_id = catalogExhibitionId;

  const exhibitionName = cleanStr(meta.exhibitionName);
  if (exhibitionName) photo.exhibition_name = exhibitionName;

  const archiveExhibitionId = cleanStr(meta.archiveExhibitionId);
  if (archiveExhibitionId) photo.exhibition_id = archiveExhibitionId;

  const editMethod = cleanStr(meta.editMethod);
  if (editMethod) photo.edit_method = editMethod;

  const rawDt = cleanStr(meta.dateTimeOriginal);
  if (rawDt) {
    const normalized = rawDt.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3");
    if (DATE_ONLY_RE.test(normalized)) {
      photo.capture_date = normalized;
    } else if (FULL_DATETIME_RE.test(normalized)) {
      photo.captured_at = normalized;
    }
  }

  const specs: GalleryDraftSpecsPayload = {};
  const dimensions = cleanStr(meta.specsDimensions);
  if (dimensions) specs.dimensions = dimensions;
  const material = cleanStr(meta.specsMaterial);
  if (material) specs.material = material;
  const weight = cleanStr(meta.specsWeight);
  if (weight) specs.weight = weight;
  const excavationCode = cleanStr(meta.specsExcavationCode);
  if (excavationCode) specs.excavation_code = excavationCode;
  const excavationYear = cleanStr(meta.specsExcavationYear);
  if (excavationYear) specs.excavation_year = excavationYear;

  const tags = cleanList(meta.tags);
  const sources = cleanList(meta.sources);

  const result: GalleryDraftMappingResult = {
    action: artifactId ? "update_artifact_draft" : "create_artifact_draft",
    photo,
  };
  if (artifactId) result.artifact_id = artifactId;
  const name = cleanStr(meta.artifactName);
  if (name) result.name = name;
  const era = cleanStr(meta.era);
  if (era) result.era = era;
  const type = cleanStr(meta.artifactType);
  if (type) result.type = type;
  const collectionMuseum = cleanStr(meta.collectionMuseum);
  if (collectionMuseum) result.museum_name = collectionMuseum;
  const excavationPlace = cleanStr(meta.excavationPlace);
  if (excavationPlace) result.Place_of_Excavation = excavationPlace;
  if (tags.length > 0) result.tags = tags;
  if (sources.length > 0) result.sources = sources;
  if (Object.keys(specs).length > 0) result.specs = specs;

  return result;
}

export async function readGalleryXmpMetadata(path: string): Promise<GalleryXmpMetadata> {
  return invoke<GalleryXmpMetadata>("read_gallery_xmp_metadata", { path });
}

export async function writeGalleryXmpMetadata(
  paths: string[],
  metadata: GalleryXmpMetadata
): Promise<number> {
  return invoke<number>("write_gallery_xmp_metadata", { paths, metadata });
}
