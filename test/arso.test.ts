import { describe, expect, test } from "bun:test";
import {
  ARSO_SETS,
  ArsoClient,
  DEFAULT_TOLERANCE_M,
  MAX_GET_URL,
  cleanAttributes,
  extentFor,
  groupOf,
  identifyParams,
  queryParams,
  ringsOfGeoJson,
  toD96,
  waterCheck,
} from "../src/arso";
import { EprostorClient } from "../src/client";
import { formatWaterCheck } from "../src/format";
import { ARSO_MAPSERVER } from "../src/map";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno: lažji fetch (GET + POST)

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
  return { client, arso: new ArsoClient(client), reqs: f.reqs };
}

const RING = [[464200, 56300], [464300, 56300], [464300, 56350], [464200, 56350], [464200, 56300]];

// ------------------------------------------------------------------ čiste funkcije

describe("arso: parametri", () => {
  test("extentFor: ±1000 m in 1 px = 1 m", () => {
    const e = extentFor([464243.57, 56326.03, 464243.57, 56326.03]);
    expect(e.mapExtent).toBe("463243,55326,465244,57327");
    expect(e.imageDisplay).toBe("2001,2001,96");
    const p = extentFor([100, 200, 400, 400], 50);
    expect(p.mapExtent).toBe("50,150,450,450");
    expect(p.imageDisplay).toBe("400,300,96");
  });

  test("identifyParams: točka, privzeti sloji in toleranca", () => {
    const p = identifyParams({ geometry: { point: { e: 464243.57, n: 56326.03 } } });
    expect(p.get("geometry")).toBe("464243.57,56326.03");
    expect(p.get("geometryType")).toBe("esriGeometryPoint");
    expect(p.get("sr")).toBe("3794");
    expect(p.get("layers")).toBe("all");
    expect(p.get("tolerance")).toBe(String(DEFAULT_TOLERANCE_M));
    expect(p.get("mapExtent")).toBe("463243,55326,465244,57327");
    expect(p.get("imageDisplay")).toBe("2001,2001,96");
    expect(p.get("returnGeometry")).toBe("false");
    expect(p.get("f")).toBe("json");
  });

  test("identifyParams: poligon, izbrani sloji (brez dvojnikov), toleranca v m", () => {
    const p = identifyParams({ geometry: { polygon: [RING] }, layerIds: [114, 288, 114], toleranceM: 30 });
    expect(JSON.parse(p.get("geometry")!)).toEqual({ rings: [RING], spatialReference: { wkid: 3794 } });
    expect(p.get("geometryType")).toBe("esriGeometryPolygon");
    expect(p.get("layers")).toBe("all:114,288");
    expect(p.get("tolerance")).toBe("30");
    expect(p.get("mapExtent")).toBe("463200,55300,465300,57350");
    expect(p.get("imageDisplay")).toBe("2100,2050,96");
    expect(() => identifyParams({ geometry: { polygon: [] } })).toThrow(EprostorError);
    expect(() => identifyParams({ geometry: { point: { e: 1, n: 1 } }, layerIds: [] })).toThrow(EprostorError);
  });

  test("queryParams: where, točka + polmer, polja, omejitev", () => {
    const p = queryParams({ point: { e: 464243.57, n: 56326.03 }, distanceM: 300, outFields: ["RAZRED", "IME_VODOTO"], limit: 9999 });
    expect(p.get("where")).toBe("1=1");
    expect(p.get("geometry")).toBe("464243.57,56326.03");
    expect(p.get("inSR")).toBe("3794");
    expect(p.get("spatialRel")).toBe("esriSpatialRelIntersects");
    expect(p.get("distance")).toBe("300");
    expect(p.get("units")).toBe("esriSRUnit_Meter");
    expect(p.get("outFields")).toBe("RAZRED,IME_VODOTO");
    expect(p.get("resultRecordCount")).toBe("500");
    const q = queryParams({ where: "RAZRED='1'" });
    expect(q.get("where")).toBe("RAZRED='1'");
    expect(q.get("geometry")).toBeNull();
    expect(q.get("outFields")).toBe("*");
    expect(q.get("resultRecordCount")).toBe("50");
    expect(() => queryParams({ point: { e: 1, n: 1 }, distanceM: -1 })).toThrow(EprostorError);
  });

  test("cleanAttributes: sistemska polja in prazne vrednosti", () => {
    expect(
      cleanAttributes({ OBJECTID: "16", "SHAPE.AREA": "0", Shape: "Polygon", FID: "1", IME: "Kraška Ljubljanica", VODON_3: "-999", NAMEN: " ", X: "Null", N: null, VVO: "1" }),
    ).toEqual({ IME: "Kraška Ljubljanica", VVO: "1" });
    expect(cleanAttributes(undefined)).toEqual({});
  });

  test("groupOf in nabori", () => {
    expect(groupOf("VODE_VT_PODZEMNE_VODE")).toBe("vode");
    expect(groupOf("ZRC_SAZU_SLEDENJE_VZORCENJE")).toBe("vode");
    expect(groupOf("OBC_OBM_PP_EVTRO_POLY")).toBe("vode");
    expect(groupOf("NRAV_N2K")).toBe("narava");
    expect(groupOf("NRAV_PEDO_KARTA_25K")).toBe("tla");
    expect(groupOf("plazljiva_obm")).toBe("nevarnosti");
    expect(groupOf("POTRS_POTRESNA_NEVARNOST")).toBe("nevarnosti");
    expect(groupOf("OKOLJ_AGLOM_KCN")).toBe("okolje");
    expect(groupOf("KRT_HRUP_MOL_CESTE_LDVN_20")).toBe("hrup");
    expect(groupOf("INFR_DRZ_CESTE")).toBe("infrastruktura");
    expect(groupOf("PODN_KLIMA_TEMP")).toBe("podnebje");
    expect(groupOf("RPE_OBCINE")).toBe("rpe");
    expect(groupOf("NAPRAVE_TEH_SIST")).toBe("drugo");
    expect(ARSO_SETS.vode).toContain(114);
    expect(ARSO_SETS.vode).toContain(288);
    expect(ARSO_SETS.narava).toContain(165);
  });

  test("ringsOfGeoJson in toD96", () => {
    expect(ringsOfGeoJson({ type: "Polygon", coordinates: [RING] })).toEqual([RING]);
    expect(ringsOfGeoJson({ type: "MultiPolygon", coordinates: [[RING], [RING]] })).toEqual([RING, RING]);
    expect(() => ringsOfGeoJson(null)).toThrow(EprostorError);
    expect(() => ringsOfGeoJson({ type: "Point", coordinates: [1, 2] })).toThrow(EprostorError);
    expect(toD96(464243.57, 56326.03)).toEqual({ e: 464243.57, n: 56326.03 });
    const w = toD96(45.6484, 14.5516);
    expect(w.e).toBeGreaterThan(464000);
    expect(w.n).toBeGreaterThan(56000);
  });
});

