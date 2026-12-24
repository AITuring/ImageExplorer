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
    ? Math.max(64, Math.round(thumbnailSlotSize * 0.82))
    : thumbnailSlotSize;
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
      className={`finder-grid-item group flex h-full cursor-default flex-col items-center rounded-md p-2 transition-colors ${
        isSelected
          ? "bg-accent/80 ring-primary/20 ring-1"
          : "hover:bg-accent/60 hover:ring-border/60 ring-1 ring-transparent"
      } ${isFocused ? "outline-primary outline outline-1 outline-offset-[-1px]" : ""} ${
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
      <div
        className="relative mb-1 flex max-w-full items-center justify-center overflow-hidden"
        style={{ width: thumbnailSlotSize, height: thumbnailSlotSize }}
      >
        <FileThumbnail
          entry={entry}
          size={thumbnailSize}
          isScrolling={isScrolling}
          isInViewport={isInViewport}
          className={
            entry.is_dir
              ? "h-[82%] w-[82%] rounded-md object-contain"
              : "h-full w-full rounded-md object-contain"
          }
          fallbackClassName={
            entry.is_dir ? "h-16 w-16 text-blue-500" : "text-muted-foreground h-16 w-16"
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
              className="bg-background/90 text-foreground border-border/60 hover:bg-primary/15 hover:text-primary hover:border-primary/40 absolute top-1 right-1 z-10 inline-flex items-center gap-0.5 rounded border px-1 py-0.5 text-[9px] font-semibold backdrop-blur-sm transition-colors"
            >
              {isPairExpanded ? (
                <ChevronDown className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              )}
              <span>{pairedBadge}</span>
            </button>
          ) : (
            <span className="bg-background/85 text-foreground border-border/60 pointer-events-none absolute top-1 right-1 rounded border px-1 py-0.5 text-[9px] font-semibold backdrop-blur-sm">
              {pairedBadge}
            </span>
          ))}
        {cullingState?.flag === "pick" && (
          <span
            className="pointer-events-none absolute top-1 left-1 inline-flex items-center rounded bg-emerald-600/90 p-0.5 text-white shadow-sm"
            title={t("file_list.culling.pick")}
          >
            <Check className="h-3 w-3" aria-hidden="true" />
          </span>
        )}
        {cullingState?.flag === "reject" && (
          <span
            className="pointer-events-none absolute top-1 left-1 inline-flex items-center rounded bg-red-600/90 p-0.5 text-white shadow-sm"
            title={t("file_list.culling.reject")}
          >
            <XCircle className="h-3 w-3" aria-hidden="true" />
          </span>
        )}
        {cullingState && cullingState.rating > 0 && (
          <span
            className="pointer-events-none absolute bottom-1 left-1 inline-flex items-center gap-0.5 rounded bg-black/65 px-1 py-0.5 text-[9px] text-amber-400 backdrop-blur-sm"
            title={`${cullingState.rating}★`}
          >
            {Array.from({ length: cullingState.rating }).map((_, idx) => (
              <Star key={idx} className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
            ))}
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
          <div
            className={`flex w-full min-w-0 justify-center gap-1 ${
              entry.is_dir ? "items-start" : "items-center"
            }`}
          >
            <FinderTagDots tags={entry.tags} />
            <span
              className={`min-w-0 rounded px-0.5 text-xs font-medium ${
                entry.is_dir ? "line-clamp-2 leading-snug break-words" : "truncate"
              } ${isSelected ? "bg-primary/10" : ""}`}
              title={entry.name}
            >
              {entry.name}
            </span>
            {canAnalyzeSharpness && <SharpnessBadge verdict={visibleSharpness} />}
          </div>
          {cameraAfRegions === null && photoAnalysis?.focusAnalysis.kind === "full-frame" && (
            <div
              className="mt-1 max-w-full truncate px-1 text-[9px] leading-3 text-cyan-700/80 dark:text-cyan-200/80"
              title={t("common.quick_look.focus_full_frame")}
              aria-label={t("common.quick_look.focus_full_frame")}
            >
              {t("common.quick_look.focus_full_frame")}
            </div>
          )}
          {cameraAfMetadata?.source === "camera-maker-note" &&
            cameraAfMetadata.regions.length > 0 && (
              <div
                className="mt-1 max-w-full truncate px-1 text-[9px] leading-3 text-cyan-700/90 dark:text-cyan-200/90"
                title={cameraAfMetadata.note ?? t("common.quick_look.focus_camera_af")}
                aria-label={t("common.quick_look.focus_camera_af")}
              >
                {t("common.quick_look.focus_camera_af")}
              </div>
            )}
          {metadataSummary && (
            <div className="text-muted-foreground mt-1 w-full space-y-0.5 px-1 text-[11px] leading-4 tabular-nums">
              {metadataSummary.dimensions && (
                <div className="truncate whitespace-nowrap" title={metadataSummary.dimensions}>
                  {metadataSummary.dimensions}
                </div>
              )}
              {metadataSummary.exposure.length > 0 && (
                <>
                  <div
                    className="truncate"
                    title={metadataSummary.exposure.slice(0, 3).join(" · ")}
                  >
                    {metadataSummary.exposure.slice(0, 3).join(" · ")}
                  </div>
                  {metadataSummary.exposure[3] && (
                    <div className="truncate">{metadataSummary.exposure[3]}</div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
