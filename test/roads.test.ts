import { describe, expect, test } from "bun:test";
import { ArsoClient } from "../src/arso";
import { EprostorClient } from "../src/client";
import { formatRoadsNear, formatStation, formatTraffic } from "../src/format";
import { ARSO_MAPSERVER, buildLayerRequests } from "../src/map";
import {
  RoadsClient,
  TRAFFIC_LAYERS,
  VERIFIED_CATEGORY_CODES,
  categoryLabel,
  dedupeGjiRoads,
  gjiFeatureInfoUrl,
  gjiWindowParams,
  groupSections,
  lengthInBbox,
  managerLabel,
  pathLength,
  pointAlongPath,
  projectPointToPath,
  repairMojibake,
  stationFromPath,
  trafficTrend,
  type GjiRoad,
  type TrafficRow,
} from "../src/roads";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno: lažji fetch

type Req = { url: URL; method: string; params: URLSearchParams };
type Handler = (r: Req) => { status?: number; body: string | object };

function fakeFetch(handler: Handler) {
  const reqs: Req[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? "GET";
    const params = method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : url.searchParams;
    const r: Req = { url, method, params };
    reqs.push(r);
    const res = handler(r);
    const body = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(body, { status: res.status ?? 200 });
  };
  return { fetch: fn as unknown as typeof fetch, reqs };
}

function clients(handler: Handler) {
  const f = fakeFetch(handler);
  const client = new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 });
  const arso = new ArsoClient(client);
  return { client, arso, roads: new RoadsClient(client, arso), reqs: f.reqs };
}

/** Sintetični odsek: dva pododseka; drugi ima geometrijo dolžine 100 m, a stacionažo 200 m (raztezek 2×). */
const SUB1 = { zapst: 1, stacZac: 0, stacKon: 100, path: [[0, 0], [100, 0]] };
const SUB2 = { zapst: 2, stacZac: 100, stacKon: 300, path: [[100, 0], [100, 50], [150, 50]] };

function sectionFeatures() {
  const attrs = (s: typeof SUB1) => ({ KATEGORIJA: "R1", CESTA: "213", ODSEK: "1366", ODSEK_IME: "TEST-ODSEK", DOLZ_ODS: 310, DOLZ_GRF: 300, ZAPST: s.zapst, PODOD_IME: " ", STAC_ZAC: s.stacZac, STAC_KON: s.stacKon });
  return {
    features: [
      { attributes: attrs(SUB1), geometry: { paths: [SUB1.path] } },
      { attributes: attrs(SUB2), geometry: { paths: [SUB2.path] } },
    ],
    fields: [],
  };
}

// ------------------------------------------------------------------ čista geometrija

describe("roads: geometrija", () => {
  test("pathLength in projectPointToPath", () => {
    expect(pathLength(SUB2.path)).toBe(100);
    const p = projectPointToPath({ e: 50, n: 10 }, SUB1.path);
    expect(p.distanceM).toBe(10);
    expect(p.alongM).toBe(50);
    expect(p.point).toEqual({ e: 50, n: 0 });
    const q = projectPointToPath({ e: 120, n: 60 }, SUB2.path);
    expect(q.alongM).toBeCloseTo(70, 6);
    expect(q.distanceM).toBeCloseTo(10, 6);
    // pred začetkom: pripne na prvo točko
    const r = projectPointToPath({ e: -30, n: 40 }, SUB1.path);
    expect(r.alongM).toBe(0);
    expect(r.distanceM).toBe(50);
  });

  test("stationFromPath: STAC raztezek (100 m geometrije = 200 m stacionaže)", () => {
    expect(stationFromPath(SUB1, 50)).toBe(50);
    expect(stationFromPath(SUB2, 0)).toBe(100);
    expect(stationFromPath(SUB2, 50)).toBe(200);
    expect(stationFromPath(SUB2, 100)).toBe(300);
    expect(stationFromPath(SUB2, 999)).toBe(300);
  });

  test("pointAlongPath: inverz projekcije", () => {
    expect(pointAlongPath(SUB2.path, 0)).toEqual({ e: 100, n: 0 });
    expect(pointAlongPath(SUB2.path, 50)).toEqual({ e: 100, n: 50 });
    expect(pointAlongPath(SUB2.path, 70)).toEqual({ e: 120, n: 50 });
    expect(pointAlongPath(SUB2.path, 500)).toEqual({ e: 150, n: 50 });
    for (const along of [0, 10, 33.3, 99]) {
      const pt = pointAlongPath(SUB2.path, along);
      expect(projectPointToPath(pt, SUB2.path).alongM).toBeCloseTo(along, 6);
    }
    expect(() => pointAlongPath([], 1)).toThrow(EprostorError);
  });

  test("lengthInBbox: Liang–Barsky", () => {
    const b: [number, number, number, number] = [0, 0, 100, 100];
    expect(lengthInBbox([[-50, 50], [150, 50]], b)).toBe(100);
    expect(lengthInBbox([[10, 10], [20, 10]], b)).toBe(10);
    expect(lengthInBbox([[200, 200], [300, 300]], b)).toBe(0);
    expect(lengthInBbox([[0, -100], [0, 100], [100, 100]], b)).toBe(200);
  });
});

