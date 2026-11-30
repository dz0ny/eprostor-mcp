import { describe, expect, test } from "bun:test";
import { PNG } from "pngjs";
import { ArsoCatalog } from "../src/arsoCatalog";
import { EprostorClient } from "../src/client";
import { formatVvo } from "../src/format";
import { readPngText } from "../src/map";
import { VVO_SOURCES, findVvo, overlapArea, pointInRings, renderVvoMap } from "../src/vvo";

type Req = { url: URL; method: string; params: URLSearchParams };
type Res = { status?: number; body: string | object | Buffer };

function setup(handler: (r: Req) => Res) {
  const reqs: Req[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? "GET";
    const params = method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : url.searchParams;
    const r = { url, method, params };
    reqs.push(r);
    const res = handler(r);
    const body = Buffer.isBuffer(res.body) ? new Uint8Array(res.body) : typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(body, { status: res.status ?? 200 });
  };
  const client = new EprostorClient({ fetch: fn as unknown as typeof fetch, minIntervalMs: 0 });
  return { client, catalog: new ArsoCatalog(client, { retryDelayMs: 0 }), reqs };
}

const GATEWAY_504 = "<html><body><h1>504 Gateway Time-out</h1></body></html>";
const SQ = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
const RING_1322 = [[464200, 56300], [464300, 56300], [464300, 56350], [464200, 56350], [464200, 56300]];
const PARCEL_FC = {
  type: "FeatureCollection",
  features: [{ type: "Feature", id: "PARCELE.1", geometry: { type: "Polygon", coordinates: [RING_1322] }, properties: { EID: "100100000273804200", KO_ID: 1651, NAZIV: "1651 BABNO POLJE", ST_PARCELE: "1322", POVRSINA: 5000, E_CEN: 464250, N_CEN: 56325 } }],
};
const fc = (features: object[]) => ({ type: "FeatureCollection", features });

function gurs(r: Req): Res | null {
  const t = r.params.get("typeName") ?? r.params.get("LAYERS") ?? "";
  if (t.endsWith(":PARCELE")) return { body: PARCEL_FC };
  if (t.endsWith("PARCELE_X_RPE_OBCINE")) return { body: fc([{ type: "Feature", id: "R", geometry: null, properties: { RPE_OBCINE_NAZIV: "Loška dolina" } }]) };
  if (t.endsWith("KATASTRSKE_OBCINE")) {
    const ko = { type: "Feature", id: "KO.1", geometry: { type: "Polygon", coordinates: [[[462502, 52869], [466498, 52869], [466498, 59534], [462502, 59534], [462502, 52869]]] }, properties: { KO_ID: 1651, NAZIV: "BABNO POLJE" } };
    return { body: fc([ko]) };
  }
  return null;
}

const AGLO = { fields: [], features: [{ attributes: { AGLO_IME: "BABNO POLJE", VVO: 1 } }] };

describe("vvo: geometrija", () => {
  test("pointInRings: notri, zunaj, luknja", () => {
    expect(pointInRings(50, 50, [SQ])).toBe(true);
    expect(pointInRings(150, 50, [SQ])).toBe(false);
    const hole = [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]];
    expect(pointInRings(50, 50, [SQ, hole])).toBe(false);
  });

  test("overlapArea: polovica kvadrata 100 × 100 m", () => {
    const half = [[50, -10], [200, -10], [200, 200], [50, 200], [50, -10]];
    const o = overlapArea([SQ], [half]);
    expect(Math.abs(o.m2 - 5000)).toBeLessThan(150);
    expect(o.share).toBeCloseTo(0.5, 1);
    expect(overlapArea([SQ], [[[500, 500], [600, 500], [600, 600], [500, 500]]]).m2).toBe(0);
  });
});

