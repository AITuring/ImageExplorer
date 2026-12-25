import { SharpnessBadge } from "./PhotoDetails";
import { memo, useEffect, useRef } from "react";
import { Check, ChevronDown, ChevronRight, Star, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FileEntry } from "@/types/index";
import type { PhotoCullingState } from "@/lib/photoCulling";
import { FileThumbnail } from "@/components/FileThumbnail";
import { FocusRegionOverlay } from "@/components/FocusRegionOverlay";
import { getContainedFocusRegionPosition } from "@/lib/focusPoint";
import type { PhotoAnalysisRecord } from "@/lib/photoAnalysis";
import { getCameraAfRegions } from "@/lib/cameraAfMetadata";
import { getPhotoMetadataSummary } from "@/lib/photoMetadata";
import { useCameraAfMetadata } from "@/hooks/useCameraAfMetadata";
import { usePhotoMetadata } from "@/hooks/usePhotoMetadata";
import { usePhotoCullingEntry } from "@/hooks/usePhotoCulling";
import {
  isSharpnessAnalyzable,
  usePhotoSharpness,
  type VisibleSharpness,
} from "@/hooks/useVisibleSharpness";
import { FinderTagDots } from "@/components/FinderTagDots";
import { Input } from "@/components/ui/input";

function visualCharUnits(codePoint: number): number {
  return codePoint > 0x2e7f ? 2 : 1;
}

/**
 * Finder-style middle truncation preserving both the prefix (dynasty/date/title)
 * and suffix (sequence number + extension) across a 2-line centered label.
 */
function formatFinderMiddleEllipsis(name: string, maxUnits: number): string {
  const chars = Array.from(name);
  let totalUnits = 0;
  for (const ch of chars) {
    totalUnits += visualCharUnits(ch.codePointAt(0) ?? 0);
  }
  if (totalUnits <= maxUnits) return name;

  const tailBudget = Math.max(8, Math.min(14, Math.floor(maxUnits * 0.36)));
  const headBudget = Math.max(8, maxUnits - tailBudget - 1);

  let headUnits = 0;
  let headEnd = 0;
  while (headEnd < chars.length) {
    const nextUnits = visualCharUnits(chars[headEnd].codePointAt(0) ?? 0);
    if (headUnits + nextUnits > headBudget) break;
    headUnits += nextUnits;
    headEnd += 1;
  }

  let tailUnits = 0;
  let tailStart = chars.length;
  while (tailStart > headEnd) {
    const nextUnits = visualCharUnits(chars[tailStart - 1].codePointAt(0) ?? 0);
    if (tailUnits + nextUnits > tailBudget) break;
    tailUnits += nextUnits;
    tailStart -= 1;
  }

  if (tailStart <= headEnd) return name;
  return `${chars.slice(0, headEnd).join("")}…${chars.slice(tailStart).join("")}`;
}

interface FileGridItemProps {
  entry: FileEntry;
  index?: number;
  isSelected: boolean;
  isFocused?: boolean;
  isEditing: boolean;
  editValue: string;
  onEditValueChange: (value: string) => void;
  onSubmitRename: () => void;
  onCancelRename: () => void;
  onClick?: (e: React.MouseEvent) => void;
  onNameClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onItemClick?: (entry: FileEntry, index: number, e: React.MouseEvent) => void;
  onItemNameClick?: (entry: FileEntry, index: number, e: React.MouseEvent) => void;
  onItemDoubleClick?: (entry: FileEntry) => void;
  onMove?: (source: string, target: string) => void;
  photoAnalysis?: PhotoAnalysisRecord;
  visibleSharpness?: VisibleSharpness;
  photoGroupColor?: string;
  photoAnalysisEnabled?: boolean;
  iconSize?: number;
  pairedBadge?: string | null;
  isPairExpanded?: boolean;
  onTogglePairExpand?: (entry: FileEntry) => void;
  isExpandedGroupMember?: boolean;
  cullingState?: PhotoCullingState;
  isScrolling?: boolean;
  isInViewport?: boolean;
}