describe("roads: GJI okno, kategorije, dedupe", () => {
  test("gjiWindowParams: 1 px = radius/25 m", () => {
    const w = gjiWindowParams({ e: 465000, n: 56500 }, 250);
    expect(w.bbox).toEqual([464750, 56250, 465250, 56750]);
    expect(w.width).toBe(50);
    expect(w.height).toBe(50);
    expect(w.x).toBe(25);
    expect(w.y).toBe(25);
    expect(w.buffer).toBe(25);
    expect(w.mPerPx).toBe(10);
    expect(gjiWindowParams({ e: 0, n: 0 }, 400).mPerPx).toBe(16);
    expect(() => gjiWindowParams({ e: 0, n: 0 }, 0)).toThrow(EprostorError);
    const u = new URL(gjiFeatureInfoUrl({ e: 465000, n: 56500 }, 250));
    expect(u.host).toBe("storitve.eprostor.gov.si");
    expect(u.searchParams.get("REQUEST")).toBe("GetFeatureInfo");
    expect(u.searchParams.get("QUERY_LAYERS")).toBe("SI.GURS.KGI:CESTE_L");
    expect(u.searchParams.get("BBOX")).toBe("464750,56250,465250,56750");
    expect(u.searchParams.get("BUFFER")).toBe("25");
    expect(u.searchParams.get("INFO_FORMAT")).toBe("application/json");
  });

  test("categoryLabel / managerLabel", () => {
    expect(categoryLabel(5)).toMatch(/^R1/);
    expect(categoryLabel(10)).toMatch(/^JP/);
    expect(categoryLabel(17)).toMatch(/gozdna/);
    expect(categoryLabel(42)).toBe("koda 42");
    expect(categoryLabel(null)).toBe("koda –");
    expect(VERIFIED_CATEGORY_CODES.has(5)).toBe(true);
    expect(VERIFIED_CATEGORY_CODES.has(9)).toBe(false);
    expect(managerLabel(5880165)).toBe("Občina Loška dolina");
    expect(managerLabel("5854814")).toMatch(/DRSI/);
    expect(managerLabel("1")).toBeNull();
    expect(managerLabel(null)).toBeNull();
  });

  test("repairMojibake", () => {
    expect(repairMojibake("BlaĹľev Ĺľleb-Farjevka")).toBe("Blažev žleb-Farjevka");
    expect(repairMojibake("Pot na PoĹžariĹˇÄŤe (del)")).toBe("Pot na Požarišče (del)");
    expect(repairMojibake("Cesta v žleb")).toBe("Cesta v žleb");
  });

  test("dedupeGjiRoads: mojibake dvojnik se združi, dolžine seštejejo", () => {
    const row = (ime: string, len: number, idUpr: string): GjiRoad => ({
      sifVrste: 1101, kategorijaKoda: 10, kategorija: categoryLabel(10), stevilka: "729211", ime, upravljavecMaticna: "5880165", upravljavec: "Občina Loška dolina", stacZacM: null, ccKlas: 21120, idUpr, lengthInWindowM: len,
    });
    const out = dedupeGjiRoads([row("Blažev žleb-Farjevka", 100.4, "A"), row("BlaĹľev Ĺľleb-Farjevka", 50.2, "B"), { ...row("x", 5, "C"), stevilka: "729212", kategorijaKoda: 5 }]);
    expect(out.length).toBe(2);
    expect(out[0]!.kategorijaKoda).toBe(5);
    expect(out[1]!.ime).toBe("Blažev žleb-Farjevka");
    expect(out[1]!.lengthInWindowM).toBe(150.6);
    expect(out[1]!.idUpr).toBe("A");
  });
});