describe("findVvo: vrstni red strategije (lažni fetch)", () => {
  test("GeoHub DRSV odgovori za KO: cone brez preseka s poligonom KO izpadejo; oznaka in datum", async () => {
    const { client, catalog, reqs } = setup((r) => {
      const g = gurs(r);
      if (g) return g;
      const p = r.url.pathname;
      if (r.url.host === "geohub.gov.si") {
        if (r.params.get("returnCountOnly")) return { body: { count: 1 } };
        if (p.endsWith("/5362/query"))
          return {
            body: {
              fields: [],
              features: [
                { attributes: { VVO_ID: "SIOBC4094_155", VVO_IME: "Obrh", REZIM_IME: "II. varstveni režim", VODOVARSTV: 4094, DAT_ZAC: 1023231600000, OPOMBE: " " }, geometry: { rings: [[[464000, 56000], [466000, 56000], [466000, 58000], [464000, 58000], [464000, 56000]]] } },
                { attributes: { VVO_ID: "X", VVO_IME: "Zunaj", REZIM_IME: "III. varstveni režim" }, geometry: { rings: [[[470000, 50000], [471000, 50000], [471000, 51000], [470000, 50000]]] } },
              ],
            },
          };
        return { body: { fields: [], features: [] } };
      }
      if (p.endsWith("/40/query")) return { body: AGLO };
      return { status: 504, body: GATEWAY_504 };
    });
    const r = await findVvo(client, catalog, { ko: 1651 });
    expect(r.status).toBe("najdeno");
    expect(r.source!.service).toBe("geohub:DRSV/Varstvo_voda/MapServer");
    expect(r.zones).toHaveLength(1);
    expect(r.zones[0]).toMatchObject({ nivo: "občinski", layerId: 5362, ime: "Obrh", vvoId: "SIOBC4094_155", rezim: "II. varstveni režim", oznaka: "4094", datumZac: "2002-06-05", opombe: null });
    expect(Math.abs(r.zones[0]!.presekM2! - 4_000_000)).toBeLessThan(80_000); // mreža ~26 m pri KO
    const gh = reqs.filter((x) => x.url.host === "geohub.gov.si");
    expect(gh[0]!.url.pathname).toBe("/ags/rest/services/DRSV/Varstvo_voda/MapServer/5361/query");
    expect(gh.filter((x) => !x.params.get("returnCountOnly")).map((x) => x.url.pathname.split("/")[7])).toEqual(["5361", "5362", "5363", "5364"]);
    expect(gh.find((x) => x.url.pathname.endsWith("/5362/query"))!.params.get("geometryType")).toBe("esriGeometryEnvelope");
    const md = formatVvo(r);
    expect(md).toContain("| občinski | Obrh | SIOBC4094_155 | II. varstveni režim | 4094 | 2002-06-05 |");
  });

  test("GeoHub in AO_UWWTD_D96 ne odgovorita → NarcIS odgovori: cone s presekom, posreden pokazatelj, brez ponovnega poskusa preizkusa", async () => {
    const { client, catalog, reqs } = setup((r) => {
      const g = gurs(r);
      if (g) return g;
      const p = decodeURIComponent(r.url.pathname);
      if (p.includes("/AO_UWWTD_D96/")) return { status: 504, body: GATEWAY_504 };
      if (p.endsWith("/NarcIS_podporni_podatki/MapServer/63/query")) {
        if (r.params.get("returnCountOnly")) return { body: { count: 0 } };
        return { body: { fields: [], features: [] } };
      }
      if (p.endsWith("/NarcIS_podporni_podatki/MapServer/64/query")) {
        return {
          body: {
            fields: [{ name: "VVO_IME", type: "esriFieldTypeString" }],
            features: [{ attributes: { OBJECTID: 1, VVO_ID: 4054, VVO_IME: "Babno Polje", REZIM_IME: "III. varstveni režim", KATEG_IME: "III", OPOMBE: null }, geometry: { rings: [[[464250, 56250], [464400, 56250], [464400, 56400], [464250, 56400], [464250, 56250]]] } }],
          },
        };
      }
      if (p.endsWith("/Atlasokolja_javni_D96/MapServer/40/query")) return { body: AGLO };
      return { status: 404, body: "nf" };
    });
    const r = await findVvo(client, catalog, { parcel: { ko: 1651, stParcele: "1322" } });
    expect(r.status).toBe("najdeno");
    expect(r.source!.service).toBe("Narcis/NarcIS_podporni_podatki/MapServer");
    expect(r.zones).toHaveLength(1);
    expect(r.zones[0]).toMatchObject({ nivo: "občinski", layerId: 64, ime: "Babno Polje", vvoId: "4054", rezim: "III. varstveni režim" });
    expect(Math.abs(r.zones[0]!.presekM2! - 2500)).toBeLessThan(150);
    expect(r.zones[0]!.presekDelez).toBeCloseTo(0.5, 1);
    expect(r.indicator).toEqual([{ aglomeracija: "BABNO POLJE", vvo: true }]);
    const arcgis = reqs.filter((x) => x.url.host === "gis.arso.gov.si").map((x) => decodeURIComponent(x.url.pathname).replace("/arcgis/rest/services/", ""));
    // Preizkusi tečejo hkrati (množica); poizvedbe sledijo v vrstnem redu virov.
    const probes = reqs.filter((x) => x.params.get("returnCountOnly")).map((x) => decodeURIComponent(x.url.pathname).replace("/arcgis/rest/services/", ""));
    expect(new Set(probes.filter((x) => !x.startsWith("/ags")))).toEqual(new Set(["AO_UWWTD_D96/MapServer/53/query", "Narcis/NarcIS_podporni_podatki/MapServer/63/query", "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer/0/query"]));
    expect(arcgis.filter((x) => !x.startsWith("/ags")).slice(3)).toEqual(["Narcis/NarcIS_podporni_podatki/MapServer/63/query", "Narcis/NarcIS_podporni_podatki/MapServer/64/query", "Atlasokolja_javni_D96/MapServer/40/query"]);
    const q64 = reqs.find((x) => x.url.pathname.endsWith("/64/query"))!;
    expect(q64.params.get("geometryType")).toBe("esriGeometryPolygon");
    expect(q64.params.get("inSR")).toBe("3794");
    expect(q64.params.get("outSR")).toBe("3794");
    expect(r.attempts.map((a) => [a.step, a.layerId, a.ok])).toEqual([[1, 5361, false], [1, 53, false], [1, 63, true], [1, 0, false], [1, 63, true], [1, 64, true], [3, 40, true]]);
    const md = formatVvo(r);
    expect(md).toContain("VVO najdena");
    expect(md).toContain("| občinski | Babno Polje | 4054 | III. varstveni režim |");
    expect(md).toContain("[napaka] korak 1: AO_UWWTD_D96/MapServer / 53");
  });

  test("vsi viri 504 → ni_dosegljivo, brez con, uradni viri; KO uporabi obseg (envelope)", async () => {
    const { client, catalog, reqs } = setup((r) => {
      const g = gurs(r);
      if (g) return g;
      if (r.url.pathname.endsWith("/Atlasokolja_javni_D96/MapServer/40/query")) return { body: AGLO };
      return { status: 504, body: GATEWAY_504 };
    });
    const r = await findVvo(client, catalog, { ko: 1651 });
    expect(r.status).toBe("ni_dosegljivo");
    expect(r.source).toBeNull();
    expect(r.zones).toEqual([]);
    expect(r.target).toMatchObject({ kind: "ko", label: "k. o. 1651 BABNO POLJE", bbox: [462502, 52869, 466498, 59534] });
    expect(r.attempts.filter((a) => a.step === 1).map((a) => a.service)).toEqual(VVO_SOURCES.map((s) => s.service));
    expect(r.attempts.filter((a) => a.step === 1).every((a) => !a.ok && /ne odgovarja/.test(a.error!))).toBe(true);
    expect(reqs.filter((x) => x.url.pathname.endsWith("/query") && !x.url.pathname.includes("Atlasokolja")).length).toBe(VVO_SOURCES.length);
    expect(r.note).toContain("VVO niso dosegljiva prek javnih servisov ARSO");
    expect(r.officialSources.join(" ")).toContain("Uradni list");
    const md = formatVvo(r);
    expect(md).toContain("VVO NISO dosegljiva");
    expect(md).toContain("Orodje con ne ugiba");
    expect(md).toContain("VVO=1");
  });

  test("vir odgovori brez zadetkov → ni_vvo; točka gre kot esriGeometryPoint", async () => {
    const { client, catalog, reqs } = setup((r) => {
      if (r.url.pathname.endsWith("/40/query")) return { body: { fields: [], features: [] } };
      if (r.params.get("returnCountOnly")) return { body: { count: 0 } };
      return { body: { fields: [], features: [] } };
    });
    const r = await findVvo(client, catalog, { point: { x: 465000, y: 56500 } }, { maxSources: 1 });
    expect(r.status).toBe("ni_vvo");
    expect(r.indicator).toEqual([]);
    const q = reqs.filter((x) => x.url.pathname.endsWith("/5362/query"))[0]!;
    expect(q.params.get("geometryType")).toBe("esriGeometryPoint");
    expect(q.params.get("returnGeometry")).toBe("false");
  });
});