export const FileGridItem = memo(function FileGridItem({
  entry,
  index = 0,
  isSelected,
  isFocused = false,
  isEditing,
  editValue,
  onEditValueChange,
  onSubmitRename,
  onCancelRename,
  onClick,
  onNameClick,
  onDoubleClick,
  onItemClick,
  onItemNameClick,
  onItemDoubleClick,
  photoAnalysis,
  visibleSharpness: visibleSharpnessProp,
  photoGroupColor,
  photoAnalysisEnabled = false,
  iconSize = 160,
  pairedBadge = null,
  isPairExpanded = false,
  onTogglePairExpand,
  isExpandedGroupMember = false,
  cullingState: cullingStateProp,
  isScrolling = false,
  isInViewport = true,
}: FileGridItemProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { t } = useTranslation();
  const canAnalyzeSharpness = photoAnalysisEnabled && isSharpnessAnalyzable(entry);
  const subscribedSharpness = usePhotoSharpness(
    entry.path,
    canAnalyzeSharpness && visibleSharpnessProp === undefined
  );
  const visibleSharpness = visibleSharpnessProp ?? subscribedSharpness;
  const subscribedCulling = usePhotoCullingEntry(
    entry.path,
    !entry.is_dir && cullingStateProp === undefined
  );
  const cullingState = cullingStateProp ?? subscribedCulling;
  // Metadata/ExifTool reads are useful after the user stops, but starting one
  // for every newly mounted overscan row makes fast scrolling compete with
  // thumbnail decoding.
  const canLoadViewportData = isInViewport && !isScrolling;
  const photoMetadata = usePhotoMetadata(entry, canLoadViewportData);
  const metadataSummary = getPhotoMetadataSummary(photoMetadata);
  const cameraAfMetadata = useCameraAfMetadata(
    entry,
    photoAnalysisEnabled && isSelected && canLoadViewportData
  );
  const thumbnailSlotSize = Math.max(80, Math.round(iconSize - 24));
  const thumbnailSize = entry.is_dir
    ? Math.max(72, Math.round(thumbnailSlotSize * 0.88))
    : thumbnailSlotSize;
  const labelMaxUnits = Math.max(26, Math.round((iconSize + 28) / 3.8));
  const displayName = formatFinderMiddleEllipsis(entry.name, labelMaxUnits);
  const cameraAfRegions = getCameraAfRegions(cameraAfMetadata);
  const focusRegions =
    cameraAfRegions ??
    (photoAnalysis &&
    photoAnalysis.imageWidth > 0 &&
    photoAnalysis.imageHeight > 0 &&
    photoAnalysis.focusAnalysis.kind !== "full-frame"
      ? photoAnalysis.focusAnalysis.regions
      : []);
  const focusOverlayVariant = cameraAfRegions ? "camera" : "estimate";

  useEffect(() => {
    if (!isEditing) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [isEditing]);

  return (
    <div
      data-selected={isSelected}
      className={`finder-grid-item group flex h-full cursor-default flex-col items-center rounded-md px-1.5 py-1 transition-colors ${
        isExpandedGroupMember ? "border-primary/40 bg-primary/[0.03] border border-dashed" : ""
      } ${cullingState?.flag === "reject" ? "opacity-55" : ""}`}
      style={!isSelected && photoGroupColor ? { backgroundColor: photoGroupColor } : undefined}
      onClick={(e) => {
        if (onItemClick) onItemClick(entry, index, e);
        else onClick?.(e);
      }}
      onDoubleClick={() => {
        if (onItemDoubleClick) onItemDoubleClick(entry);
        else onDoubleClick?.();
      }}
    >
      {/* Finder-style bottom-aligned thumbnail baseline: folders, portrait, and landscape all rest on one shared line */}
      <div
        className="mb-1.5 flex max-w-full items-end justify-center"
        style={{ width: thumbnailSlotSize, height: thumbnailSlotSize }}
      >
        <div
          className={`relative inline-flex max-h-full max-w-full items-end justify-center rounded-[6px] p-1 transition-colors ${
            isSelected
              ? "bg-foreground/10 ring-foreground/15 ring-1 dark:bg-white/15 dark:ring-white/20"
              : "group-hover:bg-foreground/[0.04] dark:group-hover:bg-white/[0.06]"
          } ${isFocused ? "ring-primary/60 ring-1" : ""}`}
          style={
            entry.is_dir
              ? { width: thumbnailSize + 8, height: thumbnailSize + 8 }
              : { maxWidth: thumbnailSlotSize, maxHeight: thumbnailSlotSize }
          }
        >
          <FileThumbnail
            entry={entry}
            size={thumbnailSize}
            isScrolling={isScrolling}
            isInViewport={isInViewport}
            className={
              entry.is_dir
                ? "h-full w-full object-contain object-bottom"
                : "h-auto max-h-full w-auto max-w-full rounded-[4px] object-contain object-bottom shadow-[0_1px_4px_rgba(0,0,0,0.22)] ring-1 ring-black/10 dark:ring-white/10"
            }
            fallbackClassName={
              entry.is_dir ? "h-[86%] w-[86%] text-blue-500" : "text-muted-foreground h-14 w-14"
            }
          />
          {pairedBadge &&
            (onTogglePairExpand ? (
              <button
                type="button"
                tabIndex={-1}
                aria-expanded={isPairExpanded}
                title={
                  isPairExpanded
                    ? t("file_list.collapse_group_hint")
                    : t("file_list.expand_group_hint")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePairExpand(entry);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className="bg-background/90 text-foreground border-border/60 hover:bg-primary/15 hover:text-primary hover:border-primary/40 absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-0.5 rounded border px-1 py-0.5 text-[9px] font-semibold backdrop-blur-sm transition-colors"
              >
                {isPairExpanded ? (
                  <ChevronDown className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                )}
                <span>{pairedBadge}</span>
              </button>
            ) : (
              <span className="bg-background/85 text-foreground border-border/60 pointer-events-none absolute top-1.5 right-1.5 rounded border px-1 py-0.5 text-[9px] font-semibold backdrop-blur-sm">
                {pairedBadge}
              </span>
            ))}
          {cullingState?.flag === "pick" && (
            <span
              className="pointer-events-none absolute top-1.5 left-1.5 inline-flex items-center rounded bg-emerald-600/90 p-0.5 text-white shadow-sm"
              title={t("file_list.culling.pick")}
            >
              <Check className="h-3 w-3" aria-hidden="true" />
            </span>
          )}
          {cullingState?.flag === "reject" && (
            <span
              className="pointer-events-none absolute top-1.5 left-1.5 inline-flex items-center rounded bg-red-600/90 p-0.5 text-white shadow-sm"
              title={t("file_list.culling.reject")}
            >
              <XCircle className="h-3 w-3" aria-hidden="true" />
            </span>
          )}
          {cullingState && cullingState.rating > 0 && (
            <span
              className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 rounded bg-black/65 px-1 py-0.5 text-[9px] text-amber-400 backdrop-blur-sm"
              title={`${cullingState.rating}★`}
            >
              {Array.from({ length: cullingState.rating }).map((_, idx) => (
                <Star key={idx} className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
              ))}
            </span>
          )}
          {canAnalyzeSharpness && (
            <span className="pointer-events-none absolute right-1.5 bottom-1.5">
              <SharpnessBadge verdict={visibleSharpness} overlay />
            </span>
          )}
          {photoAnalysis &&
            focusRegions.map((region) => (
              <FocusRegionOverlay
                key={`${region.x}-${region.y}-${region.width}-${region.height}`}
                variant={focusOverlayVariant}
                showCenterPoint={cameraAfRegions !== null && !cameraAfMetadata?.exact}
                position={getContainedFocusRegionPosition({
                  region,
                  containerWidth: thumbnailSize,
                  containerHeight: thumbnailSize,
                  imageWidth: photoAnalysis.imageWidth,
                  imageHeight: photoAnalysis.imageHeight,
                })}
              />
            ))}
        </div>
      </div>
      {isEditing ? (
        <Input
          ref={inputRef}
          value={editValue}
          onChange={(e) => onEditValueChange(e.target.value)}
          onBlur={onSubmitRename}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              onSubmitRename();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              onCancelRename();
            }
          }}
          onClick={(e) => e.stopPropagation()}
          autoFocus
          className="h-6 w-full border-blue-400 bg-white/90 px-1.5 py-0.5 text-center text-xs shadow-sm focus-visible:border-blue-500 focus-visible:ring-1 focus-visible:ring-blue-400/50 focus-visible:ring-offset-0 dark:bg-gray-800/90"
        />
      ) : (
        <div
          className={`w-full text-center ${onNameClick || onItemNameClick ? "cursor-text" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            if (onItemNameClick) {
              onItemNameClick(entry, index, e);
            } else if (onNameClick) {
              onNameClick(e);
            } else if (onItemClick) {
              onItemClick(entry, index, e);
            } else {
              onClick?.(e);
            }
          }}
        >
          <div className="flex w-full min-w-0 items-start justify-center gap-1">
            <FinderTagDots tags={entry.tags} />
            <span
              className={`line-clamp-2 min-w-0 rounded-[4px] px-1.5 py-0.5 text-xs leading-[1.3] font-medium break-words transition-colors ${
                isSelected
                  ? "bg-[#0066FF] text-white shadow-[0_1px_2px_rgba(0,102,255,0.28)]"
                  : "group-hover:bg-accent/50"
              }`}
              title={entry.name}
            >
              {displayName}
            </span>
          </div>
          {cameraAfRegions === null && photoAnalysis?.focusAnalysis.kind === "full-frame" && (
            <div
              className="mt-0.5 max-w-full truncate px-1 text-[9px] leading-3 text-cyan-700/80 dark:text-cyan-200/80"
              title={t("common.quick_look.focus_full_frame")}
              aria-label={t("common.quick_look.focus_full_frame")}
            >
              {t("common.quick_look.focus_full_frame")}
            </div>
          )}
          {cameraAfMetadata?.source === "camera-maker-note" &&
            cameraAfMetadata.regions.length > 0 && (
              <div
                className="mt-0.5 max-w-full truncate px-1 text-[9px] leading-3 text-cyan-700/90 dark:text-cyan-200/90"
                title={cameraAfMetadata.note ?? t("common.quick_look.focus_camera_af")}
                aria-label={t("common.quick_look.focus_camera_af")}
              >
                {t("common.quick_look.focus_camera_af")}
              </div>
            )}
          {metadataSummary && (
            <div className="text-muted-foreground/85 mt-0.5 w-full space-y-0.5 px-0.5 text-[10px] leading-3.5 tabular-nums">
              {metadataSummary.dimensions && (
                <div className="truncate whitespace-nowrap" title={metadataSummary.dimensions}>
                  {metadataSummary.dimensions}
                </div>
              )}
              {metadataSummary.exposure.length > 0 && (
                <div className="truncate" title={metadataSummary.exposure.join(" · ")}>
                  {metadataSummary.exposure.join(" · ")}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
