import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExifPatchFromFields,
  formatShutterDisplay,
  hasAnyPatchValue,
  incrementExifDatetime,
  parseGpsCoordinatePair,
} from "../src/lib/exifSyncHelper.ts";
import {
  gcj02ToWgs84,
  getMapTileUrl,
  isInChinaMainland,
  latLonToWorldPixel,
  wgs84ToGcj02,
  worldPixelToLatLon,
} from "../src/lib/geoCoord.ts";

test("parseGpsCoordinatePair handles comma, Chinese comma, spaces, and hemispheres", () => {
  assert.deepEqual(parseGpsCoordinatePair("32.0415, 118.7892"), {
    latitude: 32.0415,
    longitude: 118.7892,
  });
  assert.deepEqual(parseGpsCoordinatePair("31.230416，121.473701"), {
    latitude: 31.230416,
    longitude: 121.473701,
  });
  assert.deepEqual(parseGpsCoordinatePair("33.8688° S, 151.2093° E"), {
    latitude: -33.8688,
    longitude: 151.2093,
  });
  assert.equal(parseGpsCoordinatePair("95.0, 120.0"), null);
  assert.equal(parseGpsCoordinatePair("not coordinates"), null);
});

test("incrementExifDatetime normalizes and shifts across minute/day boundaries", () => {
  assert.equal(
    incrementExifDatetime("2026-11-16T23:59:59", 2),
    "2026:11:17 00:00:01"
  );
  assert.equal(
    incrementExifDatetime("2026/11/16 09:05", 0),
    "2026:11:16 09:05:00"
  );
  assert.equal(incrementExifDatetime("invalid", 1), null);
});

test("formatShutterDisplay renders standard fractional speeds cleanly", () => {
  assert.equal(formatShutterDisplay("0.004"), "1/250");
  assert.equal(formatShutterDisplay("0.008"), "1/125");
  assert.equal(formatShutterDisplay("1/500"), "1/500");
  assert.equal(formatShutterDisplay("2.5"), "2.5s");
});

test("buildExifPatchFromFields respects group toggles and offsets", () => {
  const patch = buildExifPatchFromFields(
    "/photos/edit.jpg",
    {
      make: "SONY",
      model: "ILCE-7RM5",
      lens: "FE 50mm F1.2 GM",
      iso: "400",
      aperture: "1.4",
      shutterSpeed: "1/250",
      focalLength: "50",
      capturedAt: "2026:11:16 21:17:00",
      latitude: 32.0415,
      longitude: 118.7892,
    },
    { time: true, cameraLens: true, exposure: false, gps: true },
    3
  );

  assert.equal(patch.capturedAt, "2026:11:16 21:17:03");
  assert.equal(patch.model, "ILCE-7RM5");
  assert.equal(patch.iso, null);
  assert.equal(patch.aperture, null);
  assert.equal(patch.latitude, 32.0415);
  assert.equal(hasAnyPatchValue(patch), true);
});

test("geoCoord converts GCJ-02 <-> WGS-84 in mainland China and preserves overseas coords", () => {
  // Forbidden City (GCJ-02 ~ 39.917839, 116.397029 -> WGS-84 ~ 39.916435, 116.390785)
  const wgs = gcj02ToWgs84(39.917839, 116.397029);
  assert.ok(Math.abs(wgs.lat - 39.9164) < 0.001);
  assert.ok(Math.abs(wgs.lon - 116.3908) < 0.001);

  const roundTrip = wgs84ToGcj02(wgs.lat, wgs.lon);
  assert.ok(Math.abs(roundTrip.lat - 39.917839) < 0.0001);
  assert.ok(Math.abs(roundTrip.lon - 116.397029) < 0.0001);

  // British Museum (London) should be untouched
  assert.equal(isInChinaMainland(51.5194, -0.127), false);
  assert.deepEqual(gcj02ToWgs84(51.5194, -0.127), { lat: 51.5194, lon: -0.127 });
});

test("geoCoord Web Mercator projection round-trips accurately and builds tile URLs", () => {
  const pt = latLonToWorldPixel(23.1037, 113.3208, 15);
  const back = worldPixelToLatLon(pt.x, pt.y, 15);
  assert.ok(Math.abs(back.lat - 23.1037) < 0.00002);
  assert.ok(Math.abs(back.lon - 113.3208) < 0.00002);

  assert.match(getMapTileUrl("amap", 100, 200, 14), /^https:\/\/webrd0[1-4]\.is\.autonavi\.com/);
  assert.equal(
    getMapTileUrl("osm", 100, 200, 14),
    "https://tile.openstreetmap.org/14/100/200.png"
  );
});
