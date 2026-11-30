import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { ArsoClient } from "../src/arso";
import { EprostorClient } from "../src/client";
import { formatJunction } from "../src/format";
import {
  analyzeJunction,
  bandSamples,
  chainPieces,
  fitLine,
  junctionAnnotations,
  offsetRange,
  renderJunctionMap,
  sideLabel,
  textRotation,
  type GjiLine,
  type JunctionResult,
} from "../src/junction";
import { MAX_GET_URL, WMS_CADASTRE, annotationRequest, annotationSld, buildLayerRequests, readPngText, renderMap, type Annotation, type Bbox } from "../src/map";
import { RoadsClient } from "../src/roads";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ sintetično križišče

const MAIN = { SIF_VRSTE: 1101, ATR1: 5, ATR4: "1366", OPIS: "TEST-ODSEK", MAT_ST: 5854814 };
const JP = (st: string, opis: string) => ({ SIF_VRSTE: 1101, ATR1: 10, ATR4: st, OPIS: opis, MAT_ST: 5880165 });

/** Glavna os vzdolž E (0 → 200), razdeljena v vozlišču (100, 0). Pravi osi stranskih cest: E = 95 (jug) in E = 108 (sever). */
function generalised(e0 = 0, n0 = 0): GjiLine[] {
  const lines: GjiLine[] = [
    { id: "m2", props: { ...MAIN, ATR3: 100 }, path: [[100, 0], [150, 0], [200, 0]] },
    { id: "m1", props: { ...MAIN, ATR3: 0 }, path: [[0, 0], [50, 0], [100, 0]] },
    // GJI: obe stranski osi se v zadnjih ~10 m ukrivita v isto vozlišče
    { id: "a", props: JP("729211", "BlaĹľev Ĺľleb-Farjevka"), path: [[100, 0], [95, -10], [95, -70]] },
    { id: "b", props: JP("729213", "Bukovca"), path: [[108, 70], [108, 10], [100, 0]] },
    { id: "x", props: { ...JP("1", "objekt"), SIF_VRSTE: 1102 }, path: [[100, 0], [100, 30]] },
  ];
  return lines.map((l) => ({ ...l, path: l.path.map(([e, n]) => [e! + e0, n! + n0]) }));
}

/** Sintetično križišče, premaknjeno v območje EPSG:3794. */
const E0 = 465000, N0 = 56600;

