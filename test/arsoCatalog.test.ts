import { describe, expect, test } from "bun:test";
import {
  ArsoCatalog,
  anyIdentifyParams,
  anyQueryParams,
  arcgisFailure,
  d48ToD96Approx,
  d96ToD48Approx,
  filterServices,
  isTransient,
  parseServiceInfo,
  parseServiceList,
} from "../src/arsoCatalog";
import { EprostorClient } from "../src/client";
import { formatArsoServiceInfo, formatArsoServices } from "../src/format";
import { ARSO_REST, arsoServiceExportRequest, arsoServiceUrl, buildLayerRequests, buildMetadata, type Bbox } from "../src/map";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno: lažni fetch

type Req = { url: URL; method: string; params: URLSearchParams };
type Handler = (r: Req) => { status?: number; body: string | object } | Error;

function fakeFetch(handler: Handler) {
  const reqs: Req[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? "GET";
    const params = method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : url.searchParams;
    const r: Req = { url, method, params };
    reqs.push(r);
    const res = handler(r);
    if (res instanceof Error) throw res;
    const body = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(body, { status: res.status ?? 200 });
  };
  return { fetch: fn as unknown as typeof fetch, reqs };
}

function catalogWith(handler: Handler) {
  const f = fakeFetch(handler);
  const client = new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 });
  return { client, catalog: new ArsoCatalog(client, { retryDelayMs: 0 }), reqs: f.reqs };
}

const GATEWAY_504 = "<html><body><h1>504 Gateway Time-out</h1>\nThe server didn't respond in time.\n</body></html>";

/** Odgovor KakovostPodzemnihVodaVVO/MapServer?f=json (skrajšan, 8. 10. 2026). */
const VVO_SERVICE_JSON = {
  mapName: "Kakovost podzemnih voda - VVO",
  layers: [{ id: 2, name: "Vodovarstvena območja", parentLayerId: -1, defaultVisibility: true, subLayerIds: [0, 1], minScale: 0, maxScale: 0, type: "Group Layer" }],
  tables: [],
  spatialReference: { wkid: 3912, latestWkid: 3912 },
  fullExtent: { xmin: "NaN", ymin: "NaN", xmax: "NaN", ymax: "NaN", spatialReference: { wkid: 3912 } },
  documentInfo: { Title: "Test.aprx" },
  capabilities: "Map,Query,Data",
  maxRecordCount: 1000,
};

// ------------------------------------------------------------------ čiste funkcije

