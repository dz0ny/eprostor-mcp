/**
 * Pretvorba med EPSG:3794 (D96/TM, Slovenija) in EPSG:4326 (WGS84).
 * Transverzalna Merkatorjeva projekcija na elipsoidu GRS80; ETRS89 ≈ WGS84 (razlika < 1 m).
 */
const a = 6378137.0;
const f = 1 / 298.257222101;
const k0 = 0.9999;
const lon0 = (15 * Math.PI) / 180;
const FE = 500000.0;
const FN = -5000000.0;

const e2 = f * (2 - f);
const ep2 = e2 / (1 - e2);
const n = f / (2 - f);
// Meridianska ločna dolžina (koeficienti, Krüger)
const A0 = (a / (1 + n)) * (1 + (n * n) / 4 + (n ** 4) / 64);

function meridianArc(phi: number): number {
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n;
  return (
    A0 *
    (phi -
      (1.5 * n - (9 / 16) * n3) * Math.sin(2 * phi) +
      ((15 / 16) * n2 - (15 / 32) * n4) * Math.sin(4 * phi) -
      (35 / 48) * n3 * Math.sin(6 * phi) +
      (315 / 512) * n4 * Math.sin(8 * phi))
  );
}

/** WGS84 (lat, lon v stopinjah) → D96/TM (E, N v metrih). */
export function wgs84ToD96(lat: number, lon: number): { e: number; n: number } {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180 - lon0;
  const sin = Math.sin(phi), cos = Math.cos(phi), tan = Math.tan(phi);
  const N = a / Math.sqrt(1 - e2 * sin * sin);
  const T = tan * tan;
  const C = ep2 * cos * cos;
  const A = lam * cos;
  const M = meridianArc(phi);
  const east =
    FE +
    k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
  const north =
    FN +
    k0 *
      (M +
        N * tan * ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  return { e: round(east, 2), n: round(north, 2) };
}

/** D96/TM (E, N v metrih) → WGS84 (lat, lon v stopinjah). */
export function d96ToWgs84(e: number, north: number): { lat: number; lon: number } {
  const M = (north - FN) / k0;
  const mu = M / A0;
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n;
  const phi1 =
    mu +
    (1.5 * n - (27 / 32) * n3) * Math.sin(2 * mu) +
    ((21 / 16) * n2 - (55 / 32) * n4) * Math.sin(4 * mu) +
    (151 / 96) * n3 * Math.sin(6 * mu) +
    (1097 / 512) * n4 * Math.sin(8 * mu);
  const sin = Math.sin(phi1), cos = Math.cos(phi1), tan = Math.tan(phi1);
  const N1 = a / Math.sqrt(1 - e2 * sin * sin);
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sin * sin, 1.5);
  const T1 = tan * tan;
  const C1 = ep2 * cos * cos;
  const D = (e - FE) / (N1 * k0);
  const lat =
    phi1 -
    ((N1 * tan) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6) / 720);
  const lon =
    lon0 +
    (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5) / 120) / cos;
  return { lat: round((lat * 180) / Math.PI, 8), lon: round((lon * 180) / Math.PI, 8) };
}

function round(x: number, d: number): number {
  const p = 10 ** d;
  return Math.round(x * p) / p;
}

/** Ali par številk izgleda kot WGS84 (lat, lon) in ne kot D96 (E, N). */
export function looksLikeWgs84(x: number, y: number): boolean {
  return Math.abs(x) <= 90 && Math.abs(y) <= 180;
}