describe("križišče: geometrija", () => {
  test("fitLine (PCA) in bandSamples", () => {
    const f = fitLine([{ e: 0, n: 0 }, { e: 1, n: 1 }, { e: 2, n: 2 }]);
    expect(Math.abs(Math.abs(f.dir.e) - Math.SQRT1_2)).toBeLessThan(1e-9);
    expect(f.rmsM).toBeLessThan(1e-9);
    const s = bandSamples([[0, 0], [0, 100]], { e: 0, n: 0 }, 12, 45);
    expect(s[0]!.n).toBe(12);
    expect(s.at(-1)!.n).toBe(45);
    expect(() => fitLine([{ e: 0, n: 0 }])).toThrow(EprostorError);
  });

  test("chainPieces: kosa po ATR3 v smeri stacionaže", () => {
    const [c] = chainPieces(generalised().filter((l) => l.id.startsWith("m")));
    expect(c!.path[0]).toEqual([0, 0]);
    expect(c!.path.at(-1)).toEqual([200, 0]);
    expect(c!.lines.map((l) => l.id)).toEqual(["m1", "m2"]);
  });

  test("generalizirano vozlišče: zamik 13 m, strani, koti", () => {
    const j = analyzeJunction(generalised(), { e: 100, n: 0 });
    expect(j.singleNode).toBe(true);
    expect(j.main.ids).toEqual(["m1", "m2"]);
    expect(j.sides.length).toBe(2);
    const [a, b] = [j.sides.find((s) => s.stevilka === "729211")!, j.sides.find((s) => s.stevilka === "729213")!];
    expect(a.ime).toBe("Blažev žleb-Farjevka");
    expect(sideLabel(a)).toBe("JP 729211 Blažev žleb–Farjevka");
    expect(a.fit.intersection.e).toBeCloseTo(95, 1);
    expect(b.fit.intersection.e).toBeCloseTo(108, 1);
    expect(a.fit.side).toBe("desno");
    expect(b.fit.side).toBe("levo");
    expect(a.fit.angleDeg).toBeCloseTo(90, 0);
    expect(j.offsetM).toBeCloseTo(13, 1);
    expect(j.bands[2]!.offsetM).toBeCloseTo(13, 1);
    expect(j.offsetMinM).toBeLessThanOrEqual(13);
    expect(j.offsetMaxM).toBeGreaterThanOrEqual(13);
    expect(j.warnings).toEqual([]);
    expect(offsetRange({ offsetMinM: 11.2, offsetMaxM: 14.5 })).toBe("11–15");
  });

  test("ločeni priključki (pravo zamaknjeno križišče v GJI)", () => {
    const lines: GjiLine[] = [
      { id: "m", props: { ...MAIN, ATR3: 0 }, path: [[0, 0], [95, 0], [108, 0], [200, 0]] },
      { id: "a", props: JP("1", "A"), path: [[95, 0], [95, -60]] },
      { id: "b", props: JP("2", "B"), path: [[108, 0], [108, 60]] },
    ];
    const j = analyzeJunction(lines, { e: 100, n: 5 });
    expect(j.singleNode).toBe(false);
    expect(j.offsetM).toBeCloseTo(13, 1);
    expect(j.offsetMinM).toBeCloseTo(13, 1);
    expect(j.node.e).toBeCloseTo(101.5, 1);
  });

  test("le ena stranska cesta → napaka", () => {
    const lines = generalised().filter((l) => l.id !== "b");
    expect(() => analyzeJunction(lines, { e: 100, n: 0 })).toThrow(/vsaj dvema/);
  });

  test("textRotation: napis nikoli na glavo", () => {
    expect(textRotation({ e: 1, n: 0 })).toBe(0);
    expect(textRotation({ e: -1, n: 0 })).toBe(0);
    expect(textRotation({ e: 1, n: -1 })).toBe(45);
  });
});

// ------------------------------------------------------------------ SLD anotacij