describe("arsoCatalog: katalog", () => {
  const root = { folders: ["KakovostPodzemnihVoda", "Hosted"], services: [{ name: "Atlasokolja_javni_D96", type: "MapServer" }, { name: "Slovenija_DMR_D96TM", type: "ImageServer" }] };
  const folders = {
    KakovostPodzemnihVoda: { services: [{ name: "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO", type: "MapServer" }] },
    Hosted: { services: [{ name: "Hosted/Seznam_šol_za_projekt_Interreg_SLO_HR", type: "FeatureServer" }] },
  };

  test("parseServiceList: koren + mape, mapa iz imena, šumniki URL-kodirani", () => {
    const list = parseServiceList(root, folders);
    expect(list.map((s) => s.name)).toEqual(["Atlasokolja_javni_D96", "Slovenija_DMR_D96TM", "Hosted/Seznam_šol_za_projekt_Interreg_SLO_HR", "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO"]);
    expect(list[0]).toEqual({ name: "Atlasokolja_javni_D96", folder: null, type: "MapServer", url: `${ARSO_REST}/Atlasokolja_javni_D96/MapServer` });
    expect(list[2]!.folder).toBe("Hosted");
    expect(list[2]!.url).toBe(`${ARSO_REST}/Hosted/Seznam_%C5%A1ol_za_projekt_Interreg_SLO_HR/FeatureServer`);
  });

  test("filterServices: mapa, koren (''), iskanje brez strešic, tip", () => {
    const list = parseServiceList(root, folders);
    expect(filterServices(list, { folder: "kakovostpodzemnihvoda" }).map((s) => s.name)).toEqual(["KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO"]);
    expect(filterServices(list, { folder: "" }).length).toBe(2);
    expect(filterServices(list, { query: "SOL" }).map((s) => s.type)).toEqual(["FeatureServer"]);
    expect(filterServices(list, { query: "vvo" }).length).toBe(1);
    expect(filterServices(list, { type: "imageserver" }).map((s) => s.name)).toEqual(["Slovenija_DMR_D96TM"]);
  });

  test("parseServiceInfo: VVO servis – 3912, NaN obseg, testni dokument, podsloji brez opisa", () => {
    const i = parseServiceInfo("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO", "MapServer", "u", VVO_SERVICE_JSON);
    expect(i.wkid).toBe(3912);
    expect(i.extent).toBeNull();
    expect(i.layers).toEqual([{ id: 2, name: "Vodovarstvena območja", type: "Group Layer", parentLayerId: null, subLayerIds: [0, 1], geometryType: null, minScale: 0, maxScale: 0 }]);
    expect(i.warnings.join(" ")).toContain("Test.aprx");
    expect(i.warnings.join(" ")).toContain("NaN");
    expect(i.warnings.join(" ")).toContain("podsloji 0, 1");
    expect(i.warnings.join(" ")).toContain("3912");
    const md = formatArsoServiceInfo(i, [{ layerId: 0, layerName: "Vodovarstvena območja (državni nivo)", labels: ["I. varstveni režim", "Območje zajetja"] }]);
    expect(md).toContain("D48/GK");
    expect(md).toContain("### Legenda");
    expect(formatArsoServices(parseServiceList(root, folders), { query: "vvo" })).toContain("| KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO | MapServer |");
  });

  test("arsoServiceUrl: kratko ime, polna pot, poln URL, nedovoljene poti", () => {
    expect(arsoServiceUrl("DOF_D96TM_2024")).toEqual({ path: "DOF_D96TM_2024", type: "MapServer", url: `${ARSO_REST}/DOF_D96TM_2024/MapServer` });
    expect(arsoServiceUrl("Slovenija_DMR_D96TM/ImageServer").type).toBe("ImageServer");
    expect(arsoServiceUrl("https://gis.arso.gov.si/arcgis/rest/services/AO_UWWTD_D96/MapServer?f=json").path).toBe("AO_UWWTD_D96");
    expect(arsoServiceUrl("geohub:DRSV/Varstvo_voda")).toEqual({ path: "geohub:DRSV/Varstvo_voda", type: "MapServer", url: "https://geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer" });
    expect(arsoServiceUrl("https://geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer?f=json").path).toBe("geohub:DRSV/Varstvo_voda");
    expect(() => arsoServiceUrl("https://evil.example/x")).toThrow(EprostorError);
    expect(() => arsoServiceUrl("../x")).toThrow(EprostorError);
    expect(() => arsoServiceUrl(" ")).toThrow(EprostorError);
  });
});