// ------------------------------------------------------------------ odjemalec (lažni fetch)

const IDENTIFY_1322 = {
  results: [
    { layerId: 114, layerName: "lay_VODE_VT_PODZEMNE_VODE", attributes: { OBJECTID: "16", IME_VOD_TE: "Kraška Ljubljanica", VTPODV_ID: "VTPodV_1010", VOD_OBMOCJ: "Donava", VODON_3: "-999", Shape: "Polygon" } },
    { layerId: 38, layerName: "lay_OBC_OBM_PP_EVTRO_POLY", attributes: { VODA: "Jezerski Obrh", TELESA: "VT Jezerski Obrh", SIFRA_VT: "SI141VT1" } },
    { layerId: 171, layerName: "lay_NRAV_ZRSVN_OBMOCJA", attributes: { OBJECTID: "3", REG_ZAVOD: "Ljubljana", POVR_HA: "415352", "SHAPE.AREA": "0" } },
    { layerId: 40, layerName: "lay_OKOLJ_AGLOM_KCN", attributes: { AGLO_IME: "BABNO POLJE", VVO: "1" } },
  ],
};

describe("ArsoClient (lažni fetch)", () => {
  test("identify: točka prek GET, zadetki očiščeni in razvrščeni", async () => {
    const { arso, reqs } = clients(() => ({ body: IDENTIFY_1322 }));
    const hits = await arso.identify({ geometry: { point: { e: 464243.57, n: 56326.03 } }, layerIds: [114, 38, 171, 40], toleranceM: 30 });
    expect(reqs.length).toBe(1);
    expect(reqs[0]!.method).toBe("GET");
    expect(reqs[0]!.url.origin + reqs[0]!.url.pathname).toBe(`${ARSO_MAPSERVER}/identify`);
    expect(reqs[0]!.params.get("layers")).toBe("all:114,38,171,40");
    expect(reqs[0]!.params.get("tolerance")).toBe("30");
    expect(hits).toEqual([
      { layerId: 114, layerName: "VODE_VT_PODZEMNE_VODE", group: "vode", attributes: { IME_VOD_TE: "Kraška Ljubljanica", VTPODV_ID: "VTPodV_1010", VOD_OBMOCJ: "Donava" } },
      { layerId: 38, layerName: "OBC_OBM_PP_EVTRO_POLY", group: "vode", attributes: { VODA: "Jezerski Obrh", TELESA: "VT Jezerski Obrh", SIFRA_VT: "SI141VT1" } },
      { layerId: 171, layerName: "NRAV_ZRSVN_OBMOCJA", group: "narava", attributes: { REG_ZAVOD: "Ljubljana", POVR_HA: "415352" } },
      { layerId: 40, layerName: "OKOLJ_AGLOM_KCN", group: "okolje", attributes: { AGLO_IME: "BABNO POLJE", VVO: "1" } },
    ]);
  });

  test("identify: dolg poligon gre prek POST z obrazcem", async () => {
    const { arso, reqs } = clients(() => ({ body: { results: [] } }));
    const ring: number[][] = [];
    for (let i = 0; i < 120; i++) ring.push([464200 + i * 0.37, 56300 + (i % 7) * 1.13]);
    ring.push(ring[0]!);
    await arso.identify({ geometry: { polygon: [ring] }, layerIds: [114] });
    const r = reqs[0]!;
    expect(r.method).toBe("POST");
    expect(r.url.search).toBe("");
    expect(r.url.pathname.endsWith("/identify")).toBe(true);
    expect(r.params.get("geometryType")).toBe("esriGeometryPolygon");
    expect(JSON.parse(r.params.get("geometry")!).rings[0].length).toBe(121);
    expect(`${r.url}?${r.params}`.length).toBeGreaterThan(MAX_GET_URL);
  });

  test("napaka ArcGIS ({error} s HTTP 200) → EprostorError z ID sloja", async () => {
    const { arso } = clients(() => ({ body: { error: { code: 400, message: "Failed to execute query.", details: [] } } }));
    await expect(arso.query(288, { where: "FOO=1" })).rejects.toMatchObject({ name: "EprostorError", message: expect.stringContaining("query sloja 288") });
    await expect(arso.query(288, { where: "FOO=1" })).rejects.toThrow("Failed to execute query.");
    const bad = clients(() => ({ status: 500, body: "<html>oops</html>" }));
    await expect(bad.arso.identify({ geometry: { point: { e: 1, n: 1 } } })).rejects.toThrow(/nepričakovan odgovor \(HTTP 500\)/);
    await expect(bad.arso.query(-1)).rejects.toThrow(EprostorError);
  });

  test("query: URL, polja, zapisi brez sistemskih polj", async () => {
    const { arso, reqs } = clients(() => ({
      body: {
        fields: [{ name: "OBJECTID", type: "esriFieldTypeOID", alias: "OBJECTID" }, { name: "RAZRED", type: "esriFieldTypeString", alias: "RAZRED" }],
        features: [{ attributes: { OBJECTID: 1, RAZRED: "1", IME_VODOTO: "Obrh", "SHAPE.LEN": 12.5, DELO: null } }],
        exceededTransferLimit: true,
      },
    }));
    const r = await arso.query(288, { point: { e: 464243.57, n: 56326.03 }, distanceM: 300, outFields: ["RAZRED", "IME_VODOTO"] });
    expect(reqs[0]!.url.pathname.endsWith("/288/query")).toBe(true);
    expect(reqs[0]!.params.get("distance")).toBe("300");
    expect(r).toEqual({
      layerId: 288,
      layerName: "sloj 288",
      fields: [{ name: "OBJECTID", type: "OID", alias: "OBJECTID" }, { name: "RAZRED", type: "String", alias: "RAZRED" }],
      count: 1,
      exceededLimit: true,
      features: [{ RAZRED: "1", IME_VODOTO: "Obrh" }],
    });
  });

  test("listLayers: živo le enkrat (predpomnilnik), imena brez lay_, skupine in opisi", async () => {
    const { arso, reqs } = clients(() => ({
      body: { layers: [{ id: 114, name: "lay_VODE_VT_PODZEMNE_VODE", parentLayerId: -1, geometryType: "esriGeometryPolygon" }, { id: 999, name: "lay_NEKAJ", parentLayerId: 3 }] },
    }));
    const a = await arso.listLayers();
    const b = await arso.listLayers();
    expect(reqs.length).toBe(1);
    expect(reqs[0]!.params.get("f")).toBe("json");
    expect(a).toBe(b);
    expect(a[0]).toEqual({ id: 114, name: "VODE_VT_PODZEMNE_VODE", group: "vode", description: "vodna telesa podzemne vode", parentLayerId: null, geometryType: "esriGeometryPolygon" });
    expect(a[1]).toMatchObject({ id: 999, name: "NEKAJ", group: "drugo", description: null, parentLayerId: 3, geometryType: null });
    expect(arso.layerName(114)).toBe("VODE_VT_PODZEMNE_VODE");
    expect(arso.layerName(5)).toBe("sloj 5");
  });
});

