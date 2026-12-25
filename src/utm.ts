// UTM to and from longitude and latitude (WGS84's ellipsoid; ETRS89, the German official
// data's, is taken for it: a good 70 cm apart by now, a third of a terrain cell), by Krüger's
// series, right to under a millimeter. The official German data is published in UTM 32N.

import type { LngLat } from './geo';

const A = 6378137;
const F = 1 / 298.257223563;
const K0 = 0.9996;
const N = F / (2 - F);
const BIG_A = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64 + N ** 6 / 256);
// Krüger's series each way (their own coefficients: the other way's would be 2 m out).
const ALPHA = [N / 2 - (2 / 3) * N ** 2 + (5 / 16) * N ** 3 + (41 / 180) * N ** 4, (13 / 48) * N ** 2 - (3 / 5) * N ** 3 + (557 / 1440) * N ** 4, (61 / 240) * N ** 3 - (103 / 140) * N ** 4, (49561 / 161280) * N ** 4];
const BETA = [
  N / 2 - (2 / 3) * N ** 2 + (37 / 96) * N ** 3 - N ** 4 / 360,
  N ** 2 / 48 + N ** 3 / 15 - (437 / 1440) * N ** 4,
  (17 / 480) * N ** 3 - (37 / 840) * N ** 4,
  (4397 / 161280) * N ** 4,
];
const E2 = F * (2 - F);
const E = Math.sqrt(E2);
const RAD = Math.PI / 180;

// UTM (east of the central meridian `zone` covers; north of the equator) to longitude and
// latitude.
export function utmToLonLat(zone: number, easting: number, northing: number): LngLat {
  const [xi, eta] = [northing / K0 / BIG_A, (easting - 500000) / K0 / BIG_A];
  let [x, y] = [xi, eta];
  BETA.forEach((beta, j) => {
    x -= beta * Math.sin(2 * (j + 1) * xi) * Math.cosh(2 * (j + 1) * eta);
    y -= beta * Math.cos(2 * (j + 1) * xi) * Math.sinh(2 * (j + 1) * eta);
  });
  // The conformal latitude, then the geodetic.
  const chi = Math.asin(Math.sin(x) / Math.cosh(y));
  const e = E2;
  const lat =
    chi +
    (e / 2 + (5 * e ** 2) / 24 + e ** 3 / 12 + (13 * e ** 4) / 360) * Math.sin(2 * chi) +
    ((7 * e ** 2) / 48 + (29 * e ** 3) / 240 + (811 * e ** 4) / 11520) * Math.sin(4 * chi) +
    ((7 * e ** 3) / 120 + (81 * e ** 4) / 1120) * Math.sin(6 * chi) +
    ((4279 * e ** 4) / 161280) * Math.sin(8 * chi);
  const lng = Math.atan2(Math.sinh(y), Math.cos(x));
  return [(lng * 180) / Math.PI + zone * 6 - 183, (lat * 180) / Math.PI];
}

// Longitude and latitude to UTM.
export function lonLatToUtm(zone: number, lng: number, lat: number): [number, number] {
  const [phi, dlng] = [lat * RAD, lng * RAD - (zone * 6 - 183) * RAD];
  // The conformal latitude: the angle as it is on a sphere that shows the ellipsoid's shape,
  // and on it the transverse Mercator in closed form.
  const eSin = E * Math.sin(phi);
  const chi = 2 * Math.atan((Math.tan(Math.PI / 4 + phi / 2) * ((1 - eSin) / (1 + eSin)) ** (E / 2))) - Math.PI / 2;
  const [xi, eta] = [Math.atan2(Math.tan(chi), Math.cos(dlng)), Math.atanh(Math.cos(chi) * Math.sin(dlng))];
  let [xp, yp] = [xi, eta];
  ALPHA.forEach((alpha, j) => {
    xp += alpha * Math.sin(2 * (j + 1) * xi) * Math.cosh(2 * (j + 1) * eta);
    yp += alpha * Math.cos(2 * (j + 1) * xi) * Math.sinh(2 * (j + 1) * eta);
  });
  return [500000 + K0 * BIG_A * yp, K0 * BIG_A * xp];
}
