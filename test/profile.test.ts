import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { Canvas, fmtNum, niceStep } from "../src/chart";
import {
  CLSS_DOWNLOAD,
  RangeFetcher,
  decodeStrip,
  gridFromPoints,
  pixelOf,
  productUrl,
  readTiffRows,
  sampleAt,
  sampleBilinear,
  sheetNamesForBbox,
  type TiffInfo,
} from "../src/lidar";
import { readPngText } from "../src/map";
import {
  BIN_M,
  buildBins,
  compass,
  cutIntervals,
  detectEdges,
  fitLine,
  frame,
  landKind,
  renderProfileChart,
  roadLandExtent,
  summarizeFetches,
  type CadastreCut,
  type ProfileBin,
  type ProfileResult,
} from "../src/profile";

/** Testni URL brez dveh poševnic v izvorni kodi. */
const U = (p: string) => ["https:", "", "x.test", p].join("/");

// ------------------------------------------------------------------ sintetični TIFF (1 vrstica na pas)

type TiffSpec = { w: number; h: number; spp: 1 | 3; float: boolean; deflate: boolean; predictor: boolean; tie: [number, number]; px: number; pixelIsPoint: boolean };

/** Klasičen TIFF (II): pasovi najprej, IFD na koncu (kot izdelki CLSS). */
function makeTiff(s: TiffSpec, value: (r: number, c: number, k: number) => number): Buffer {
  const bps = s.float ? 4 : 1;
  const strips: Buffer[] = [];
  for (let r = 0; r < s.h; r++) {
    const row = Buffer.alloc(s.w * s.spp * bps);
    for (let c = 0; c < s.w; c++) for (let k = 0; k < s.spp; k++) {
      const v = value(r, c, k);
      if (s.float) row.writeFloatLE(v, (c * s.spp + k) * 4);
      else row[c * s.spp + k] = v;
    }
    if (s.predictor) for (let i = row.length - 1; i >= s.spp; i--) row[i] = (row[i]! - row[i - s.spp]!) & 0xff;
    strips.push(s.deflate ? deflateSync(row) : row);
  }
  const head = Buffer.alloc(8);
  head.write("II", 0, "latin1"); head.writeUInt16LE(42, 2);
  let off = 8;
  const offsets: number[] = [], counts: number[] = [];
  for (const st of strips) { offsets.push(off); counts.push(st.length); off += st.length; }
  // Zunanji podatki: odmiki, dolžine, merilo, vez, GeoKeys.
  const ext: Buffer[] = [];
  let extOff = off;
  const put = (b: Buffer) => { const o = extOff; ext.push(b); extOff += b.length; return o; };
  const u32 = (xs: number[]) => { const b = Buffer.alloc(xs.length * 4); xs.forEach((x, i) => b.writeUInt32LE(x, i * 4)); return b; };
  const f64 = (xs: number[]) => { const b = Buffer.alloc(xs.length * 8); xs.forEach((x, i) => b.writeDoubleLE(x, i * 8)); return b; };
  const u16 = (xs: number[]) => { const b = Buffer.alloc(xs.length * 2); xs.forEach((x, i) => b.writeUInt16LE(x, i * 2)); return b; };
  const offAt = put(u32(offsets)), cntAt = put(u32(counts));
  const scaleAt = put(f64([s.px, s.px, 0])), tieAt = put(f64([0, 0, 0, s.tie[0], s.tie[1], 0]));
  const geoAt = put(u16([1, 1, 0, 1, 1025, 0, 1, s.pixelIsPoint ? 2 : 1]));
  const bpsAt = s.spp === 3 ? put(u16([8, 8, 8])) : 0;
  const ifdOff = extOff;
  head.writeUInt32LE(ifdOff, 4);
  const entries: [number, number, number, number][] = [
    [256, 3, 1, s.w], [257, 3, 1, s.h], [258, 3, s.spp, s.spp === 3 ? bpsAt : bps * 8], [259, 3, 1, s.deflate ? 8 : 1],
    [262, 3, 1, s.spp === 3 ? 2 : 1], [273, 4, s.h, offAt], [277, 3, 1, s.spp], [278, 3, 1, 1], [279, 4, s.h, cntAt],
    [317, 3, 1, s.predictor ? 2 : 1], [339, 3, 1, s.float ? 3 : 1], [33550, 12, 3, scaleAt], [33922, 12, 6, tieAt], [34735, 3, 8, geoAt],
  ];
  const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
  ifd.writeUInt16LE(entries.length, 0);
  entries.forEach(([tag, type, count, v], i) => {
    const o = 2 + i * 12;
    ifd.writeUInt16LE(tag, o); ifd.writeUInt16LE(type, o + 2); ifd.writeUInt32LE(count, o + 4);
    if (type === 3 && count === 1) ifd.writeUInt16LE(v, o + 8);
    else ifd.writeUInt32LE(v, o + 8);
  });
  return Buffer.concat([head, ...strips, ...ext, ifd]);
}

