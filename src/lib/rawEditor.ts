const RAW_EXTENSIONS = new Set([
  "arw",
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

export function isRawPhotoExtension(extension: string | null | undefined): boolean {
  if (!extension) return false;
  return RAW_EXTENSIONS.has(extension.trim().replace(/^\./, "").toLowerCase());
}

export function filterRawEditorPaths(
  entries: Array<{ path: string; extension?: string | null; is_dir?: boolean }>
): string[] {
  return entries
    .filter((entry) => !entry.is_dir && isRawPhotoExtension(entry.extension))
    .map((entry) => entry.path);
}