describe("renderVvoMap (lažni fetch)", () => {
  test("brez vira: slika brez sloja VVO, opomba v metapodatkih PNG", async () => {
    const { client, catalog, reqs } = setup((r) => {
      const g = gurs(r);
      if (g) return g;
      if (r.url.pathname.endsWith("/40/query")) return { body: { fields: [], features: [] } };
      if (r.url.searchParams.get("REQUEST") === "GetMap") {
        const w = Number(r.url.searchParams.get("WIDTH")), h = Number(r.url.searchParams.get("HEIGHT"));
        const p = new PNG({ width: w, height: h });
        p.data.fill(200);
        return { body: PNG.sync.write(p) };
      }
      return { status: 504, body: GATEWAY_504 };
    });
    const r = await findVvo(client, catalog, { parcel: { ko: 1651, stParcele: "1322" } }, { maxSources: 1 });
    const m = await renderVvoMap(client, r, { invocation: "eprostor vvo 1651 1322 --slika x.png", width: 300 });
    expect(m.vvoLayer).toBe(false);
    expect(m.layers.some((l) => /VVO/.test(l))).toBe(false);
    const meta = readPngText(m.png);
    expect(meta.Title).toBe("Vodovarstvena območja – parcela 1322, k. o. 1651 BABNO POLJE");
    expect(meta.Description).toContain("Sloj VVO NI prikazan");
    expect(meta.Comment).toContain("VVO status: ni_dosegljivo");
    expect(meta.Comment).toContain("klic: eprostor vvo 1651 1322");
    expect(reqs.some((x) => x.url.pathname.endsWith("/export"))).toBe(false);
  });
});