describe("arsoCatalog: parametri SR", () => {
  test("anyIdentifyParams: sr=3794, sloji, majhen mapExtent ±200 m", () => {
    const p = anyIdentifyParams({ point: { e: 465000, n: 56500 } }, { layers: [0, 1, 1], toleranceM: 3 });
    expect(p.get("sr")).toBe("3794");
    expect(p.get("layers")).toBe("all:0,1");
    expect(p.get("tolerance")).toBe("3");
    expect(p.get("mapExtent")).toBe("464800,56300,465200,56700");
    expect(p.get("imageDisplay")).toBe("400,400,96");
    expect(anyIdentifyParams({ point: { e: 1, n: 2 } }).get("layers")).toBe("all");
  });

  test("anyQueryParams: obseg z wkid 3794, inSR, outSR pri geometriji, returnCountOnly", () => {
    const c = anyQueryParams({ envelope: [462502, 52869, 466498, 59534], returnCountOnly: true });
    expect(JSON.parse(c.get("geometry")!)).toEqual({ xmin: 462502, ymin: 52869, xmax: 466498, ymax: 59534, spatialReference: { wkid: 3794 } });
    expect(c.get("geometryType")).toBe("esriGeometryEnvelope");
    expect(c.get("inSR")).toBe("3794");
    expect(c.get("returnCountOnly")).toBe("true");
    expect(c.has("outFields")).toBe(false);
    const g = anyQueryParams({ polygon: [[[0, 0], [1, 0], [1, 1], [0, 0]]], returnGeometry: true, maxOffsetM: 2, limit: 5000 });
    expect(g.get("geometryType")).toBe("esriGeometryPolygon");
    expect(g.get("outSR")).toBe("3794");
    expect(g.get("maxAllowableOffset")).toBe("2");
    expect(g.get("resultRecordCount")).toBe("1000");
    const w = anyQueryParams({ where: "VVO_IME LIKE '%Babno%'" });
    expect(w.has("geometry")).toBe(false);
    expect(w.has("inSR")).toBe(false);
    expect(() => anyQueryParams({ point: { e: 1, n: 1 }, envelope: [0, 0, 1, 1] })).toThrow(EprostorError);
    expect(() => anyQueryParams({ envelope: [5, 0, 1, 1] })).toThrow(EprostorError);
  });

  test("D96 ⇄ D48: premik, preverjen v Atlasu okolja (E 464841, N 57355 ↔ GKY 465213, GKX 56869)", () => {
    expect(d96ToD48Approx(464841, 57355)).toEqual({ e: 465213, n: 56869 });
    expect(d96ToD48Approx(465549, 56303)).toEqual({ e: 465921, n: 55817 });
    expect(d48ToD96Approx(465372, 56214)).toEqual({ e: 465000, n: 56700 });
  });

  test("arsoServiceExportRequest + buildLayerRequests: bboxSR/imageSR 3794, exportImage za ImageServer, metapodatki", () => {
    const b: Bbox = [464000, 56000, 466000, 57000];
    const r = arsoServiceExportRequest({ service: "AO_UWWTD_D96/MapServer", layers: [53, 54] }, b, 800, 400);
    const u = new URL(r.url);
    expect(u.pathname).toBe("/arcgis/rest/services/AO_UWWTD_D96/MapServer/export");
    expect(u.searchParams.get("bboxSR")).toBe("3794");
    expect(u.searchParams.get("imageSR")).toBe("3794");
    expect(u.searchParams.get("layers")).toBe("show:53,54");
    expect(u.searchParams.get("size")).toBe("800,400");
    expect(r.timeoutMs).toBe(60_000);
    const dmr = new URL(arsoServiceExportRequest({ service: "Slovenija_DMR_D96TM/ImageServer" }, b, 10, 5).url);
    expect(dmr.pathname.endsWith("/ImageServer/exportImage")).toBe(true);
    expect(dmr.searchParams.has("layers")).toBe(false);
    expect(() => arsoServiceExportRequest({ service: "X/FeatureServer" }, b, 1, 1)).toThrow(EprostorError);
    const opts = { extent: { bbox: b }, basemap: "none" as const, cadastre: false, arsoServices: [{ service: "DOF_D96TM_1997_2000/MapServer" }] };
    const reqs = buildLayerRequests(opts, b, 800, 400, []);
    expect(reqs.map((x) => x.name)).toEqual(["ARSO DOF_D96TM_1997_2000"]);
    const meta = buildMetadata(opts, reqs, b, 800, 400, []);
    expect(meta.Comment).toContain("ARSO servisi: DOF_D96TM_1997_2000/MapServer");
    expect(meta.Source).toContain("gis.arso.gov.si");
    const gh = new URL(arsoServiceExportRequest({ service: "geohub:DRSV/Varstvo_voda/MapServer", layers: [5361, 5362] }, b, 10, 5).url);
    expect(gh.origin + gh.pathname).toBe("https://geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer/export");
    expect(gh.searchParams.get("layers")).toBe("show:5361,5362");
  });
});