describe("anotacije: inline SLD", () => {
  const anns: Annotation[] = [
    { type: "line", coords: [[465057.26, 56652.97], [465088.92, 56634.32]], label: "R1-213 & <x> čšž", color: "#ffdd00", width: 6 },
    { type: "line", coords: [[465000, 56600], [465010, 56610]], color: "#ffffff", width: 2, dash: [10, 6] },
    { type: "point", coords: [[465090, 56630]], color: "#ff3b30", size: 16 },
    { type: "point", coords: [[465095, 56630]], color: "#ff3b30", size: 16 },
    { type: "polygon", coords: [[465000, 56600], [465010, 56600], [465010, 56610]], color: "#00e5ff", fill: "#00e5ff", fillOpacity: 0.1 },
  ];

  test("ena pravila na slog, filter po sid, ubežni znaki, brez srsName", () => {
    const sld = annotationSld(anns);
    expect(sld).toContain("<lbl>R1-213 &amp; &lt;x&gt; čšž</lbl>");
    expect(sld).not.toContain("srsName");
    expect(sld.match(/<FeatureTypeStyle>/g)!.length).toBe(4); // obe točki imata isti slog
    expect(sld.match(/<sid>s2<\/sid>/g)!.length).toBe(2);
    expect(sld).toContain('<CssParameter name="stroke-dasharray">10 6</CssParameter>');
    expect(sld).toContain("<WellKnownName>circle</WellKnownName>");
    expect(sld).toContain("<gml:LinearRing><gml:coordinates>465000,56600 465010,56600 465010,56610 465000,56600</gml:coordinates>");
    expect(sld).toContain('<CssParameter name="font-family">SansSerif</CssParameter>');
    expect(sld).toContain("<LinePlacement>");
    expect(() => annotationSld([{ type: "line", coords: [[1, 2]] }])).toThrow(/vsaj 2/);
    expect(() => annotationSld([{ type: "point", coords: [[45.6, 14.5]] }])).toThrow(/WGS84/);
    expect(() => annotationSld([{ type: "point", coords: [[465000, 56600]], color: "red" }])).toThrow(/#rrggbb/);
  });

  test("GetMap samo s SLD_BODY (brez LAYERS/STYLES); predolg URL → POST", () => {
    const b: Bbox = [464890, 56514, 465300, 56744];
    const r = annotationRequest(anns, b, 1800, 1010, "GJI");
    const u = new URL(r.url);
    expect(r.url.startsWith(WMS_CADASTRE)).toBe(true);
    expect(u.searchParams.has("LAYERS")).toBe(false);
    expect(u.searchParams.has("STYLES")).toBe(false);
    expect(u.searchParams.get("SLD_BODY")).toBe(annotationSld(anns));
    expect(r.postBody).toBeUndefined();
    const many: Annotation[] = Array.from({ length: 80 }, (_, i) => ({ type: "point", coords: [[465000 + i, 56600]], label: `točka ${i}` }));
    const p = annotationRequest(many, b, 1800, 1010);
    expect(p.sourceUrl!.length).toBeGreaterThan(MAX_GET_URL);
    expect(new URL(p.url).searchParams.has("SLD_BODY")).toBe(false);
    expect(new URL(p.url).searchParams.get("WIDTH")).toBe("1800");
    expect(new URLSearchParams(p.postBody!).get("SLD_BODY")).toBe(annotationSld(many));
    const reqs = buildLayerRequests({ extent: { bbox: b }, annotations: anns }, b, 100, 100, []);
    expect(reqs.at(-1)!.name).toContain("anotacije VO (inline SLD)");
  });
});

// ------------------------------------------------------------------ slika in metapodatki (lažni strežnik)

function solid(w: number, h: number): Buffer {
  const p = new PNG({ width: w, height: h });
  p.data.fill(255);
  return PNG.sync.write(p);
}

function fakeImages() {
  const calls: { url: URL; method: string; body?: string }[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    const w = Number(url.searchParams.get("WIDTH")), h = Number(url.searchParams.get("HEIGHT"));
    return new Response(new Uint8Array(solid(w, h)), { headers: { "content-type": "image/png" } });
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

function junctionResult(): JunctionResult {
  const g = analyzeJunction(generalised(E0, N0), { e: E0 + 100, n: N0 });
  return {
    ...g,
    input: { e: E0 + 100, n: N0 },
    label: null,
    radiusM: 60,
    station: { kategorija: "R1", cesta: "213", odsek: "1366", ime: "TEST", nodeKm: 9.532, intersectionsKm: [9.527, 9.54] },
    gjiStacNodeM: 100,
    mainLabel: "R1-213 (odsek 1366)",
    sideLabels: g.sides.map(sideLabel),
    sourceUrl: "https://storitve.eprostor.gov.si/ows-pub-wms/wms?REQUEST=GetFeatureInfo",
    note: "opomba",
  };
}

describe("križišče: slika in metapodatki", () => {
  test("junctionAnnotations: osi, presečišči, kotirna črta, km", () => {
    const j = junctionResult();
    const anns = junctionAnnotations(j, [E0, N0 - 60, E0 + 200, N0 + 60], 1000);
    const labels = anns.map((a) => a.label).filter(Boolean);
    expect(labels).toContain("R1-213 (odsek 1366)");
    expect(labels).toContain("JP 729211 Blažev žleb–Farjevka");
    expect(labels.some((l) => /^zamik ≈ \d+(–\d+)? m$/.test(l!))).toBe(true);
    expect(labels).toContain("km 9,53");
    expect(anns.filter((a) => a.type === "point" && a.color === "#ff3b30").length).toBe(2);
    expect(anns.filter((a) => a.dash).length).toBe(2);
    expect(() => annotationSld(anns)).not.toThrow();
    expect(formatJunction(j)).toContain("isto točko");
  });

  test("renderJunctionMap: brez poudarka in stavb, anotacije zadnje, metapodatki z izračuni", async () => {
    const { fetch, calls } = fakeImages();
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const j = junctionResult();
    const m = await renderJunctionMap(c, j, { bbox: [E0, N0 - 60, E0 + 200, N0 + 60], width: 400, invocation: "eprostor krizisce --tocka 100 0" });
    expect(m.layers.length).toBe(3);
    expect(m.layers[1]).toBe("kataster: parcele, številke parcel (GURS)");
    expect(m.layers[2]).toContain("anotacije VO (inline SLD), geometrije iz GURS GJI CESTE_L (ID m1, m2, a, b");
    expect(calls.every((x) => !x.url.searchParams.get("SLD_BODY")?.includes("EID_PARCELA"))).toBe(true);
    const t = readPngText(m.png);
    expect(t.Title).toBe("Zamaknjeno križišče R1-213 (odsek 1366), km 9,53");
    expect(t.Description).toContain("zamikom ≈");
    expect(t.Comment).toContain("klic: eprostor krizisce --tocka 100 0");
    expect(t.Comment).toContain("zamik (os GJI): 13 m");
    expect(t.Comment).toContain("vozlišče km 9.532");
    expect(t.Comment).toContain("generalizacija GJI");
    expect(t.Comment).toContain("poudarjene parcele (EID): brez");
    expect(t.Comment).toMatch(/anotacije: \d+ \(napisi: .*Blažev žleb–Farjevka/);
    expect(t.Source!.split("\n").at(-1)).toContain("slog: inline SLD (anotacije)");
    expect(t.Copyright).toContain("GURS (CC BY 4.0)");
  });

  test("renderMap: anotacije prek POST, ko je URL predolg", async () => {
    const { fetch, calls } = fakeImages();
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const many: Annotation[] = Array.from({ length: 80 }, (_, i) => ({ type: "point", coords: [[465000 + i, 56600]], label: `točka ${i}` }));
    const m = await renderMap(c, { extent: { bbox: [464900, 56500, 465200, 56700] }, width: 300, annotations: many, provenance: { invocation: "x", extra: { izračun: "čšž" } } });
    const post = calls.find((x) => x.method === "POST")!;
    expect(new URLSearchParams(post.body!).get("SLD_BODY")).toContain("točka 79");
    expect(m.requests.at(-1)!.method).toBe("POST");
    const t = readPngText(m.png);
    expect(t.Source).toContain("poslano kot POST");
    expect(t.Comment).toContain("izračun: čšž");
  });

  test("CLI in MCP vedno podata klic (invocation) za metapodatke slike", () => {
    for (const f of ["src/cli.ts", "src/index.ts"]) {
      const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
      const calls = src.split(/render(?:Junction)?Map\(client,/).slice(1);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const c of calls) expect(c.slice(0, 1500)).toMatch(/invocation:/);
    }
  });
});

// ------------------------------------------------------------------ živo

describe.skipIf(!process.env.EPROSTOR_LIVE)("križišče (živo, GURS + ARSO)", () => {
  const client = new EprostorClient();
  const roads = new RoadsClient(client, new ArsoClient(client));

  test("Babno Polje: R1 213/1366, JP 729211 in 729213, zamik 8–20 m, km 9,53", async () => {
    const j = await roads.junctionOffset({ x: 465088.92, y: 56634.32 });
    expect(j.main.stevilka).toBe("1366");
    expect(j.sides.map((s) => s.stevilka).sort()).toEqual(["729211", "729213"]);
    expect(j.sides.every((s) => s.upravljavec === "Občina Loška dolina")).toBe(true);
    expect(j.singleNode).toBe(true);
    expect(j.offsetM).toBeGreaterThan(8);
    expect(j.offsetM).toBeLessThan(20);
    expect(Math.abs(j.station!.nodeKm - 9.53)).toBeLessThan(0.05);
    expect(j.gjiStacNodeM).toBe(9532);
    expect(j.mainLabel).toBe("R1-213 (odsek 1366)");
    expect(j.sideLabels).toContain("JP 729211 Blažev žleb–Farjevka");
  }, 60_000);

  test("sloj anotacij vrne PNG z narisano črto", async () => {
    const b: Bbox = [465000, 56580, 465150, 56700];
    const r = annotationRequest([{ type: "line", coords: [[465028.88, 56670.06], [465088.92, 56634.32], [465119.82, 56616.25]], color: "#ffdd00", width: 6, label: "R1-213 čšž" }], b, 300, 240);
    const { bytes } = await client.fetchBinary(r.url);
    const p = PNG.sync.read(Buffer.from(bytes));
    let yellow = 0;
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i]! > 230 && p.data[i + 1]! > 200 && p.data[i + 2]! < 60 && p.data[i + 3]! > 200) yellow++;
    expect(yellow).toBeGreaterThan(300);
  }, 60_000);
});