/** Lažni fetch: HEAD in Range iz pomnilnika, s seznamom zahtev. */
function memFetch(files: Record<string, Buffer>): { fetchFn: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const b = files[url];
    if (!b) return new Response("ni", { status: 404 });
    const h = (init?.headers ?? {}) as Record<string, string>;
    if (init?.method === "HEAD") { calls.push(`HEAD ${url}`); return new Response(null, { status: 200, headers: { "content-length": String(b.length) } }); }
    const m = /bytes=(\d+)-(\d+)/.exec(h.Range ?? "");
    if (m) { calls.push(`${url} ${m[0]}`); return new Response(new Uint8Array(b.subarray(Number(m[1]), Number(m[2]) + 1)), { status: 206 }); }
    calls.push(`GET ${url}`);
    return new Response(new Uint8Array(b), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const tmp = () => mkdtempSync(join(tmpdir(), "eprostor-profil-"));

describe("TIFF po vrsticah (Range)", () => {
  test("float32 brez stiskanja, PixelIsPoint: vez je sredina piksla", async () => {
    const tif = makeTiff({ w: 20, h: 30, spp: 1, float: true, deflate: false, predictor: false, tie: [1000.25, 2999.75], px: 0.5, pixelIsPoint: true }, (r, c) => r * 100 + c);
    const { fetchFn, calls } = memFetch({ [U("ndmp.tif")]: tif });
    const f = new RangeFetcher(fetchFn, tmp());
    const w = await readTiffRows(f, U("ndmp.tif"), 2994, 2996);
    expect(w.info.originE).toBe(1000);
    expect(w.info.originN).toBe(3000);
    expect(w.info.rasterType).toBe(2);
    // N 2995,1 je v vrstici 9; E 1003,3 je v stolpcu 6.
    expect(pixelOf(w.info, 1003.3, 2995.1)).toEqual({ col: 6, row: 9 });
    expect(sampleAt(w, 1003.3, 2995.1)).toBe(906);
    expect(Number.isNaN(sampleAt(w, 1003.3, 2980))).toBe(true);
    // Orodje prebere le vrstice v pasu N, ne cele datoteke.
    expect(w.row0).toBeLessThanOrEqual(8);
    expect(w.row1).toBeGreaterThanOrEqual(12);
    expect(w.row1 - w.row0).toBeLessThan(10);
    expect(calls.some((c) => c.startsWith("GET"))).toBe(false);
    // Bilinearno: točka leži točno med stolpcema 6 in 7.
    expect(sampleBilinear(w, 1003.5, 2995.25)).toBeCloseTo(906.5, 5);
  });

  test("RGB deflate + napovednik 2, PixelIsArea", async () => {
    const tif = makeTiff({ w: 16, h: 12, spp: 3, float: false, deflate: true, predictor: true, tie: [500, 100], px: 0.16, pixelIsPoint: false }, (r, c, k) => (r * 7 + c * 3 + k * 50) & 0xff);
    const { fetchFn } = memFetch({ [U("pofi.tif")]: tif });
    const w = await readTiffRows(new RangeFetcher(fetchFn, tmp()), U("pofi.tif"), 99.0, 99.5);
    expect(w.info.originE).toBe(500);
    expect(w.info.originN).toBe(100);
    const { col, row } = pixelOf(w.info, 500.5, 99.15);
    expect(col).toBe(3);
    expect(row).toBe(5);
    for (const k of [0, 1, 2]) expect(sampleAt(w, 500.5, 99.15, k)).toBe((5 * 7 + 3 * 3 + k * 50) & 0xff);
  });

  test("predpomnilnik: drugi klic ne gre na strežnik", async () => {
    const tif = makeTiff({ w: 8, h: 8, spp: 1, float: true, deflate: false, predictor: false, tie: [0.25, 3.75], px: 0.5, pixelIsPoint: true }, () => 1);
    const { fetchFn, calls } = memFetch({ [U("a.tif")]: tif });
    const dir = tmp();
    await readTiffRows(new RangeFetcher(fetchFn, dir), U("a.tif"), 1, 2);
    const n = calls.filter((c) => !c.startsWith("HEAD")).length;
    await readTiffRows(new RangeFetcher(fetchFn, dir), U("a.tif"), 1, 2);
    expect(calls.filter((c) => !c.startsWith("HEAD")).length).toBe(n);
  });

  test("omejitve: velika cela datoteka in preveč bajtov", async () => {
    const big = Buffer.alloc(2000);
    const { fetchFn } = memFetch({ [U("big.laz")]: big });
    await expect(new RangeFetcher(fetchFn, tmp()).whole(U("big.laz"), 1000)).rejects.toThrow(/ne prenese/);
    await expect(new RangeFetcher(fetchFn, tmp(), 100).range(U("big.laz"), 0, 499)).rejects.toThrow(/Preveč prenosa/);
  });

  test("decodeStrip: napovednik po vzorcih", () => {
    const info = { width: 3, samplesPerPixel: 2, bitsPerSample: 8, compression: 1, predictor: 2, sampleFormat: 1 } as TiffInfo;
    const out = decodeStrip(info, new Uint8Array([10, 20, 1, 2, 3, 4]), 1);
    expect([...out]).toEqual([10, 20, 11, 22, 14, 26]);
  });

  test("listi in URL-ji izdelkov", () => {
    expect(sheetNamesForBbox([464950, 56520, 465260, 56730])).toEqual(["464_56", "465_56"]);
    expect(productUrl("pofi", "465_56")).toBe(`${CLSS_DOWNLOAD}pofi/POFI_465_56.tif`);
    expect(productUrl("dmr", "465_56")).toBe(`${CLSS_DOWNLOAD}dmr/DMR_465_56.laz`);
  });

  test("gridFromPoints: točke v sredinah celic", () => {
    const xs = new Float64Array([10.25, 10.75]), ys = new Float64Array([20.25, 20.25]), zs = new Float64Array([5, 6]);
    const w = gridFromPoints(xs, ys, zs, 2, [10, 20, 11, 21], 0.5, "x");
    expect(sampleAt(w, 10.3, 20.2)).toBe(5);
    expect(sampleAt(w, 10.8, 20.2)).toBe(6);
    expect(Number.isNaN(sampleAt(w, 10.3, 20.8))).toBe(true);
  });
});

// ------------------------------------------------------------------ zaznava robov

/** Sintetični prerez: asfalt v [−aR, aL], trava zunaj, nagib 2,5 % in talne označbe. */
function bins(o: { aL?: number; aR?: number; canopyFrom?: number; car?: [number, number]; marks?: number[] } = {}): ProfileBin[] {
  const aL = o.aL ?? 3.2, aR = o.aR ?? 3.2;
  const out: ProfileBin[] = [];
  for (let k = 0; k <= 150; k++) {
    const x = Math.round((-15 + k * BIN_M) * 1000) / 1000;
    const onRoad = x <= aL && x >= -aR;
    let nir = onRoad ? 115 : 160, r = onRoad ? 205 : 110, g = onRoad ? 205 : 125, h = 0.05;
    if (o.marks?.some((m) => Math.abs(x - m) < 0.11)) { r = 250; g = 250; nir = 140; }
    if (o.canopyFrom !== undefined && x >= o.canopyFrom) { nir = 150; r = 100; g = 120; h = 9; }
    if (o.car && x >= o.car[0] && x <= o.car[1]) { nir = 60; r = 60; g = 60; h = 1.5; }
    const z = 750 + 0.025 * x + (onRoad ? 0 : -0.3 * Math.min(1, (Math.abs(x) - Math.max(aL, aR)) / 2));
    out.push({ o: x, z, nir, r, g, ndvi: (nir - r) / (nir + r), bright: (r + g) / 2, h });
  }
  return out;
}

describe("detectEdges", () => {
  test("asfalt 6,4 m s talnimi označbami; nagib 2,5 %", () => {
    const e = detectEdges(bins({ marks: [0, 3.0, -3.0] }));
    expect(Math.abs(e.left! - 3.2)).toBeLessThanOrEqual(BIN_M);
    expect(Math.abs(e.right! + 3.2)).toBeLessThanOrEqual(BIN_M);
    expect(Math.abs(e.width! - 6.4)).toBeLessThanOrEqual(2 * BIN_M);
    expect(e.crossfallPct).toBeCloseTo(2.5, 1);
    expect(e.leftOccluded || e.rightOccluded).toBe(false);
  });

  test("asimetričen asfalt: sredina ni na osi", () => {
    const e = detectEdges(bins({ aL: 1.5, aR: 5.0 }));
    expect(Math.abs(e.left! - 1.5)).toBeLessThanOrEqual(BIN_M);
    expect(Math.abs(e.right! + 5.0)).toBeLessThanOrEqual(BIN_M);
    expect(Math.abs(e.center! + 1.75)).toBeLessThanOrEqual(BIN_M);
  });

  test("krošnja nad ravnimi tlemi: rob je zakrit, širina je spodnja meja", () => {
    const e = detectEdges(bins({ canopyFrom: 1.0 }));
    expect(e.leftOccluded).toBe(true);
    expect(Math.abs(e.left! - 1.0)).toBeLessThanOrEqual(BIN_M);
    expect(e.notes.join(" ")).toMatch(/krošnja/);
  });

  test("vozilo na vozišču (1,8 m) se premosti", () => {
    const e = detectEdges(bins({ car: [1.0, 2.8], aL: 4.5 }));
    expect(Math.abs(e.left! - 4.5)).toBeLessThanOrEqual(BIN_M);
    expect(e.notes.join(" ")).toMatch(/ovira na vozišču/);
  });

  test("ob osi ni asfalta", () => {
    const b = bins().map((x) => ({ ...x, nir: 160, r: 110, ndvi: (160 - 110) / 270 }));
    const e = detectEdges(b);
    expect(e.width).toBeNull();
    expect(e.notes.join(" ")).toMatch(/ni asfalta/);
  });

  test("fitLine je robusten na posamezne skoke", () => {
    const pts = Array.from({ length: 30 }, (_, i) => ({ o: i * 0.2, z: 1 + 0.02 * i * 0.2 + (i === 7 ? 0.5 : 0) }));
    const f = fitLine(pts)!;
    expect(f.b).toBeCloseTo(0.02, 3);
  });

  test("buildBins: povprečje vzporednih črt in NDVI", () => {
    const { tangent, normal } = frame({ e: 0, n: 0 }, { e: 10, n: 0 });
    expect(normal.n).toBe(1);
    const b = buildBins({ z: (_e, n) => 100 + n * 0.01, cir: () => [150, 50, 60], h: () => 0.1 }, { e: 5, n: 0 }, tangent, normal, 2);
    expect(b.length).toBe(21);
    expect(b[0]!.o).toBe(-2);
    expect(b[0]!.z).toBeCloseTo(99.98, 5);
    expect(b[10]!.ndvi).toBeCloseTo(0.5, 5);
  });

  test("strani neba", () => {
    expect(compass({ e: 0, n: 1 })).toBe("S");
    expect(compass({ e: 0.7, n: 0.7 })).toBe("SV");
    expect(compass({ e: -0.7, n: -0.7 })).toBe("JZ");
  });
});

// ------------------------------------------------------------------ kataster v prerezu

describe("cestno zemljišče", () => {
  const sq = (x0: number, y0: number, x1: number, y1: number) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];

  test("cutIntervals: prerez skozi kvadrat in luknjo", () => {
    // Prerez vzdolž N skozi E = 0, od N −10 do 10.
    expect(cutIntervals({ e: 0, n: 0 }, { e: 0, n: 1 }, 10, sq(-5, -3, 5, 4))).toEqual([[-3, 4]]);
    const withHole = [...sq(-5, -3, 5, 4), [[-1, 0], [1, 0], [1, 1], [-1, 1], [-1, 0]]];
    expect(cutIntervals({ e: 0, n: 0 }, { e: 0, n: 1 }, 10, withHole)).toEqual([[-3, 0], [1, 4]]);
  });

  test("roadLandExtent: neprekinjen niz DRSI ali javnega dobra okoli sredine", () => {
    const c = (st: string, from: number, to: number, kind: CadastreCut["kind"]): CadastreCut => ({ eid: st, stParcele: st, koId: 1651, from, to, kind, managers: [] });
    const cuts = [c("A", -15, -6, "drugo"), c("B", -6, -4, "javno dobro"), c("C", -4, 4.5, "DRSI"), c("D", 4.5, 6, "DRSI"), c("E", 6, 15, "občina")];
    expect(roadLandExtent(cuts, 0)).toEqual({ right: -6, left: 6, parcels: ["B", "C", "D"] });
    expect(roadLandExtent(cuts, 10)).toEqual({ left: null, right: null, parcels: [] });
  });

  test("landKind: DRSI pred javnim dobrom in občino", () => {
    const p = (managers: string[], classes: string[]) => ({ managers: managers.map((m) => ({ short: m, naziv: m })), classes }) as never;
    expect(landKind(p(["DRSI"], ["javno_dobro"])).kind).toBe("DRSI");
    expect(landKind(p([], ["javno_dobro"])).kind).toBe("javno dobro");
    expect(landKind(p(["OBČINA LOŠKA DOLINA"], [])).kind).toBe("občina");
    expect(landKind(undefined).kind).toBe("drugo");
  });
});

// ------------------------------------------------------------------ graf in pisava

describe("graf", () => {
  test("pisava: č, š, ž in ≥ dajo temne piksle; niceStep; fmtNum", () => {
    const cv = new Canvas(200, 40);
    cv.text("čšž ≥ 6,4", 2, 2, "#000000", 2);
    const d = cv.png.data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 100) dark++;
    expect(dark).toBeGreaterThan(100);
    expect(niceStep(30, 10)).toBe(5);
    expect(niceStep(1.4, 5)).toBe(0.5);
    expect(fmtNum(-0.04, 1)).toBe("0,0");
    expect(fmtNum(6.44, 1)).toBe("6,4");
  });

  test("renderProfileChart: PNG z metapodatki in vrednostmi prerezov", () => {
    const b = bins({ marks: [0] });
    const edges = detectEdges(b);
    const r: ProfileResult = {
      cesta: "213", odsek: "1366", kategorija: "R1", ime: "TEST", halfWidthM: 15, stepM: null,
      sections: [{ km: 9.532, label: "km 9,532", center: { e: 1, n: 2 }, tangent: { e: 1, n: 0 }, normal: { e: 0, n: 1 }, sideLeft: "S", sideRight: "J", bins: b, edges, cuts: [], roadLand: { left: 6, right: -6, parcels: ["612/4"] }, spareLeft: 2.7, spareRight: 2.7, roadLandWidth: 12 }],
      summary: { count: 1, measured: 1, asphaltMin: 6.4, asphaltMedian: 6.4, asphaltMax: 6.4, narrowestKm: 9.532, typicalMin: 6.4, typicalMax: 6.4, typicalCount: 1, wideLimit: 9, roadLandMin: 12, roadLandMinKm: 9.532 },
      sheets: [{ name: "465_56", leto: 2025, dmrCreated: "2026-01-26", infoUrl: U("info") }],
      sources: [`${U("pofi.tif")} | Range 1× (bytes=0-7) | 0.00 MB`], fetches: [], requirement: "zahteva", note: "opomba", queriedAt: "t",
    };
    const c = renderProfileChart(r, { invocation: "eprostor profil --tocka 1 2" });
    const png = PNG.sync.read(c.png);
    expect(png.width).toBe(1600);
    const meta = readPngText(c.png);
    expect(meta.Title).toContain("km 9,532");
    expect(meta.Source).toContain("bytes=0-7");
    expect(meta.Comment).toContain("klic: eprostor profil --tocka 1 2");
    expect(meta.Comment).toContain(`asfalt ${fmtNum(edges.width!, 2)} m`);
    expect(meta.Comment).toContain("612/4");
  });

  test("summarizeFetches: vsi obsegi in skupni bajti", () => {
    const s = summarizeFetches([
      { url: U("a.tif"), range: "bytes=0-7", bytes: 8, cached: false },
      { url: U("a.tif"), range: "bytes=100-199", bytes: 100, cached: true },
      { url: U("b.laz"), range: null, bytes: 2_000_000, cached: false },
    ]);
    expect(s[0]).toBe(`${U("a.tif")} | Range 2× (bytes=0-7, 100-199) | 0.00 MB`);
    expect(s[1]).toBe(`${U("b.laz")} | cela datoteka | 2.00 MB`);
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1)

describe.skipIf(!process.env.EPROSTOR_LIVE)("profil (živo, GURS CLSS + kataster + ARSO 63)", () => {
  test("en prerez pri km 9,48 (R1-213/1366): asfalt 6–7,5 m, cestno zemljišče DRSI", async () => {
    const { EprostorClient } = await import("../src/client");
    const { ArsoClient } = await import("../src/arso");
    const { RoadsClient } = await import("../src/roads");
    const { roadProfile } = await import("../src/profile");
    const c = new EprostorClient();
    const r = await roadProfile(c, new RoadsClient(c, new ArsoClient(c)), { cesta: "213", odsek: "1366", kmFrom: 9.48, kmTo: 9.48, cacheDir: mkdtempSync(join(tmpdir(), "eprostor-live-")) });
    const s = r.sections[0]!;
    expect(r.sheets[0]!.leto).toBe(2025);
    expect(s.edges.width).toBeGreaterThan(6);
    expect(s.edges.width).toBeLessThan(7.5);
    expect(s.roadLand.parcels.length).toBeGreaterThan(0);
    expect(r.fetches.every((f) => f.range !== null || f.bytes < 50e6)).toBe(true);
  }, 300_000);
});