// ------------------------------------------------------------------ napake

describe("arsoCatalog: preslikava napak", () => {
  test("500 »json« (HTTP 200) → nedostopen podsloj, ni prehodna", () => {
    const e = arcgisFailure(200, "", { error: { code: 500, message: "json", details: [] } }, "opis sloja X/0", "u")!;
    expect(e.message).toContain("podsloj ni javno dostopen");
    expect(isTransient(e)).toBe(false);
  });

  test("504 HTML → servis ne odgovarja, prehodna", () => {
    const e = arcgisFailure(504, GATEWAY_504, null, "query X/0", "u")!;
    expect(e.message).toContain("servis ARSO trenutno ne odgovarja");
    expect(e.message).toContain("504");
    expect(isTransient(e)).toBe(true);
  });

  test("ArcGIS error JSON s HTTP 200, 4xx, ne-JSON; v redu → null", () => {
    expect(arcgisFailure(200, "", { error: { code: 400, message: "Invalid or missing input parameters.", details: ["where"] } }, "q", "u")!.message).toBe("ARSO q: Invalid or missing input parameters. (where) [koda 400]");
    expect(arcgisFailure(200, "", { error: { code: 504, message: "timeout" } }, "q", "u")).toSatisfy((e) => isTransient(e));
    expect(arcgisFailure(404, "nf", null, "q", "u")!.message).toBe("ARSO q: HTTP 404");
    expect(arcgisFailure(200, "<html>", null, "q", "u")!.message).toContain("nepričakovan odgovor");
    expect(arcgisFailure(200, "{}", { count: 3 }, "q", "u")).toBeNull();
  });

  test("call: 504 → en ponovni poskus → uspeh", async () => {
    let n = 0;
    const { catalog, reqs } = catalogWith(() => (++n === 1 ? { status: 504, body: GATEWAY_504 } : { body: { count: 7 } }));
    const r = await catalog.query("AO_UWWTD_D96/MapServer", 54, { envelope: [0, 0, 10, 10], returnCountOnly: true });
    expect(r.count).toBe(7);
    expect(reqs.length).toBe(2);
    expect(reqs[0]!.params.get("inSR")).toBe("3794");
  });

  test("call: dvakrat 504 → napaka po enem ponovnem poskusu; retries: 0 → brez ponovitve", async () => {
    const { catalog, reqs } = catalogWith(() => ({ status: 504, body: GATEWAY_504 }));
    await expect(catalog.query("AO_UWWTD_D96/MapServer", 54, { returnCountOnly: true })).rejects.toThrow("servis ARSO trenutno ne odgovarja");
    expect(reqs.length).toBe(2);
    await expect(catalog.query("AO_UWWTD_D96/MapServer", 54, { returnCountOnly: true, retries: 0 })).rejects.toThrow(EprostorError);
    expect(reqs.length).toBe(3);
  });

  test("call: 500 »json« se ne ponovi; časovna omejitev odjemalca → prehodna napaka v slovenščini", async () => {
    const a = catalogWith(() => ({ body: { error: { code: 500, message: "json" } } }));
    await expect(a.catalog.describeLayer("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer", 0)).rejects.toThrow("500 »json«");
    expect(a.reqs.length).toBe(1);
    const t = catalogWith(() => new DOMException("The operation timed out.", "TimeoutError"));
    const err = await t.catalog.legend("X/MapServer").catch((e) => e);
    expect(err.message).toContain("ni odgovora v 30 s");
    expect(isTransient(err)).toBe(true);
    expect(t.reqs.length).toBe(2);
  });
});

