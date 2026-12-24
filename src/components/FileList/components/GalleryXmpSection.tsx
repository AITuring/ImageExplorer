import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FileEntry } from "@/types";
import {
  EMPTY_GALLERY_XMP_METADATA,
  GALLERY_ARTIFACT_TYPES,
  GALLERY_EDIT_METHODS,
  readGalleryXmpMetadata,
  validateGalleryXmp,
  writeGalleryXmpMetadata,
  type GalleryXmpMetadata,
} from "@/lib/galleryXmp";
import { toast } from "@/stores/toast";

interface GalleryXmpSectionProps {
  entry: FileEntry;
}

export function GalleryXmpSection({ entry }: GalleryXmpSectionProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<GalleryXmpMetadata>(EMPTY_GALLERY_XMP_METADATA);
  const [tagsInput, setTagsInput] = useState("");
  const [sourcesInput, setSourcesInput] = useState("");
  const loading = open && !entry.is_dir && loadedPath !== entry.path;

  useEffect(() => {
    if (!open || entry.is_dir) return;
    let cancelled = false;
    readGalleryXmpMetadata(entry.path)
      .then((loaded) => {
        if (cancelled) return;
        setForm(loaded);
        setTagsInput(loaded.tags.join(", "));
        setSourcesInput(loaded.sources.join("\n"));
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Failed to read Gallery XMP sidecar:", error);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedPath(entry.path);
      });
    return () => {
      cancelled = true;
    };
  }, [open, entry.path, entry.is_dir]);

  if (entry.is_dir) return null;

  const setField = <K extends keyof GalleryXmpMetadata>(key: K, value: GalleryXmpMetadata[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    const nextMeta: GalleryXmpMetadata = {
      ...form,
      tags: tagsInput
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      sources: sourcesInput
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const errors = validateGalleryXmp(nextMeta);
    if (errors.length > 0) {
      toast.error(errors[0]);
      return;
    }

    setSaving(true);
    try {
      await writeGalleryXmpMetadata([entry.path], nextMeta);
      setForm(nextMeta);
      toast.success(t("file_list.gallery_xmp.saved"));
    } catch (error) {
      console.error("Failed to write Gallery XMP sidecar:", error);
      toast.error(t("file_list.gallery_xmp.save_failed", { error: String(error) }));
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    "bg-background border-border/60 text-foreground placeholder:text-muted-foreground/60 w-full rounded border px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-primary/50";

  return (
    <section className="border-border/50 bg-secondary/20 rounded-lg border p-3">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between text-left text-xs font-medium"
      >
        <span className="inline-flex items-center gap-1.5">
          <FileCode2 className="text-primary h-3.5 w-3.5" aria-hidden="true" />
          <span>{t("file_list.gallery_xmp.title")}</span>
        </span>
        {open ? (
          <ChevronDown className="text-muted-foreground h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <ChevronRight className="text-muted-foreground h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="mt-3 space-y-2.5">
          {loading ? (
            <p className="text-muted-foreground text-[11px]">{t("file_list.loading")}</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.artifact_id")}
                  </span>
                  <input
                    type="text"
                    value={form.artifactId ?? ""}
                    onChange={(e) => setField("artifactId", e.target.value || null)}
                    placeholder={t("file_list.gallery_xmp.artifact_id_placeholder")}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.artifact_type")}
                  </span>
                  <select
                    value={form.artifactType ?? ""}
                    onChange={(e) => setField("artifactType", e.target.value || null)}
                    className={inputClass}
                  >
                    <option value="">—</option>
                    {GALLERY_ARTIFACT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-muted-foreground block text-[10px]">
                  {t("file_list.gallery_xmp.artifact_name")}
                </span>
                <input
                  type="text"
                  value={form.artifactName ?? ""}
                  onChange={(e) => setField("artifactName", e.target.value || null)}
                  className={inputClass}
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.era")}
                  </span>
                  <input
                    type="text"
                    value={form.era ?? ""}
                    onChange={(e) => setField("era", e.target.value || null)}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.excavation_place")}
                  </span>
                  <input
                    type="text"
                    value={form.excavationPlace ?? ""}
                    onChange={(e) => setField("excavationPlace", e.target.value || null)}
                    className={inputClass}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.collection_museum")}
                  </span>
                  <input
                    type="text"
                    value={form.collectionMuseum ?? ""}
                    onChange={(e) => setField("collectionMuseum", e.target.value || null)}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.capture_museum")}
                  </span>
                  <input
                    type="text"
                    value={form.captureMuseum ?? ""}
                    onChange={(e) => setField("captureMuseum", e.target.value || null)}
                    placeholder={t("file_list.gallery_xmp.capture_museum_placeholder")}
                    className={inputClass}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.exhibition_name")}
                  </span>
                  <input
                    type="text"
                    value={form.exhibitionName ?? ""}
                    onChange={(e) => setField("exhibitionName", e.target.value || null)}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.edit_method")}
                  </span>
                  <select
                    value={form.editMethod ?? ""}
                    onChange={(e) => setField("editMethod", e.target.value || null)}
                    className={inputClass}
                  >
                    <option value="">—</option>
                    {GALLERY_EDIT_METHODS.map((method) => (
                      <option key={method} value={method}>
                        {method}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.date_time_original")}
                  </span>
                  <input
                    type="text"
                    value={form.dateTimeOriginal ?? ""}
                    onChange={(e) => setField("dateTimeOriginal", e.target.value || null)}
                    placeholder="YYYY-MM-DD"
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block text-[10px]">
                    {t("file_list.gallery_xmp.specs_dimensions")}
                  </span>
                  <input
                    type="text"
                    value={form.specsDimensions ?? ""}
                    onChange={(e) => setField("specsDimensions", e.target.value || null)}
                    className={inputClass}
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-muted-foreground block text-[10px]">
                  {t("file_list.gallery_xmp.tags")}
                </span>
                <input
                  type="text"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder={t("file_list.gallery_xmp.tags_placeholder")}
                  className={inputClass}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-muted-foreground block text-[10px]">
                  {t("file_list.gallery_xmp.sources")}
                </span>
                <textarea
                  rows={2}
                  value={sourcesInput}
                  onChange={(e) => setSourcesInput(e.target.value)}
                  placeholder="https://..."
                  className={inputClass}
                />
              </label>

              <div className="flex items-center justify-between pt-1">
                <span className="text-muted-foreground text-[10px]">
                  {t("file_list.gallery_xmp.lossless_hint")}
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                >
                  <Save className="h-3 w-3" aria-hidden="true" />
                  <span>{t("file_list.gallery_xmp.save")}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