// ------------------------------------------------------------------ preverjanje vode (sestavljanje)

function fc(features: Array<{ id?: string; properties: Record<string, unknown>; geometry?: unknown }>) {
  return { type: "FeatureCollection", features: features.map((f) => ({ type: "Feature", id: f.id ?? "X.1", geometry: f.geometry ?? null, properties: f.properties })), numberMatched: features.length };
}

const PARCEL_1322 = {
  id: "PARCELE.100100000273804200",
  properties: { EID: "100100000273804200", KO_ID: 1651, NAZIV: "1651 BABNO POLJE", ST_PARCELE: "1322", POVRSINA: 2102, UPRAVNI_STATUSI_NAZIV_SL: "ni urejena", E_CEN: 464243.57, N_CEN: 56326.03 },
  geometry: { type: "Polygon", coordinates: [RING] },
};

function waterHandler(r: Req): { status?: number; body: string | object } {
  if (r.url.host === "gis.arso.gov.si") {
    if (r.url.pathname.endsWith("/identify")) return { body: IDENTIFY_1322 };
    if (r.url.pathname.endsWith("/288/query")) return { body: { fields: [], features: [] } };
    if (r.url.pathname.endsWith("/308/query")) return { body: { fields: [], features: [{ attributes: { OBJECTID: 5, MESTO_V: "Vodnjak (Babno polje)", TIP: "zajetje", MESTO_I: "Trbuhovica (Prezid)", NAMEN: " " }, geometry: { x: 464265.07, y: 56359 } }] } };
    return { body: { error: { code: 400, message: "nepričakovan klic" } } };
  }
  if (r.url.pathname.includes("javni-service-api")) {
    return { body: { pravice: [{ delez: "1/1", status_lastnika: "P - pravi lastnik", ko_id: 1651, st_parcele: "1322", imetniki: [{ ime_naziv: "JAVNO DOBRO", naslov: "ni_podatka", ms_osebe_nep: "/" }] }] } };
  }
  const t = r.params.get("typeName") ?? "";
  if (t.endsWith("KATASTRSKE_OBCINE")) return { body: fc([{ properties: { KO_ID: 1651, NAZIV: "BABNO POLJE" } }]) };
  if (t.endsWith(":PARCELE")) return { body: fc([PARCEL_1322]) };
  if (t.endsWith("PARCELE_X_RPE_OBCINE")) return { body: fc([{ properties: { RPE_OBCINE_NAZIV: "Loška dolina" } }]) };
  if (t.endsWith("PARCELE_UPRAVLJAVCI")) return { body: fc([{ properties: { NAZIV: "Ministrstvo za okolje in prostor, Direkcija Republike Slovenije za vode", NASLOV: "/", MS_OSEBE: "2632942000", STATUS: "Začasen" } }]) };
  if (t.endsWith("PARCELE_X_DEJANSKE_RABE")) return { body: fc([{ properties: { KG_VRSTA_DEJANSKE_RABE_SIFRA: 11, KG_VRSTA_DEJANSKE_RABE_NAZIV: "kmetijska zemljišča brez trajnih nasadov", DELEZ: 96.4 } }]) };
  if (t.endsWith("PARCELE_X_NAMENSKE_RABE")) return { body: fc([{ properties: { VRSTA_NAMENSKE_RABE_SIFRA: 10130, VRSTA_NAMENSKE_RABE_NAZIV_SL: "površine podeželskega naselja", DELEZ: 64.1 } }]) };
  return { body: fc([]) };
}