describe("roads: promet", () => {
  const row = (year: number, pldp: number | null, layerId = 0): TrafficRow => ({ year, label: String(year), layerId, cesta: "213", odsek: "1366", odsekIme: null, stm: 384, imeStm: "MP", pldp, mo: null, oa: null, bus: null, lt: null, st: null, tt: null, tp: null, tpp: null });

  test("trafficTrend", () => {
    expect(trafficTrend([])).toMatch(/Ni podatkov/);
    expect(trafficTrend([row(2023, 576)])).toMatch(/le eno leto/);
    const t = trafficTrend([row(2023, 576), row(2008, 530), row(2019, 609)]);
    expect(t).toContain("2008: 530 → 2023: 576");
    expect(t).toContain("+9 %");
    expect(t).toContain("najvišji 2019: 609");
    expect(trafficTrend([row(2008, 600), row(2023, 300)])).toContain("upad -50 %");
    expect(TRAFFIC_LAYERS.find((l) => l.year === 2023)!.layerId).toBe(447);
    expect(TRAFFIC_LAYERS.some((l) => l.year === 2017)).toBe(false);
  });

  test("trafficCounts: vzporedne poizvedbe, 2013/14 izpuščen ob 2014, prazna leta izpuščena", async () => {
    const { roads, reqs } = clients(({ url }) => {
      const id = Number(url.pathname.split("/").at(-2));
      if (id === 258) return { body: { features: [{ attributes: { CESTA: "213", ODSEK: "1366", PLDP: 500 } }] } };
      if (id === 256) return { body: { features: [{ attributes: { CESTA: "213", ODSEK: "1366", PLDP: 515, STM: 384, IME_STM: "MP Babno Polje" } }] } };
      if (id === 447) return { body: { features: [{ attributes: { CESTA: "213", ODSEK: "1366", PLDP: 576.0, OA: 492.0 } }] } };
      return { body: { features: [] } };
    });
    const t = await roads.trafficCounts({ cesta: "213", odsek: "1366" });
    expect(reqs.length).toBe(TRAFFIC_LAYERS.length);
    expect(reqs[0]!.params.get("where")).toBe("CESTA='213' AND ODSEK='1366'");
    expect(t.rows.map((r) => r.year)).toEqual([2014, 2023]);
    expect(t.rows[1]!.pldp).toBe(576);
    expect(t.trend).toContain("2014: 515 → 2023: 576");
    const md = formatTraffic(t);
    expect(md).toContain("| 2023 | 576 |");
    expect(md).toContain("384 MP Babno Polje");
    const only = await roads.trafficCounts({ cesta: "213", odsek: "1366", years: [2013] });
    expect(only.rows.map((r) => r.layerId)).toEqual([258]);
    await expect(roads.trafficCounts({ cesta: "213", odsek: "1366", years: [2017] })).rejects.toThrow(EprostorError);
  });
});