describe("ArsoCatalog (lažni fetch)", () => {
  test("listServices: koren + mape enkrat (predpomnjeno), resolveService dopolni tip, describe/legend/identify", async () => {
    const { catalog, reqs } = catalogWith((r) => {
      const p = decodeURIComponent(r.url.pathname);
      if (p === "/arcgis/rest/services") return { body: { folders: ["KakovostPodzemnihVoda"], services: [{ name: "Slovenija_DMR_D96TM", type: "ImageServer" }] } };
      if (p.endsWith("/services/KakovostPodzemnihVoda")) return { body: { services: [{ name: "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO", type: "MapServer" }] } };
      if (p.endsWith("VVO/MapServer")) return { body: VVO_SERVICE_JSON };
      if (p.endsWith("VVO/MapServer/legend")) return { body: { layers: [{ layerId: 1, layerName: "Vodovarstvena območja (občinski nivo)", legend: [{ label: "IV. varstveni režim" }] }] } };
      if (p.endsWith("/identify")) return { body: { results: [{ layerId: 1, layerName: "VVO", attributes: { OBJECTID: "1", VVO_IME: "X", REZIM_IME: "Null" } }] } };
      return { status: 404, body: "nf" };
    });
    expect((await catalog.listServices()).length).toBe(2);
    expect((await catalog.listServices({ query: "dmr" }))[0]!.type).toBe("ImageServer");
    expect(reqs.length).toBe(2);
    expect((await catalog.resolveService("Slovenija_DMR_D96TM")).url).toBe(`${ARSO_REST}/Slovenija_DMR_D96TM/ImageServer`);
    const info = await catalog.describeService("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO");
    expect(info.wkid).toBe(3912);
    await catalog.describeService("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO");
    expect(reqs.filter((r) => r.url.pathname.endsWith("VVO/MapServer")).length).toBe(1);
    expect((await catalog.legend("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer"))[0]!.labels).toEqual(["IV. varstveni režim"]);
    const hits = await catalog.identify("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer", { point: { e: 465000, n: 56500 } }, { layers: [0, 1] });
    expect(hits).toEqual([{ layerId: 1, layerName: "VVO", attributes: { VVO_IME: "X" } }]);
    const ident = reqs.find((r) => r.url.pathname.endsWith("/identify"))!;
    expect(ident.params.get("sr")).toBe("3794");
    expect(ident.params.get("layers")).toBe("all:0,1");
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1): le metapodatki

describe.skipIf(!process.env.EPROSTOR_LIVE)("arsoCatalog (živo, gis.arso.gov.si + geohub.gov.si – le opisi in legenda)", () => {
  const catalog = new ArsoCatalog(new EprostorClient());

  test("listServices: več kot 100 servisov, med njimi VVO in DOF", async () => {
    const list = await catalog.listServices();
    expect(list.length).toBeGreaterThan(100);
    expect(list.some((s) => s.name === "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO")).toBe(true);
    expect(list.some((s) => s.name.startsWith("DOF_D96TM_"))).toBe(true);
  }, 120_000);

  test("describe + legend: AO_UWWTD_D96 ima sloja 53/54 VVO; VVO servis v 3912 z legendo", async () => {
    const ao = await catalog.describeService("AO_UWWTD_D96");
    expect(ao.layers.find((l) => l.id === 54)?.name).toBe("lay_VODE_VVO_OB_NIVO");
    const vvo = await catalog.describeService("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO");
    expect(vvo.wkid).toBe(3912);
    const lg = await catalog.legend("KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO");
    expect(lg.find((l) => l.layerId === 1)?.labels).toContain("IV. varstveni režim");
    const d = await catalog.describeLayer("AO_UWWTD_D96", 54);
    expect(d.fields.map((f) => f.name)).toContain("VVO_IME");
  }, 120_000);

  test("DRSV GeoHub: Varstvo_voda ima skupino 5360 s 5361/5362 (VVO)", async () => {
    const gh = await catalog.describeService("geohub:DRSV/Varstvo_voda");
    expect(gh.wkid).toBe(3794);
    expect(gh.layers.find((l) => l.id === 5360)?.subLayerIds).toEqual([5361, 5362, 5363, 5364]);
    expect((await catalog.describeLayer("geohub:DRSV/Varstvo_voda", 5362)).fields.map((f) => f.name)).toContain("VODOVARSTV");
  }, 60_000);
});
