import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Crosshair, Minus, Plus } from "lucide-react";
import {
  gcj02ToWgs84,
  getMapTileUrl,
  isInChinaMainland,
  latLonToWorldPixel,
  TILE_SIZE,
  wgs84ToGcj02,
  worldPixelToLatLon,
  type LatLon,
  type MapTileProvider,
} from "@/lib/geoCoord";

interface GpsMapPickerProps {
  latitude: number | null;
  longitude: number | null;
  placeLabel?: string | null;
  disabled?: boolean;
  onChangeLocation: (latitude: number, longitude: number) => void;
}

const DEFAULT_CENTER: LatLon = { lat: 32.0415, lon: 118.7892 };
const DEFAULT_EMPTY_ZOOM = 4;
const DEFAULT_PIN_ZOOM = 15;
const MIN_ZOOM = 3;
const MAX_ZOOM = 18;

export function GpsMapPicker({
  latitude,
  longitude,
  placeLabel,
  disabled = false,
  onChangeLocation,
}: GpsMapPickerProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 224, height: 168 });

  const hasValidCoord =
    latitude !== null &&
    longitude !== null &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180;

  // Store map viewport center in WGS-84
  const [center, setCenter] = useState<LatLon>(() =>
    hasValidCoord ? { lat: latitude, lon: longitude } : DEFAULT_CENTER
  );
  const [zoom, setZoom] = useState<number>(() =>
    hasValidCoord ? DEFAULT_PIN_ZOOM : DEFAULT_EMPTY_ZOOM
  );
  const [dragging, setDragging] = useState(false);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startWorldX: number;
    startWorldY: number;
    moved: boolean;
  } | null>(null);
  const lastWheelAtRef = useRef(0);

  // Measure container size dynamically
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Re-center map whenever external coordinates change
  useEffect(() => {
    if (hasValidCoord) {
      setCenter({ lat: latitude, lon: longitude });
      setZoom((prev) => (prev < 12 ? DEFAULT_PIN_ZOOM : prev));
    }
  }, [hasValidCoord, latitude, longitude]);

  const provider: MapTileProvider = useMemo(
    () => (isInChinaMainland(center.lat, center.lon) ? "amap" : "osm"),
    [center.lat, center.lon]
  );

  const toDisplayCoord = useCallback(
    (lat: number, lon: number): LatLon =>
      provider === "amap" ? wgs84ToGcj02(lat, lon) : { lat, lon },
    [provider]
  );

  const fromDisplayCoord = useCallback(
    (lat: number, lon: number): LatLon =>
      provider === "amap" ? gcj02ToWgs84(lat, lon) : { lat, lon },
    [provider]
  );

  const displayCenter = useMemo(
    () => toDisplayCoord(center.lat, center.lon),
    [center.lat, center.lon, toDisplayCoord]
  );

  const centerWorld = useMemo(
    () => latLonToWorldPixel(displayCenter.lat, displayCenter.lon, zoom),
    [displayCenter.lat, displayCenter.lon, zoom]
  );

  const tiles = useMemo(() => {
    const maxIndex = Math.pow(2, zoom);
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    const minTileX = Math.floor((centerWorld.x - halfW) / TILE_SIZE);
    const maxTileX = Math.floor((centerWorld.x + halfW) / TILE_SIZE);
    const minTileY = Math.floor((centerWorld.y - halfH) / TILE_SIZE);
    const maxTileY = Math.floor((centerWorld.y + halfH) / TILE_SIZE);

    const list: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      for (let ty = minTileY; ty <= maxTileY; ty++) {
        if (ty < 0 || ty >= maxIndex) continue;
        const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex;
        const left = tx * TILE_SIZE - centerWorld.x + halfW;
        const top = ty * TILE_SIZE - centerWorld.y + halfH;
        list.push({
          key: `${provider}-${zoom}-${tx}-${ty}`,
          url: getMapTileUrl(provider, wrappedX, ty, zoom),
          left,
          top,
        });
      }
    }
    return list;
  }, [centerWorld.x, centerWorld.y, provider, size.height, size.width, zoom]);

  const pinPosition = useMemo(() => {
    if (!hasValidCoord) return null;
    const disp = toDisplayCoord(latitude, longitude);
    const pt = latLonToWorldPixel(disp.lat, disp.lon, zoom);
    return {
      left: pt.x - centerWorld.x + size.width / 2,
      top: pt.y - centerWorld.y + size.height / 2,
    };
  }, [
    centerWorld.x,
    centerWorld.y,
    hasValidCoord,
    latitude,
    longitude,
    size.height,
    size.width,
    toDisplayCoord,
    zoom,
  ]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startWorldX: centerWorld.x,
        startWorldY: centerWorld.y,
        moved: false,
      };
      setDragging(true);
    },
    [centerWorld.x, centerWorld.y, disabled]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state || state.pointerId !== e.pointerId) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      if (!state.moved && Math.hypot(dx, dy) > 4) {
        state.moved = true;
      }
      if (!state.moved) return;
      const nextDisp = worldPixelToLatLon(state.startWorldX - dx, state.startWorldY - dy, zoom);
      const nextWgs = fromDisplayCoord(nextDisp.lat, nextDisp.lon);
      setCenter(nextWgs);
    },
    [fromDisplayCoord, zoom]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const state = dragStateRef.current;
      if (!state || state.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      setDragging(false);

      if (!state.moved && !disabled && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const offsetX = e.clientX - rect.left - rect.width / 2;
        const offsetY = e.clientY - rect.top - rect.height / 2;
        const clickedDisp = worldPixelToLatLon(
          centerWorld.x + offsetX,
          centerWorld.y + offsetY,
          zoom
        );
        const clickedWgs = fromDisplayCoord(clickedDisp.lat, clickedDisp.lon);
        onChangeLocation(clickedWgs.lat, clickedWgs.lon);
      }
    },
    [centerWorld.x, centerWorld.y, disabled, fromDisplayCoord, onChangeLocation, zoom]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (disabled) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelAtRef.current < 140) return;
      lastWheelAtRef.current = now;
      setZoom((prev) =>
        e.deltaY < 0 ? Math.min(MAX_ZOOM, prev + 1) : Math.max(MIN_ZOOM, prev - 1)
      );
    },
    [disabled]
  );

  const handleRecenter = useCallback(() => {
    if (!hasValidCoord) return;
    setCenter({ lat: latitude, lon: longitude });
    setZoom((prev) => Math.max(prev, DEFAULT_PIN_ZOOM));
  }, [hasValidCoord, latitude, longitude]);

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragStateRef.current = null;
        setDragging(false);
      }}
      onWheel={handleWheel}
      role="application"
      aria-label={t("exifSync.mapAriaLabel", "GPS 位置地图预览，点击可设置或微调坐标")}
      className={`border-border bg-muted/40 relative h-[168px] w-full overflow-hidden rounded-lg border select-none ${
        dragging ? "cursor-grabbing" : "cursor-crosshair"
      }`}
    >
      {/* Slippy Tile Layer (dark-mode inverted cleanly without affecting markers/UI) */}
      <div className="pointer-events-none absolute inset-0 dark:brightness-[0.86] dark:contrast-[0.95] dark:hue-rotate-180 dark:invert-[0.92]">
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.url}
            alt=""
            draggable={false}
            loading="eager"
            style={{
              position: "absolute",
              left: tile.left,
              top: tile.top,
              width: TILE_SIZE,
              height: TILE_SIZE,
              maxWidth: "none",
            }}
          />
        ))}
      </div>

      {/* Active Pin */}
      {pinPosition && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full"
          style={{ left: pinPosition.left, top: pinPosition.top }}
        >
          <div className="relative flex flex-col items-center">
            {placeLabel && (
              <div className="mb-1 max-w-[160px] truncate rounded bg-neutral-900/88 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-md backdrop-blur-xs">
                {placeLabel}
              </div>
            )}
            <svg
              width="22"
              height="28"
              viewBox="0 0 24 30"
              fill="none"
              className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.45)]"
            >
              <path
                d="M12 1C5.925 1 1 5.925 1 12c0 7.75 11 17 11 17s11-9.25 11-17c0-6.075-4.925-11-11-11Z"
                fill="#dc2626"
                stroke="#ffffff"
                strokeWidth="2"
              />
              <circle cx="12" cy="11.5" r="4" fill="#ffffff" />
            </svg>
          </div>
        </div>
      )}

      {/* Map Controls */}
      <div className="absolute top-1.5 right-1.5 z-20 flex flex-col gap-1">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 1))}
          disabled={zoom >= MAX_ZOOM}
          title={t("exifSync.mapZoomIn", "放大地图")}
          className="bg-background/90 border-border text-foreground hover:bg-accent flex h-6 w-6 items-center justify-center rounded border shadow-xs backdrop-blur-xs disabled:opacity-40"
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 1))}
          disabled={zoom <= MIN_ZOOM}
          title={t("exifSync.mapZoomOut", "缩小地图")}
          className="bg-background/90 border-border text-foreground hover:bg-accent flex h-6 w-6 items-center justify-center rounded border shadow-xs backdrop-blur-xs disabled:opacity-40"
        >
          <Minus className="h-3 w-3" />
        </button>
        {hasValidCoord && (
          <button
            type="button"
            onClick={handleRecenter}
            title={t("exifSync.mapRecenter", "回到标记位置")}
            className="bg-background/90 border-border text-foreground hover:bg-accent flex h-6 w-6 items-center justify-center rounded border shadow-xs backdrop-blur-xs"
          >
            <Crosshair className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Bottom Hint / Source Pill */}
      <div className="pointer-events-none absolute right-1.5 bottom-1.5 left-1.5 z-20 flex items-center justify-between gap-1">
        <span className="truncate rounded bg-neutral-900/72 px-1.5 py-0.5 text-[10px] text-white/90 backdrop-blur-xs">
          {hasValidCoord
            ? t("exifSync.mapClickToAdjust", "点击地图微调位置")
            : t("exifSync.mapClickToPick", "搜索地点或点击地图选点")}
        </span>
        <span className="shrink-0 rounded bg-neutral-900/60 px-1 py-0.5 text-[9px] text-white/75 backdrop-blur-xs">
          {provider === "amap" ? "高德" : "OSM"}
        </span>
      </div>
    </div>
  );
}
