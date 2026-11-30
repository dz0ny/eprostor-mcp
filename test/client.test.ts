import { describe, expect, test } from "bun:test";
import { DEFAULT_BASE_URL, EprostorClient, cqlQuote, parseHisnaStevilka } from "../src/client";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno: lažni fetch

type Canned = (url: URL) => { status?: number; body: string | object };

function fakeFetch(handler: Canned) {
  const urls: URL[] = [];
  const fn = async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    urls.push(url);
    const r = handler(url);
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status ?? 200 });
  };
  return { fetch: fn as unknown as typeof fetch, urls };
}

function fc(features: Array<{ id?: string; properties: Record<string, unknown>; geometry?: unknown; bbox?: number[] }>, extra: Record<string, unknown> = {}) {
  return {
    type: "FeatureCollection",
    features: features.map((f) => ({ type: "Feature", id: f.id ?? "X.1", geometry: f.geometry ?? null, properties: f.properties, bbox: f.bbox })),
    totalFeatures: features.length,
    numberMatched: features.length,
    numberReturned: features.length,
    ...extra,
  };
}

const typeOf = (u: URL) => u.searchParams.get("typeName") ?? "";
const cqlOf = (u: URL) => u.searchParams.get("cql_filter") ?? "";

const PARCEL_610_9 = {
  id: "PARCELE.100100000273784428",
  properties: {
    EID: "100100000273784428",
    KO_ID: 1651,
    NAZIV: "1651 BABNO POLJE",
    ST_PARCELE: "610/9",
    POVRSINA: 627,
    UPRAVNI_STATUSI_NAZIV_SL: "ni urejena",
    BONITETA: 44,
    E_CEN: 465052.81,
    N_CEN: 56602.74,
    DATUM_SYS: "2024-01-29T07:25:03Z",
  },
  geometry: { type: "Polygon", coordinates: [[[465052.86, 56584.28], [465069.24, 56600], [465036.38, 56621.2], [465052.86, 56584.28]]] },
  bbox: [465036.38, 56584.28, 465069.24, 56621.2],
};

const KO_1651 = { properties: { KO_ID: 1651, NAZIV: "BABNO POLJE" } };

/** Privzeti odzivi za večino tipov. */
function defaultHandler(u: URL): { status?: number; body: string | object } {
  const t = typeOf(u);
  if (t.endsWith("KATASTRSKE_OBCINE")) return { body: fc([KO_1651]) };
  if (t.endsWith(":PARCELE")) return { body: fc([PARCEL_610_9]) };
  if (t.endsWith("PARCELE_X_RPE_OBCINE")) return { body: fc([{ properties: { RPE_OBCINE_NAZIV: "Loška dolina" } }]) };
  if (t.endsWith("STAVBE_PARCELE")) return { body: fc([{ properties: { EID_PARCELA: "100100000273807328", KO_ID: 1651, ST_PARCELE: "*105" } }]) };
  return { body: fc([]) };
}

// ------------------------------------------------------------------ offline

describe("cqlQuote", () => {
  test("ovije v narekovaje in podvoji enojne narekovaje", () => {
    expect(cqlQuote("abc")).toBe("'abc'");
    expect(cqlQuote("O'Neil")).toBe("'O''Neil'");
    expect(cqlQuote("")).toBe("''");
  });
});

describe("parseHisnaStevilka", () => {
  test("55A → 55 + A; 55 → brez dodatka; mala črka se poveča", () => {
    expect(parseHisnaStevilka("55A")).toEqual({ stevilka: 55, dodatek: "A" });
    expect(parseHisnaStevilka(55)).toEqual({ stevilka: 55, dodatek: null });
    expect(parseHisnaStevilka(" 12 b ")).toEqual({ stevilka: 12, dodatek: "B" });
    expect(() => parseHisnaStevilka("abc")).toThrow(EprostorError);
  });
});