describe("roads: odseki in stacionaža (lažni ARSO)", () => {
  const handler: Handler = ({ url }) => {
    if (url.pathname.endsWith("/63/query")) return { body: sectionFeatures() };
    return { status: 404, body: "ni" };
  };

  test("groupSections", () => {
    const fc = sectionFeatures();
    const list = groupSections(fc.features.map((f) => ({ attrs: f.attributes, path: f.geometry.paths[0]! })));
    expect(list.length).toBe(1);
    expect(list[0]!.dolzinaM).toBe(310);
    expect(list[0]!.stacMaxM).toBe(300);
    expect(list[0]!.subsegments.map((s) => s.zapst)).toEqual([1, 2]);
  });

  test("stationAtPoint: najbližji pododsek, STAC raztezek, WGS84 vhod", async () => {
    const { roads, reqs } = clients(handler);
    const s = await roads.stationAtPoint({ x: 120, y: 60 }, 500);
    expect(reqs[0]!.params.get("returnGeometry")).toBe("true");
    expect(reqs[0]!.params.get("outSR")).toBe("3794");
    expect(reqs[0]!.params.get("distance")).toBe("500");
    expect(reqs[0]!.params.get("geometry")).toBe("120,60");
    expect(s.cesta).toBe("213");
    expect(s.zapst).toBe(2);
    expect(s.stacM).toBe(240); // along 70 m od 100 m → 100 + 0.7 × 200
    expect(s.stacKm).toBe(0.24);
    expect(s.distanceM).toBe(10);
    expect(s.pointOnRoad).toEqual({ e: 120, n: 50 });
    expect(formatStation(s)).toContain("km 0,240");
    expect(formatStation(s)).toContain("R1 213, odsek 1366 TEST-ODSEK, km 0,240");
  });

  test("stationAtPoint: brez ceste v polmeru", async () => {
    const { roads } = clients(() => ({ body: { features: [] } }));
    await expect(roads.stationAtPoint({ x: 1, y: 1 })).rejects.toThrow(/ni državne ceste/);
  });

  test("pointAtStation: inverz, meje in predpomnilnik", async () => {
    const { roads, reqs } = clients(handler);
    const p = await roads.pointAtStation({ cesta: "213", odsek: "1366", km: 0.24 });
    expect(p.e).toBe(120);
    expect(p.n).toBe(50);
    expect(p.subsegment.zapst).toBe(2);
    const q = await roads.pointAtStation({ cesta: "213", odsek: "1366", m: 100 });
    expect([1, 2]).toContain(q.subsegment.zapst);
    expect(q.e).toBe(100);
    expect(q.n).toBe(0);
    expect(reqs.length).toBe(1); // drugi klic iz predpomnilnika
    await expect(roads.pointAtStation({ cesta: "213", odsek: "1366", km: 0.5 })).rejects.toThrow(/0–300 m.*DOLZ_ODS 310/);
    await expect(roads.pointAtStation({ cesta: "213", odsek: "1366" })).rejects.toThrow(EprostorError);
  });

  test("roadsNear: GetFeatureInfo, dolžina v oknu, dedupe", async () => {
    const line = (coords: number[][], props: Record<string, unknown>) => ({ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: props });
    const { roads, reqs } = clients(({ url }) => {
      if (url.searchParams.get("REQUEST") === "GetFeatureInfo") {
        return {
          body: {
            type: "FeatureCollection",
            features: [
              line([[464000, 56500], [466000, 56500]], { ID_UPR: "36497", SIF_VRSTE: 1101, CC_KLAS: 21110, ATR1: 5, ATR3: 9532, ATR4: "1366", OPIS: "PUDOB-BABNO POLJE", MAT_ST: 5854814 }),
              line([[465000, 56500], [465000, 56600]], { ID_UPR: "OC065_1", SIF_VRSTE: 1101, CC_KLAS: 21120, ATR1: 10, ATR4: "729211", OPIS: "Blažev žleb", MAT_ST: 5880165 }),
              line([[465000, 56600], [465000, 56650]], { ID_UPR: "OC065_2", SIF_VRSTE: 1101, CC_KLAS: 21120, ATR1: 10, ATR4: "729211", OPIS: "BlaĹľev Ĺľleb", MAT_ST: 5880165 }),
            ],
          },
        };
      }
      return { status: 404, body: "ni" };
    });
    const r = await roads.roadsNear({ x: 465000, y: 56500 }, 250);
    expect(reqs[0]!.url.searchParams.get("WIDTH")).toBe("50");
    expect(r.items.length).toBe(2);
    expect(r.items[0]!.kategorija).toMatch(/^R1/);
    expect(r.items[0]!.lengthInWindowM).toBe(500);
    expect(r.items[0]!.upravljavec).toBe("Republika Slovenija (DRSI)");
    expect(r.items[0]!.stacZacM).toBe(9532);
    expect(r.items[1]!.ime).toBe("Blažev žleb");
    expect(r.items[1]!.lengthInWindowM).toBe(150);
    const md = formatRoadsNear(r, VERIFIED_CATEGORY_CODES);
    expect(md).toContain("Občina Loška dolina");
    expect(md).not.toContain(" *");
  });

  test("eprostor_map: roads doda sloj GJI", () => {
    const b: [number, number, number, number] = [0, 0, 100, 100];
    const reqs = buildLayerRequests({ extent: { bbox: b }, roads: true }, b, 100, 100, []);
    const gji = reqs.find((r) => r.name.includes("GJI"));
    expect(gji).toBeDefined();
    expect(new URL(gji!.url).searchParams.get("LAYERS")).toBe("SI.GURS.KGI:CESTE_L");
    expect(reqs.indexOf(gji!)).toBeLessThan(reqs.findIndex((r) => r.name.startsWith("kataster")));
    expect(buildLayerRequests({ extent: { bbox: b } }, b, 100, 100, []).some((r) => r.name.includes("GJI"))).toBe(false);
  });
});

