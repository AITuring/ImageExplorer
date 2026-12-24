/**
 * WGS-84 <-> GCJ-02 coordinate transforms and Web Mercator tile projection helpers.
 * Matches my-gallery's coordinate convention: EXIF GPS is always stored in WGS-84,
 * while AutoNavi (AMap) map tiles in mainland China use GCJ-02.
 */

const PI = Math.PI;
const EARTH_AXIS = 6378245.0;
const EARTH_EE = 0.006693421622965943;
export const TILE_SIZE = 256;

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * Rough mainland China bounding box check (excludes most overseas regions).
 * Hong Kong / Macau / Taiwan are small edge cases; for tile rendering, AutoNavi
 * tiles align with GCJ-02 across mainland China.
 */
export function isInChinaMainland(lat: number, lon: number): boolean {
  if (lat < 0.8293 || lat > 55.8271 || lon < 72.004 || lon > 137.8347) {
    return false;
  }
  // Exclude Taiwan island roughly so OSM/WGS-84 is used there
  if (lat >= 21.8 && lat <= 25.4 && lon >= 119.9 && lon <= 122.1) {
    return false;
  }
  return true;
}

function gcj02Delta(lat: number, lon: number): LatLon {
  const x = lon - 105.0;
  const y = lat - 35.0;

  let dLat = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  dLat += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  dLat += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  dLat += ((160.0 * Math.sin((y / 12.0) * PI) + 320.0 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;

  let dLon = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  dLon += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  dLon += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  dLon += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;

  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EARTH_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);

  dLat = (dLat * 180.0) / (((EARTH_AXIS * (1 - EARTH_EE)) / (magic * sqrtMagic)) * PI);
  dLon = (dLon * 180.0) / ((EARTH_AXIS / sqrtMagic) * Math.cos(radLat) * PI);
  return { lat: dLat, lon: dLon };
}

export function wgs84ToGcj02(lat: number, lon: number): LatLon {
  if (!isInChinaMainland(lat, lon)) {
    return { lat, lon };
  }
  const delta = gcj02Delta(lat, lon);
  return {
    lat: Number((lat + delta.lat).toFixed(6)),
    lon: Number((lon + delta.lon).toFixed(6)),
  };
}

export function gcj02ToWgs84(lat: number, lon: number): LatLon {
  if (!isInChinaMainland(lat, lon)) {
    return { lat, lon };
  }
  const delta = gcj02Delta(lat, lon);
  return {
    lat: Number((lat - delta.lat).toFixed(6)),
    lon: Number((lon - delta.lon).toFixed(6)),
  };
}

export function clampLat(lat: number): number {
  return Math.max(-85.05112878, Math.min(85.05112878, lat));
}

export function normalizeLon(lon: number): number {
  let wrapped = lon;
  while (wrapped < -180) wrapped += 360;
  while (wrapped > 180) wrapped -= 360;
  return wrapped;
}

export function latLonToWorldPixel(
  lat: number,
  lon: number,
  zoom: number
): { x: number; y: number } {
  const clamped = clampLat(lat);
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((clamped * PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * PI)) * scale;
  return { x, y };
}

export function worldPixelToLatLon(x: number, y: number, zoom: number): LatLon {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const lon = normalizeLon((x / scale) * 360 - 180);
  const n = PI - (2 * PI * y) / scale;
  const lat = (180 / PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {
    lat: Number(clampLat(lat).toFixed(6)),
    lon: Number(lon.toFixed(6)),
  };
}

export type MapTileProvider = "amap" | "osm";

export function getMapTileUrl(provider: MapTileProvider, x: number, y: number, z: number): string {
  if (provider === "amap") {
    const server = ((Math.abs(x + y) % 4) + 1).toString();
    return `https://webrd0${server}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x=${x}&y=${y}&z=${z}`;
  }
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}