describe("EprostorClient (offline)", () => {
  test("DEFAULT_BASE_URL", () => {
    expect(DEFAULT_BASE_URL).toBe("https://ipi.eprostor.gov.si");
  });

  test("wfs: sestavi URL (predpona typeName, cql, propertyName, count, startIndex, srsName)", async () => {
    const { fetch, urls } = fakeFetch(() => ({ body: fc([]) }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    await c.wfs("PARCELE", { cql: "KO_ID=1651 AND ST_PARCELE='610/9'", propertyName: ["EID", "ST_PARCELE"], count: 7, startIndex: 3, srsName: "EPSG:4326" });
    await c.wfs("SI.GURS.KN:NASLOVI_HS");
    const u = urls[0]!;
    expect(u.origin + u.pathname).toBe("https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs");
    expect(u.searchParams.get("request")).toBe("GetFeature");
    expect(u.searchParams.get("version")).toBe("2.0.0");
    expect(u.searchParams.get("outputFormat")).toBe("application/json");
    expect(typeOf(u)).toBe("SI.GURS.KN:PARCELE");
    expect(cqlOf(u)).toBe("KO_ID=1651 AND ST_PARCELE='610/9'");
    expect(u.search).toContain("cql_filter=KO_ID%3D1651"); // kodirano
    expect(u.searchParams.get("propertyName")).toBe("EID,ST_PARCELE");
    expect(u.searchParams.get("count")).toBe("7");
    expect(u.searchParams.get("startIndex")).toBe("3");
    expect(u.searchParams.get("srsName")).toBe("EPSG:4326");
    // brez predpone podvojitve; brez praznega propertyName
    expect(typeOf(urls[1]!)).toBe("SI.GURS.KN:NASLOVI_HS");
    expect(urls[1]!.searchParams.has("propertyName")).toBe(false);
    expect(urls[1]!.searchParams.has("cql_filter")).toBe(false);
  });

  test("wfs: pošlje User-Agent", async () => {
    let ua: string | undefined;
    const uaFetch = (async (_u: string, init?: RequestInit) => {
      ua = (init?.headers as Record<string, string>)["User-Agent"];
      return new Response(JSON.stringify(fc([])));
    }) as unknown as typeof fetch;
    await new EprostorClient({ fetch: uaFetch, minIntervalMs: 0 }).wfs("PARCELE");
    expect(ua).toBe("eprostor-mcp/0.1 (+https://github.com/dz0ny/eprostor-mcp)");
  });

  test("wfs: baseUrl se lahko zamenja", async () => {
    const { fetch, urls } = fakeFetch(() => ({ body: fc([]) }));
    await new EprostorClient({ fetch, minIntervalMs: 0, baseUrl: "http://localhost:9999/" }).wfs("PARCELE");
    expect(urls[0]!.origin + urls[0]!.pathname).toBe("http://localhost:9999/wfs-si-gurs-kn/wfs");
  });

  test("wfs: XML ExceptionReport → EprostorError z namigom", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows/1.1" version="2.0.0">
<ows:Exception exceptionCode="InvalidParameterValue" locator="typeName">
<ows:ExceptionText>Feature type SI.GURS.KN:NOPE unknown</ows:ExceptionText>
</ows:Exception></ows:ExceptionReport>`;
    const { fetch } = fakeFetch(() => ({ body: xml }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const err = await c.wfs("NOPE").catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toContain("Feature type SI.GURS.KN:NOPE unknown");
    expect(err.hint).toContain("DescribeFeatureType");
    expect(err.hint).toContain("SI.GURS.KN%3ANOPE");
  });

  test("wfs: ne-JSON (HTML 5xx) → EprostorError", async () => {
    const { fetch } = fakeFetch(() => ({ status: 502, body: "<html><body>Bad Gateway</body></html>" }));
    const err = await new EprostorClient({ fetch, minIntervalMs: 0 }).wfs("PARCELE").catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toContain("502");
  });

  test("findKo: ILIKE po imenu, KO_ID= pri številki", async () => {
    const { fetch, urls } = fakeFetch(() => ({ body: fc([KO_1651]) }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const a = await c.findKo("babno");
    expect(a).toEqual([{ koId: 1651, naziv: "BABNO POLJE" }]);
    expect(cqlOf(urls[0]!)).toBe("NAZIV ILIKE '%babno%'");
    await c.findKo(1651);
    expect(cqlOf(urls[1]!)).toBe("KO_ID=1651");
    await c.findKo("1651");
    expect(cqlOf(urls[2]!)).toBe("KO_ID=1651");
    await c.findKo("o'kraj");
    expect(cqlOf(urls[3]!)).toBe("NAZIV ILIKE '%o''kraj%'");
  });

  test("resolveKo: več zadetkov → napaka s kandidati; točno ujemanje zmaga", async () => {
    const two = fc([{ properties: { KO_ID: 1, NAZIV: "POLJE" } }, { properties: { KO_ID: 2, NAZIV: "BABNO POLJE" } }]);
    const { fetch } = fakeFetch(() => ({ body: two }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const err = await c.resolveKo("polj").catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.hint).toContain("1 POLJE");
    expect(err.hint).toContain("2 BABNO POLJE");
    expect(await c.resolveKo("Polje")).toEqual({ koId: 1, naziv: "POLJE" });
    const { fetch: none } = fakeFetch(() => ({ body: fc([]) }));
    await expect(new EprostorClient({ fetch: none, minIntervalMs: 0 }).resolveKo("x")).rejects.toBeInstanceOf(EprostorError);
  });

  test("getParcel: po KO+št, pridruži občino, centroid iz E_CEN/N_CEN", async () => {
    const { fetch, urls } = fakeFetch(defaultHandler);
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const p = await c.getParcel({ ko: 1651, stParcele: "610/9" });
    expect(cqlOf(urls[0]!)).toBe("KO_ID=1651 AND ST_PARCELE='610/9'");
    expect(urls[0]!.searchParams.get("propertyName")).toContain("GEOM");
    expect(urls[0]!.searchParams.has("srsName")).toBe(false);
    expect(typeOf(urls[1]!)).toBe("SI.GURS.KN:PARCELE_X_RPE_OBCINE");
    expect(cqlOf(urls[1]!)).toBe("EID_PARCELA=100100000273784428");
    expect(p.eid).toBe("100100000273784428");
    expect(p.koId).toBe(1651);
    expect(p.koNaziv).toBe("BABNO POLJE");
    expect(p.povrsina).toBe(627);
    expect(p.upravniStatus).toBe("ni urejena");
    expect(p.boniteta).toBe(44);
    expect(p.obcina).toBe("Loška dolina");
    expect(p.centroid).toEqual({ e: 465052.81, n: 56602.74 });
    expect(p.centroidWgs84!.lat).toBeCloseTo(45.6484, 3);
    expect(p.centroidWgs84!.lon).toBeCloseTo(14.5516, 3);
    expect(p.geometry!.type).toBe("Polygon");
  });

  test("getParcel: po EID; ime KO se razreši; wgs84 doda srsName", async () => {
    const { fetch, urls } = fakeFetch(defaultHandler);
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    await c.getParcel({ eid: "100100000273784428" }, { wgs84: true });
    expect(cqlOf(urls[0]!)).toBe("EID=100100000273784428");
    expect(urls[0]!.searchParams.get("srsName")).toBe("EPSG:4326");
    await c.getParcel({ ko: "babno polje", stParcele: "610/9" });
    expect(typeOf(urls[2]!)).toBe("SI.GURS.KN:KATASTRSKE_OBCINE");
    expect(cqlOf(urls[3]!)).toBe("KO_ID=1651 AND ST_PARCELE='610/9'");
    await expect(c.getParcel({ eid: "abc" })).rejects.toBeInstanceOf(EprostorError);
    await expect(c.getParcel({})).rejects.toBeInstanceOf(EprostorError);
  });

  test("getParcel: centroid iz bbox, če ni E_CEN/N_CEN (tudi pri EPSG:4326)", async () => {
    const noCen = { ...PARCEL_610_9, properties: { ...PARCEL_610_9.properties, E_CEN: undefined, N_CEN: undefined } };
    const { fetch } = fakeFetch((u) => (typeOf(u).endsWith(":PARCELE") ? { body: fc([noCen]) } : defaultHandler(u)));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const p = await c.getParcel({ eid: "100100000273784428" });
    expect(p.centroid).toEqual({ e: 465052.81, n: 56602.74 });
    const wgsBbox = { ...noCen, bbox: [14.55143059, 45.64827294, 14.55185089, 45.64860512] };
    const { fetch: f2 } = fakeFetch((u) => (typeOf(u).endsWith(":PARCELE") ? { body: fc([wgsBbox]) } : defaultHandler(u)));
    const p2 = await new EprostorClient({ fetch: f2, minIntervalMs: 0 }).getParcel({ eid: "100100000273784428" }, { wgs84: true });
    expect(Math.abs(p2.centroid!.e - 465052.8)).toBeLessThan(1);
    expect(Math.abs(p2.centroid!.n - 56602.7)).toBeLessThan(1);
  });

  test("getParcel: ni najdena → EprostorError", async () => {
    const { fetch } = fakeFetch(() => ({ body: fc([]) }));
    await expect(new EprostorClient({ fetch, minIntervalMs: 0 }).getParcel({ eid: "100100000273784428" })).rejects.toThrow("ni najdena");
  });

  test("getParcelLandUse: 5 klicev, predponirana dejanska raba, preslikava", async () => {
    const { fetch, urls } = fakeFetch((u) => {
      const t = typeOf(u);
      if (t.endsWith("DEJANSKE_RABE")) return { body: fc([{ properties: { EID_PARCELA: "1", KG_VRSTA_DEJANSKE_RABE_SIFRA: null, KG_VRSTA_DEJANSKE_RABE_NAZIV: null, PO_VRSTA_DEJANSKE_RABE_SIFRA: 30, PO_VRSTA_DEJANSKE_RABE_NAZIV: "poseljena zemljišča", DELEZ: 76.8 } }]) };
      if (t.endsWith("NAMENSKE_RABE")) return { body: fc([{ properties: { VRSTA_NAMENSKE_RABE_SIFRA: 10130, VRSTA_NAMENSKE_RABE_NAZIV_SL: "površine podeželskega naselja", DELEZ: 100 } }]) };
      if (t.endsWith("POSEBNI_REZIMI")) return { body: fc([{ properties: { VRSTE_DEJANSKE_RABE_SIFRA: 20, VRSTE_DEJANSKE_RABE_NAZIV_SL: "gozdna zemljišča", DELEZ: 50 } }]) };
      if (t.endsWith("GOZDNO_GOSP_OBM")) return { body: fc([{ properties: { ODPRTOST: 100, RASTISCNI_KOEFICIENT: 11 } }]) };
      if (t.endsWith("BONITETE")) return { body: fc([{ properties: { BONITETA: 44, POVRSINA: 610.4944 } }]) };
      return { body: fc([]) };
    });
    const lu = await new EprostorClient({ fetch, minIntervalMs: 0 }).getParcelLandUse({ eid: "100100000273784428" });
    expect(urls.length).toBe(5);
    for (const u of urls) expect(cqlOf(u)).toBe("EID_PARCELA=100100000273784428");
    expect(lu.eid).toBe("100100000273784428");
    expect(lu.dejanskaRaba).toEqual([{ naziv: "poseljena zemljišča", sifra: 30, delez: 76.8 }]);
    expect(lu.namenskaRaba).toEqual([{ naziv: "površine podeželskega naselja", sifra: 10130, delez: 100 }]);
    expect(lu.posebniRezimi).toEqual([{ naziv: "gozdna zemljišča", sifra: 20, delez: 50 }]);
    expect(lu.gozdnoGospodarsko).toEqual([{ odprtost: 100, rastiscniKoeficient: 11 }]);
    expect(lu.bonitete).toEqual([{ boniteta: 44, povrsina: 610.4944 }]);
  });

  test("getParcelOwners: URL, preslikava, '/' in 'ni_podatka' → null, maskirano ostane", async () => {
    const owners = {
      pravice: [
        { eid_parcela: 100100000273784428, ko_id: 1651, st_parcele: "610/9", delez: "1/1", status_lastnika: "P - pravi lastnik", imetniki: [{ ms_osebe_nep: "/", ime_naziv: "Nekdo", naslov: "ni_podatka" }] },
        { eid_parcela: 100100000273784428, ko_id: 1651, st_parcele: "610/9", delez: "1/2", status_lastnika: "P - pravi lastnik", imetniki: [{ ms_osebe_nep: "***", ime_naziv: "Podatek ni javen", naslov: "***" }] },
      ],
    };
    const { fetch, urls } = fakeFetch(() => ({ body: owners }));
    const o = await new EprostorClient({ fetch, minIntervalMs: 0 }).getParcelOwners({ eid: "100100000273784428" });
    expect(urls[0]!.pathname).toBe("/javni-service-api/v1/external/std-service/features");
    expect(urls[0]!.searchParams.get("featureType")).toBe("JAVNI_SERVIS_LASTNIKI_PARCELE.JSON");
    expect(urls[0]!.searchParams.get("filter")).toBe("100100000273784428");
    expect(o).toEqual({
      eid: "100100000273784428",
      koId: 1651,
      stParcele: "610/9",
      pravice: [
        { delez: "1/1", status: "P - pravi lastnik", imetniki: [{ naziv: "Nekdo", naslov: null, maticna: null }] },
        { delez: "1/2", status: "P - pravi lastnik", imetniki: [{ naziv: "Podatek ni javen", naslov: "***", maticna: "***" }] },
      ],
    });
  });

  test("getParcelOwners: po KO+št najprej razreši EID; HTTP 400 → EprostorError s sporočilom", async () => {
    const { fetch, urls } = fakeFetch((u) => (u.pathname.includes("javni-service-api") ? { status: 400, body: { status: 400, message: "Provided filter value is not a building nor a land." } } : { body: fc([{ properties: { EID: "100100000273784428" } }]) }));
    const err = await new EprostorClient({ fetch, minIntervalMs: 0 }).getParcelOwners({ ko: 1651, stParcele: "610/9" }).catch((e) => e);
    expect(typeOf(urls[0]!)).toBe("SI.GURS.KN:PARCELE");
    expect(urls[0]!.searchParams.get("propertyName")).toBe("EID");
    expect(urls[1]!.searchParams.get("filter")).toBe("100100000273784428");
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toContain("not a building nor a land");
  });

  test("getParcelManagers: preslikava", async () => {
    const { fetch, urls } = fakeFetch(() => ({ body: fc([{ properties: { NAZIV: "DRSV", MS_OSEBE: "2632942000", NASLOV: "Celje", STATUS: "Začasen" } }]) }));
    const m = await new EprostorClient({ fetch, minIntervalMs: 0 }).getParcelManagers({ eid: "100100000273804200" });
    expect(typeOf(urls[0]!)).toBe("SI.GURS.KN:PARCELE_UPRAVLJAVCI");
    expect(cqlOf(urls[0]!)).toBe("EID_PARCELA=100100000273804200");
    expect(m).toEqual([{ naziv: "DRSV", naslov: "Celje", maticna: "2632942000", status: "Začasen" }]);
  });

  test("getParcelAtPoint: D96 neposredno; WGS84 (lat, lon) se samodejno pretvori", async () => {
    const { fetch, urls } = fakeFetch(defaultHandler);
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const r = await c.getParcelAtPoint(465052, 56600);
    expect(cqlOf(urls[0]!)).toBe("INTERSECTS(GEOM, POINT(465052 56600))");
    expect(r.length).toBe(1);
    expect(r[0]!.stParcele).toBe("610/9");
    expect(r[0]!.obcina).toBe("Loška dolina");
    await c.getParcelAtPoint(45.64827294, 14.5516427, { wgs84: true });
    const u = urls[2]!;
    const m = /POINT\(([\d.]+) ([\d.]+)\)/.exec(cqlOf(u));
    expect(m).not.toBeNull();
    expect(Math.abs(Number(m![1]) - 465052.86)).toBeLessThan(0.5);
    expect(Math.abs(Number(m![2]) - 56584.28)).toBeLessThan(0.5);
    expect(u.searchParams.get("srsName")).toBe("EPSG:4326");
  });

  test("findAddress: '55A' → HS_STEVILKA=55 AND HS_DODATEK='A'; ulica; parcele pod stavbo", async () => {
    const hs = {
      id: "NASLOVI_HS.100400000113254910",
      properties: { EID_HISNA_STEVILKA: "100400000113254910", OBCINA_NAZIV: "Loška dolina", NASELJE_NAZIV: "Babno Polje", ULICA_NAZIV: null, POSTNI_OKOLIS_SIFRA: 1386, POSTNI_OKOLIS_NAZIV: "Stari trg pri Ložu", HS_STEVILKA: 55, HS_DODATEK: "A", E: 464861, N: 56113, KO_ID: 1651, ST_STAVBE: 63, EID_STAVBA: "100200000223379880" },
      geometry: { type: "Point", coordinates: [464861, 56113] },
    };
    const { fetch, urls } = fakeFetch((u) => (typeOf(u).endsWith("NASLOVI_HS") ? { body: fc([hs]) } : defaultHandler(u)));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const hits = await c.findAddress({ naselje: "Babno Polje", hisnaStevilka: "55a", ulica: "Glavna", limit: 3 });
    expect(cqlOf(urls[0]!)).toBe("NASELJE_NAZIV ILIKE 'Babno Polje' AND HS_STEVILKA=55 AND HS_DODATEK='A' AND ULICA_NAZIV ILIKE '%Glavna%'");
    expect(urls[0]!.searchParams.get("count")).toBe("3");
    expect(urls[0]!.searchParams.get("propertyName")).toContain("EID_STAVBA");
    expect(typeOf(urls[1]!)).toBe("SI.GURS.KN:STAVBE_PARCELE");
    expect(cqlOf(urls[1]!)).toBe("EID_STAVBA=100200000223379880");
    expect(hits.length).toBe(1);
    const h = hits[0]!;
    expect(h.hisnaStevilka).toBe("55A");
    expect(h.ulica).toBeNull();
    expect(h.posta).toBe("1386 Stari trg pri Ložu");
    expect(h.koId).toBe(1651);
    expect(h.stStavbe).toBe(63);
    expect(h.eidStavba).toBe("100200000223379880");
    expect(h.point).toEqual({ e: 464861, n: 56113 });
    expect(h.pointWgs84!.lat).toBeCloseTo(45.648, 2);
    expect(h.parcele).toEqual([{ eid: "100100000273807328", koId: 1651, stParcele: "*105" }]);
    // brez dodatka, privzeti limit 5
    await c.findAddress({ naselje: "Babno Polje", hisnaStevilka: 55 });
    expect(cqlOf(urls[2]!)).toBe("NASELJE_NAZIV ILIKE 'Babno Polje' AND HS_STEVILKA=55");
    expect(urls[2]!.searchParams.get("count")).toBe("5");
  });

  test("listParcels: stranjenje, hasMore, EID kot niz", async () => {
    const page = fc(
      [
        { id: "PARCELE.100100000273804424", properties: { EID: "100100000273804424", ST_PARCELE: "*1", POVRSINA: 183, E_CEN: 464876.6, N_CEN: 56327.82 } },
        { id: "PARCELE.100100000273804556", properties: { EID: "100100000273804556", ST_PARCELE: "*10", POVRSINA: 205, E_CEN: 464975.9, N_CEN: 56175.18 } },
      ],
      { totalFeatures: 2828, numberMatched: 2828, numberReturned: 2 },
    );
    const { fetch, urls } = fakeFetch((u) => (typeOf(u).endsWith(":PARCELE") ? { body: page } : defaultHandler(u)));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const l = await c.listParcels("babno", { limit: 2, offset: 10 });
    expect(typeOf(urls[0]!)).toBe("SI.GURS.KN:KATASTRSKE_OBCINE");
    const u = urls[1]!;
    expect(cqlOf(u)).toBe("KO_ID=1651");
    expect(u.searchParams.get("count")).toBe("2");
    expect(u.searchParams.get("startIndex")).toBe("10");
    expect(u.searchParams.get("sortBy")).toBe("ST_PARCELE");
    expect(u.searchParams.get("propertyName")).not.toContain("GEOM");
    expect(l).toMatchObject({ koId: 1651, koNaziv: "BABNO POLJE", total: 2828, offset: 10, count: 2, hasMore: true });
    expect(l.items[0]).toEqual({ eid: "100100000273804424", stParcele: "*1", povrsina: 183, centroid: { e: 464876.6, n: 56327.82 } });
    // zadnja stran
    const last = await c.listParcels(1651, { limit: 2, offset: 2826 });
    expect(last.hasMore).toBe(false);
    // privzeti limit 100, zgornja meja 5000
    await c.listParcels(1651);
    expect(urls[urls.length - 1]!.searchParams.get("count")).toBe("100");
    await c.listParcels(1651, { limit: 99999 });
    expect(urls[urls.length - 1]!.searchParams.get("count")).toBe("5000");
  });

  test("throttle: zahteve so razmaknjene vsaj za minIntervalMs tudi pri Promise.all", async () => {
    const times: number[] = [];
    const timedFetch = (async () => {
      times.push(performance.now());
      return new Response(JSON.stringify(fc([])));
    }) as unknown as typeof fetch;
    const c = new EprostorClient({ fetch: timedFetch, minIntervalMs: 25 });
    await Promise.all([c.wfs("A"), c.wfs("B"), c.wfs("C")]);
    expect(times.length).toBe(3);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(20);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(20);
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1)

describe.skipIf(!process.env.EPROSTOR_LIVE)("EprostorClient (živo, ipi.eprostor.gov.si)", () => {
  const c = new EprostorClient();
  const EID = "100100000273784428";

  test("wfs: surov GetFeature + XML napaka", async () => {
    const r = await c.wfs("KATASTRSKE_OBCINE", { cql: "KO_ID=1651", propertyName: ["KO_ID", "NAZIV"] });
    expect(r.numberMatched).toBe(1);
    expect(r.features[0]!.properties.NAZIV).toBe("BABNO POLJE");
    const err = await c.wfs("NOPE").catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toContain("unknown");
  }, 30_000);

  test("findKo / resolveKo", async () => {
    expect(await c.findKo("babno")).toEqual([{ koId: 1651, naziv: "BABNO POLJE" }]);
    expect(await c.resolveKo(1651)).toEqual({ koId: 1651, naziv: "BABNO POLJE" });
    expect(await c.resolveKo("Babno Polje")).toEqual({ koId: 1651, naziv: "BABNO POLJE" });
    expect(await c.resolveKo("polje")).toEqual({ koId: 1747, naziv: "POLJE" }); // točno ujemanje zmaga
    const err = await c.resolveKo("polj").catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.hint).toContain("1651 BABNO POLJE");
  }, 30_000);

  test("getParcel 610/9", async () => {
    const p = await c.getParcel({ ko: "babno polje", stParcele: "610/9" });
    expect(p.eid).toBe(EID);
    expect(p.koId).toBe(1651);
    expect(p.koNaziv).toBe("BABNO POLJE");
    expect(p.povrsina).toBe(627);
    expect(p.obcina).toBe("Loška dolina");
    expect(p.upravniStatus).toBe("ni urejena");
    expect(p.boniteta).toBe(44);
    expect(p.centroid!.e).toBeCloseTo(465052.81, 1);
    expect(p.centroid!.n).toBeCloseTo(56602.74, 1);
    expect(p.geometry!.type).toBe("Polygon");
    const w = await c.getParcel({ eid: EID }, { wgs84: true });
    const ring = (w.geometry!.coordinates as number[][][])[0]!;
    expect(ring.some(([lon, lat]) => Math.abs(lat! - 45.64827294) < 1e-6 && Math.abs(lon! - 14.5516427) < 1e-6)).toBe(true);
    expect(w.centroidWgs84!.lat).toBeCloseTo(45.6484, 3);
  }, 60_000);

  test("resolveParcelEid", async () => {
    expect(await c.resolveParcelEid({ ko: 1651, stParcele: "610/9" })).toBe(EID);
    expect(await c.resolveParcelEid({ eid: EID })).toBe(EID);
    await expect(c.resolveParcelEid({ ko: 1651, stParcele: "999999/999" })).rejects.toBeInstanceOf(EprostorError);
  }, 30_000);

  test("getParcelLandUse 610/9", async () => {
    const lu = await c.getParcelLandUse({ eid: EID });
    expect(lu.eid).toBe(EID);
    expect(lu.dejanskaRaba.length).toBeGreaterThanOrEqual(1);
    expect(lu.dejanskaRaba.some((r) => r.naziv === "poseljena zemljišča" && r.sifra === 30)).toBe(true);
    expect(lu.dejanskaRaba.every((r) => r.naziv !== "" && r.delez != null)).toBe(true);
    expect(lu.namenskaRaba).toEqual([{ naziv: "površine podeželskega naselja", sifra: 10130, delez: 100 }]);
    expect(lu.bonitete).toEqual([{ boniteta: 44, povrsina: 610.4944 }]);
    expect(Array.isArray(lu.posebniRezimi)).toBe(true);
    expect(Array.isArray(lu.gozdnoGospodarsko)).toBe(true);
  }, 60_000);

  test("getParcelOwners 610/9 (pravna oseba) in *105 (maskirano)", async () => {
    const o = await c.getParcelOwners({ ko: 1651, stParcele: "610/9" });
    expect(o.eid).toBe(EID);
    expect(o.koId).toBe(1651);
    expect(o.stParcele).toBe("610/9");
    expect(o.pravice[0]!.delez).toBe("1/1");
    expect(o.pravice[0]!.imetniki[0]!.naziv).toContain("KGZ KRPAN");
    expect(o.pravice[0]!.imetniki[0]!.maticna).toBe("5808065000");
    const m = await c.getParcelOwners({ eid: "100100000273807328" });
    expect(m.pravice.length).toBeGreaterThan(0);
    expect(m.pravice[0]!.imetniki[0]!.naziv).toBe("Podatek ni javen");
  }, 60_000);

  test("getParcelManagers 1322 (DRSV, Začasen)", async () => {
    const m = await c.getParcelManagers({ ko: 1651, stParcele: "1322" });
    expect(m.length).toBe(1);
    expect(m[0]!.naziv).toContain("Direkcija Republike Slovenije za vode");
    expect(m[0]!.maticna).toBe("2632942000");
    expect(m[0]!.status).toBe("Začasen");
    expect(await c.getParcelManagers({ eid: EID })).toEqual([]);
  }, 60_000);

  test("getParcelAtPoint: D96 in WGS84", async () => {
    const a = await c.getParcelAtPoint(465052, 56600);
    expect(a.map((p) => p.stParcele)).toEqual(["610/9"]);
    expect(a[0]!.obcina).toBe("Loška dolina");
    // oglišče si delijo sosednje parcele – zadošča, da je 610/9 med njimi
    const b = await c.getParcelAtPoint(45.64827294, 14.5516427, { wgs84: true });
    expect(b.map((p) => p.stParcele)).toContain("610/9");
    const ring = (b.find((p) => p.stParcele === "610/9")!.geometry!.coordinates as number[][][])[0]!;
    expect(Math.abs(ring[0]![0]! - 14.55) < 0.01).toBe(true);
  }, 60_000);

  test("findAddress Babno Polje 55", async () => {
    const hits = await c.findAddress({ naselje: "Babno Polje", hisnaStevilka: 55 });
    expect(hits.length).toBe(1);
    const h = hits[0]!;
    expect(h.obcina).toBe("Loška dolina");
    expect(h.naselje).toBe("Babno Polje");
    expect(h.ulica).toBeNull();
    expect(h.hisnaStevilka).toBe("55");
    expect(h.posta).toBe("1386 Stari trg pri Ložu");
    expect(h.koId).toBe(1651);
    expect(h.stStavbe).toBe(63);
    expect(h.eidStavba).toBe("100200000223379880");
    expect(h.point).toEqual({ e: 464861, n: 56113 });
    expect(h.parcele).toEqual([{ eid: "100100000273807328", koId: 1651, stParcele: "*105" }]);
    expect(await c.findAddress({ naselje: "Babno Polje", hisnaStevilka: "55A" })).toEqual([]);
  }, 60_000);

  test("listParcels KO 1651 (2828 parcel)", async () => {
    const l = await c.listParcels("babno polje", { limit: 5 });
    expect(l).toMatchObject({ koId: 1651, koNaziv: "BABNO POLJE", total: 2828, offset: 0, count: 5, hasMore: true });
    expect(l.items[0]!.eid).toMatch(/^\d{18}$/);
    expect(l.items[0]!.povrsina).toBeGreaterThan(0);
    expect(l.items[0]!.centroid).not.toBeNull();
    const last = await c.listParcels(1651, { limit: 5, offset: 2825 });
    expect(last.count).toBe(3);
    expect(last.hasMore).toBe(false);
  }, 60_000);
});
