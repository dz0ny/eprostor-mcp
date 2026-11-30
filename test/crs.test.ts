import { describe, expect, test } from "bun:test";
import { d96ToWgs84, looksLikeWgs84, wgs84ToD96 } from "../src/crs";

// Referenčna točka: oglišče parcele 610/9, KO 1651 Babno Polje.
// Strežnik vrne isto geometrijo v EPSG:3794 in (s srsName) v EPSG:4326.
const E = 465052.86, N = 56584.28;
const LAT = 45.64827294, LON = 14.5516427;

describe("crs", () => {
  test("d96 -> wgs84 se ujema s strežniško reprojekcijo (< 0.5 m)", () => {
    const { lat, lon } = d96ToWgs84(E, N);
    expect(Math.abs(lat - LAT)).toBeLessThan(0.000005);
    expect(Math.abs(lon - LON)).toBeLessThan(0.000007);
  });
  test("wgs84 -> d96 se ujema (< 0.5 m)", () => {
    const { e, n } = wgs84ToD96(LAT, LON);
    expect(Math.abs(e - E)).toBeLessThan(0.5);
    expect(Math.abs(n - N)).toBeLessThan(0.5);
  });
  test("obojestranska pretvorba je stabilna", () => {
    const { lat, lon } = d96ToWgs84(E, N);
    const back = wgs84ToD96(lat, lon);
    expect(Math.abs(back.e - E)).toBeLessThan(0.02);
    expect(Math.abs(back.n - N)).toBeLessThan(0.02);
  });
  test("prepoznava WGS84 proti D96", () => {
    expect(looksLikeWgs84(45.6, 14.5)).toBe(true);
    expect(looksLikeWgs84(465052, 56584)).toBe(false);
  });
});