describe("waterCheck (lažni fetch)", () => {
  test("sestavi kataster + ARSO + zastavice; identify po poligonu z vode+narava+40", async () => {
    const { client, arso, reqs } = clients(waterHandler);
    const w = await waterCheck(client, arso, { ko: "babno polje", stParcele: "1322" });
    expect(w.parcel.eid).toBe("100100000273804200");
    expect((w.parcel as { geometry?: unknown }).geometry).toBeUndefined();
    expect(w.owners!.pravice[0]!.imetniki[0]!.naziv).toBe("JAVNO DOBRO");
    expect(w.managers[0]!.status).toBe("Začasen");
    expect(w.landUse!.dejanskaRaba[0]!.delez).toBe(96.4);
    expect(w.radiusM).toBe(300);
    expect(w.water.map((h) => h.layerId)).toEqual([114, 38]);
    expect(w.nature.map((h) => h.layerId)).toEqual([]);
    expect(w.zrsvnOe).toBe("Ljubljana");
    expect(w.other.map((h) => h.layerId)).toEqual([40]);
    expect(w.watercourses).toEqual([]);
    // Izvir je 9 m severno od roba parcele (N 56350); razdalja iz geometrije (outSR 3794), ne iz YV/XV.
    expect(w.springs).toEqual([{ MESTO_V: "Vodnjak (Babno polje)", TIP: "zajetje", MESTO_I: "Trbuhovica (Prezid)", E: 464265.07, N: 56359, razdaljaM: 9 }]);
    // Sloj 171 (OE ZRSVN) NI zavarovano območje.
    expect(w.flags).toEqual({ vtPodzemne: "Kraška Ljubljanica", vtPovrsinske: "VT Jezerski Obrh", vodotokVPolmeru: false, upravljavecDrsv: true, vvoIndikator: true, natura: false, zavarovano: false, epo: false });

    const ident = reqs.find((r) => r.url.pathname.endsWith("/identify"))!;
    expect(ident.params.get("geometryType")).toBe("esriGeometryPolygon");
    const ids = ident.params.get("layers")!.replace("all:", "").split(",").map(Number);
    for (const id of [114, 288, 38, 308, 165, 171, 168, 156, 157, 169, 172, 456, 457, 458, 40]) expect(ids).toContain(id);
    const q308 = reqs.find((r) => r.url.pathname.endsWith("/308/query"))!;
    expect(q308.params.get("returnGeometry")).toBe("true");
    expect(q308.params.get("outSR")).toBe("3794");
    const q288 = reqs.find((r) => r.url.pathname.endsWith("/288/query"))!;
    expect(q288.params.get("distance")).toBe("300");
    expect(q288.params.get("geometry")).toBe("464243.57,56326.03");

    const md = formatWaterCheck(w, () => undefined, () => null);
    expect(md).toContain("### Kataster (GURS)");
    expect(md).toContain("### Vode (ARSO Atlas okolja)");
    expect(md).toContain("### Narava");
    expect(md).toContain("### Kaj javni podatki NE povedo");
    expect(md).toContain("### Predlagano besedilo za dopis");
    expect(md).toContain("evlozisce.sodisce.si");
    expect(md).toContain("ni kategoriziranega vodotoka");
    expect(md).toContain("Kraška Ljubljanica");
    expect(md).toContain("Direkcija Republike Slovenije za vode");
    expect(md).toContain("VVO=1");
    expect(md).toContain("pristojna OE ZRSVN Ljubljana");
    expect(md).toContain("ni v zavarovanem območju");
    expect(md).toContain("pristojna je območna enota ZRSVN Ljubljana");
    expect(md).toContain("9 m od parcele");
    expect(md).not.toContain("YV/XV");
    expect(md.length).toBeLessThan(25_000);
  });

  test("radius_m se prenese v poizvedbi; neveljaven polmer vrže", async () => {
    const { client, arso, reqs } = clients(waterHandler);
    const w = await waterCheck(client, arso, { eid: "100100000273804200" }, 1000);
    expect(w.radiusM).toBe(1000);
    expect(reqs.filter((r) => r.url.pathname.endsWith("/query")).every((r) => r.params.get("distance") === "1000")).toBe(true);
    await expect(waterCheck(client, arso, { eid: "100100000273804200" }, 0)).rejects.toThrow(EprostorError);
  });

  test("napaka pri lastnikih ne prekine postopka", async () => {
    const { client, arso } = clients((r) => (r.url.pathname.includes("javni-service-api") ? { status: 500, body: { message: "ni na voljo" } } : waterHandler(r)));
    const w = await waterCheck(client, arso, { eid: "100100000273804200" });
    expect(w.owners).toBeNull();
    expect(w.ownersError).toContain("ni na voljo");
    expect(formatWaterCheck(w, () => undefined, () => null)).toContain("napaka: ");
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1)

describe.skipIf(!process.env.EPROSTOR_LIVE)("ARSO (živo, gis.arso.gov.si)", () => {
  const client = new EprostorClient();
  const arso = new ArsoClient(client);

  test("listLayers: 224 slojev, 114 in 288 prisotna", async () => {
    const l = await arso.listLayers();
    expect(l.length).toBeGreaterThan(200);
    expect(l.find((x) => x.id === 114)).toMatchObject({ name: "VODE_VT_PODZEMNE_VODE", group: "vode" });
    expect(l.find((x) => x.id === 288)).toMatchObject({ name: "VODE_KATEG_VODOTK", group: "vode" });
  }, 60_000);

  test("identify poligon 1322: sloj 114 Kraška Ljubljanica, 38 Jezerski Obrh", async () => {
    const p = await client.getParcel({ ko: 1651, stParcele: "1322" });
    const hits = await arso.identify({ geometry: { polygon: ringsOfGeoJson(p.geometry) }, layerIds: [114, 38, 288, 165, 171] });
    const vt = hits.find((h) => h.layerId === 114)!;
    expect(vt.attributes.IME_VOD_TE).toBe("Kraška Ljubljanica");
    expect(vt.attributes.VTPODV_ID).toBe("VTPodV_1010");
    expect(vt.attributes.OBJECTID).toBeUndefined();
    expect(hits.find((h) => h.layerId === 38)!.attributes.VODA).toBe("Jezerski Obrh");
    expect(hits.some((h) => h.layerId === 288)).toBe(false);
  }, 60_000);

  test("query 288 v 300 m od 1322: brez zadetkov; napaka pri slabem where", async () => {
    const r = await arso.query(288, { point: { e: 464243.57, n: 56326.03 }, distanceM: 300, outFields: ["RAZRED", "IME_VODOTO"] });
    expect(r.count).toBe(0);
    expect(r.fields.map((f) => f.name)).toContain("IME_VODOTO");
    await expect(arso.query(288, { where: "NI_POLJA=1" })).rejects.toBeInstanceOf(EprostorError);
  }, 60_000);

  test("waterCheck 1322: brez kategoriziranega vodotoka, upravljavec DRSV, VT podzemne vode", async () => {
    const w = await waterCheck(client, arso, { ko: "babno polje", stParcele: "1322" });
    expect(w.flags.vodotokVPolmeru).toBe(false);
    expect(w.flags.upravljavecDrsv).toBe(true);
    expect(w.flags.vtPodzemne).toBe("Kraška Ljubljanica");
    expect(w.owners?.pravice[0]?.imetniki[0]?.naziv).toBe("JAVNO DOBRO");
    const md = formatWaterCheck(w, () => undefined, () => null);
    expect(md).toContain("ni kategoriziranega vodotoka");
    expect(md.length).toBeLessThan(25_000);
  }, 120_000);
});