// ------------------------------------------------------------------ živo

describe.skipIf(!process.env.EPROSTOR_LIVE)("roads (živo, ARSO + GURS)", () => {
  const client = new EprostorClient();
  const arso = new ArsoClient(client, ARSO_MAPSERVER);
  const roads = new RoadsClient(client, arso);

  test("stacionaža parcele 610/9 ≈ km 9,5 na R1 213/1366", async () => {
    const s = await roads.stationAtPoint({ ko: "babno polje", stParcele: "610/9" });
    expect(s.kategorija).toBe("R1");
    expect(s.cesta).toBe("213");
    expect(s.odsek).toBe("1366");
    expect(Math.abs(s.stacKm - 9.5)).toBeLessThan(0.1);
    expect(s.distanceM).toBeLessThan(100);
  }, 60_000);

  test("točka pri km 9,517 blizu vaškega jedra; pododseki se stikajo", async () => {
    const p = await roads.pointAtStation({ cesta: "213", odsek: "1366", km: 9.517 });
    expect(Math.hypot(p.e - 465052, p.n - 56602)).toBeLessThan(60);
    const [s] = await roads.stateRoadSections({ cesta: "213", odsek: "1366" });
    expect(s!.subsegments.length).toBe(14);
    expect(s!.dolzinaM).toBe(10357);
    for (let i = 1; i < s!.subsegments.length; i++) {
      const prev = s!.subsegments[i - 1]!.path.at(-1)!, next = s!.subsegments[i]!.path[0]!;
      expect(Math.hypot(prev[0]! - next[0]!, prev[1]! - next[1]!)).toBeLessThan(1);
    }
  }, 60_000);

  test("PLDP 2023 = 576", async () => {
    const t = await roads.trafficCounts({ cesta: "213", odsek: "1366", years: [2019, 2023] });
    expect(t.rows.find((r) => r.year === 2023)!.pldp).toBe(576);
    expect(t.rows.length).toBe(2);
  }, 60_000);

  test("ceste v vasi: JP Občine Loška dolina", async () => {
    const r = await roads.roadsNear({ x: 464900, y: 56500 }, 400);
    expect(r.items.some((x) => x.kategorijaKoda === 10 && x.upravljavec === "Občina Loška dolina")).toBe(true);
    expect(r.items.some((x) => x.stevilka === "1366")).toBe(true);
  }, 60_000);
});
