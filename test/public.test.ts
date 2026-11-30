import { describe, expect, test } from "bun:test";
import { PNG } from "pngjs";
import { EprostorClient } from "../src/client";
import { formatPublic } from "../src/format";
import { MAX_GET_URL, parcelStyleRequest, parcelStyleSld, readPngText, type Bbox } from "../src/map";
import {
  PublicOwnersClient,
  aggregate,
  buildParcels,
  classifyOwner,
  filterParcels,
  legendAnnotations,
  legendCorner,
  legendEntries,
  matchesAny,
  ownerNote,
  parcelWord,
  renderPublicMap,
  shortManager,
  type PublicParcel,
} from "../src/public";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno

const E = (n: number) => `1001000002738${String(n).padStart(5, "0")}`;
const DRSI = "MINISTRSTVO ZA INFRASTRUKTURO IN ENERGETIKO, DIREKCIJA REPUBLIKE SLOVENIJE ZA INFRASTRUKTURO";

const OWNER_ROWS = [
  { OSEBA_ID: 1, MS_OSEBE: "5854814000", NAZIV: "Republika Slovenija", NASLOV: "Gregorčičeva 20, Ljubljana", EID_PARCELA: E(1), ST_PARCELE: "100/1", E_CEN: 465000, N_CEN: 56500, STATUS_LASTNIKA: "P - pravi lastnik" },
  // Solastnina: ista parcela, dva lastnika različnih razredov.
  { OSEBA_ID: 2, MS_OSEBE: "5880165000", NAZIV: "OBČINA LOŠKA DOLINA", NASLOV: "Stari trg", EID_PARCELA: E(2), ST_PARCELE: "*81", E_CEN: 465100, N_CEN: 56600, STATUS_LASTNIKA: "P - pravi lastnik" },
  { OSEBA_ID: 3, MS_OSEBE: "1234567000", NAZIV: "ŽUPNIJA STARI TRG PRI LOŽU", NASLOV: "Stari trg", EID_PARCELA: E(2), ST_PARCELE: "*81", E_CEN: 465100, N_CEN: 56600, STATUS_LASTNIKA: "P - pravi lastnik" },
  { OSEBA_ID: 4, MS_OSEBE: null, NAZIV: "Javno dobro v lasti Republike Slovenije", NASLOV: null, EID_PARCELA: E(3), ST_PARCELE: "1310/6", E_CEN: 464900, N_CEN: 56400, STATUS_LASTNIKA: "P - pravi lastnik" },
  // Del stavbe (brez EID_PARCELA).
  { OSEBA_ID: 5, MS_OSEBE: "5240581000", NAZIV: "PROSTOVOLJNO GASILSKO DRUŠTVO BABNO POLJE", EID_PARCELA: null, EID_STAVBA: "100200000223379286", EID_DEL_STAVBE: "100300000288418481", ST_STAVBE: 3, ST_DELA_STAVBE: 1 },
];
const MANAGER_ROWS = [
  { OSEBA_ID: 3827060, NAZIV: DRSI, MS_OSEBE: "2633060000", NASLOV: "Hajdrihova 2a", STATUS: "Dokončen", ST_PARCELE: "1310/6", EID_PARCELA: E(3) },
  { OSEBA_ID: 77, NAZIV: "Slovenski državni gozdovi, d. o. o.", MS_OSEBE: "8106487000", NASLOV: "Kočevje", STATUS: "Začasen", ST_PARCELE: "200", EID_PARCELA: E(4) },
];
const AREAS = new Map([
  [E(1), { stParcele: "100/1", povrsina: 10_000, centroid: { e: 465000, n: 56500 } }],
  [E(2), { stParcele: "*81", povrsina: 500, centroid: { e: 465100, n: 56600 } }],
  [E(3), { stParcele: "1310/6", povrsina: 2_000, centroid: { e: 464900, n: 56400 } }],
  [E(4), { stParcele: "200", povrsina: 40_000, centroid: { e: 470000, n: 60000 } }],
]);
const ACTS = new Map([[`${E(3)}|3827060`, [{ upravniAkt: "Sprememba MŠ", datumVpisa: "2026-09-03", status: "Dokončen" }]]]);

function built() {
  return buildParcels(1651, OWNER_ROWS, MANAGER_ROWS, AREAS, ACTS);
}

// ------------------------------------------------------------------ razvrstitev

describe("public: razvrstitev lastnikov in upravljavcev", () => {
  test("classifyOwner (Gozdar + javno dobro + družbena lastnina)", () => {
    expect(classifyOwner("Republika Slovenija")).toBe("drzava");
    expect(classifyOwner("REPUBLIKA SLOVENIJA")).toBe("drzava");
    expect(classifyOwner("OBČINA LOŠKA DOLINA")).toBe("obcina");
    expect(classifyOwner("MESTNA OBČINA NOVA GORICA")).toBe("obcina");
    expect(classifyOwner("JAVNO DOBRO")).toBe("javno_dobro");
    expect(classifyOwner("Javno dobro v lasti Republike Slovenije")).toBe("javno_dobro");
    expect(classifyOwner("Družbena lastnina, imetnik pravice uporabe Merkator - Kmetijska zadruga Cerknica")).toBe("druzbena");
    expect(classifyOwner("ŽUPNIJA STARI TRG PRI LOŽU")).toBe("podjetje");
    expect(classifyOwner("LOVSKA DRUŽINA BABNO POLJE")).toBe("podjetje");
    expect(classifyOwner("ELEKTRO LJUBLJANA d.d.")).toBe("podjetje");
  });

  test("ownerNote", () => {
    expect(ownerNote("Javno dobro v lasti Republike Slovenije")).toBe("v lasti RS");
    expect(ownerNote("JAVNO DOBRO")).toBeUndefined();
    expect(ownerNote("Družbena lastnina, imetnik pravice uporabe Merkator - Kmetijska zadruga Cerknica")).toBeUndefined();
  });

  test("shortManager", () => {
    expect(shortManager(DRSI)).toBe("DRSI");
    expect(shortManager("Slovenski državni gozdovi, d. o. o.")).toBe("SiDG");
    expect(shortManager("SKLAD KMETIJSKIH ZEMLJIŠČ IN GOZDOV RS")).toBe("Sklad KZG");
    expect(shortManager("Ministrstvo za okolje in prostor, Direkcija Republike Slovenije za vode")).toBe("DRSV");
    expect(shortManager("MINISTRSTVO ZA NOTRANJE ZADEVE IN JAVNO UPRAVO")).toBe("MNZ");
    expect(shortManager("OBČINA LOŠKA DOLINA")).toBe("Občina Loška dolina");
    expect(shortManager("Neki zavod")).toBe("Neki zavod");
  });

  test("matchesAny: brez razlik v črkah in strešicah, tudi kratka oznaka", () => {
    expect(matchesAny(["občina loška dolina"], "OBČINA LOŠKA DOLINA")).toBe(true);
    expect(matchesAny(["obcina loska"], "OBČINA LOŠKA DOLINA")).toBe(true);
    expect(matchesAny(["DRSI"], DRSI, "DRSI")).toBe(true);
    expect(matchesAny(["drsi"], DRSI)).toBe(false);
    expect(matchesAny([""], "x")).toBe(false);
  });

  test("parcelWord", () => {
    expect([1, 2, 3, 5, 101, 102, 111].map(parcelWord)).toEqual(["1 parcela", "2 parceli", "3 parcele", "5 parcel", "101 parcela", "102 parceli", "111 parcel"]);
  });
});

// ------------------------------------------------------------------ združevanje

describe("public: parcele in zbirniki", () => {
  test("buildParcels: solastnina, deli stavb, upravljavci z upravnim aktom", () => {
    const { parcels, buildingParts } = built();
    expect(parcels.map((p) => p.stParcele)).toEqual(["*81", "100/1", "200", "1310/6"]);
    const co = parcels.find((p) => p.eid === E(2))!;
    expect(co.owners.length).toBe(2);
    expect(co.classes).toEqual(["obcina", "podjetje"]);
    expect(co.cls).toBe("obcina");
    const jd = parcels.find((p) => p.eid === E(3))!;
    expect(jd.cls).toBe("javno_dobro");
    expect(jd.owners[0]!.opomba).toBe("v lasti RS");
    expect(jd.managers[0]).toMatchObject({ short: "DRSI", status: "Dokončen", upravniAkt: "Sprememba MŠ", datumVpisa: "2026-09-03" });
    const only = parcels.find((p) => p.eid === E(4))!;
    expect(only.cls).toBe("samo_upravljavec");
    expect(only.owners).toEqual([]);
    expect(only.managers[0]!.upravniAkt).toBeNull();
    expect(buildingParts.length).toBe(1);
    expect(buildingParts[0]!.naziv).toContain("GASILSKO");
  });

  test("aggregate: solastniška parcela šteje enkrat v razredu, pri vsakem lastniku enkrat", () => {
    const a = aggregate(built().parcels);
    expect(a.parcels).toBe(4);
    expect(a.areaM2).toBe(52_500);
    expect(a.byClass.map((c) => [c.cls, c.parcels, c.areaM2])).toEqual([
      ["drzava", 1, 10_000],
      ["javno_dobro", 1, 2_000],
      ["obcina", 1, 500],
      ["samo_upravljavec", 1, 40_000],
    ]);
    expect(a.byOwner.find((o) => o.naziv.startsWith("ŽUPNIJA"))).toMatchObject({ parcels: 1, areaM2: 500, cls: "podjetje" });
    expect(a.byOwner.find((o) => o.naziv.startsWith("OBČINA"))).toMatchObject({ parcels: 1, areaM2: 500 });
    expect(a.byManager.map((m) => [m.short, m.parcels, m.statuses])).toEqual([
      ["SiDG", 1, { Začasen: 1 }],
      ["DRSI", 1, { Dokončen: 1 }],
    ]);
  });

  test("filterParcels: razredi, lastnik, upravljavec po kratki oznaki, brez upravljavcev", () => {
    const ps = built().parcels;
    expect(filterParcels(ps, { classes: ["podjetje"] }).map((p) => p.eid)).toEqual([E(2)]);
    expect(filterParcels(ps, { owner: ["obcina loska"] }).map((p) => p.eid)).toEqual([E(2)]);
    expect(filterParcels(ps, { manager: ["DRSI"] }).map((p) => p.eid)).toEqual([E(3)]);
    const noMgr = filterParcels(ps, { includeManagers: false });
    expect(noMgr.length).toBe(3);
    expect(noMgr.every((p) => p.managers.length === 0)).toBe(true);
  });

  test("formatPublic: tabele in noga o fizičnih osebah", () => {
    const ps = built().parcels;
    const r = {
      koId: 1651, koNaziv: "BABNO POLJE", filters: { owner: [], manager: [], classes: null, includeManagers: true },
      matchedOwners: [], matchedManagers: [], ...aggregate(ps), total: ps.length, offset: 0, count: ps.length, hasMore: false, items: ps,
      buildingParts: { count: 1, byOwner: [{ naziv: "PGD", parts: 1 }] }, queriedAt: "2026-10-08T12:00:00+02:00",
    };
    const md = formatPublic(r, { list: true });
    expect(md).toContain("| Država (RS) | 1 | 1,00 |");
    expect(md).toContain("| DRSI |");
    expect(md).toContain("| 1310/6 | 2000 m² | Javno dobro v lasti Republike Slovenije (v lasti RS) | javno_dobro | DRSI (Dokončen, Sprememba MŠ, 2026-09-03) |");
    expect(md).toContain("fizične osebe niso prikazane");
    expect(md).toContain("LASTNISTVO_PRAVNIH_OSEB in PARCELE_UPRAVLJAVCI");
    expect(md).toContain("2026-10-08");
  });
});

// ------------------------------------------------------------------ SLD in legenda

describe("public: SLD po razredih in legenda", () => {
  const b: Bbox = [464500, 56000, 465700, 56900];

  test("parcelStyleSld: en FeatureTypeStyle na neprazno skupino, ogc:Or, črtkano brez polnila", () => {
    const sld = parcelStyleSld([
      { eids: [E(1), E(2)], stroke: "#1565C0", fill: "#1565C0", fillOpacity: 0.3 },
      { eids: [], stroke: "#2E7D32", fill: "#2E7D32" },
      { eids: [E(3)], stroke: "#FFD600", dash: [10, 6], width: 3 },
    ]);
    expect(sld.match(/<FeatureTypeStyle>/g)!.length).toBe(2);
    expect(sld.match(/<ogc:Or>/g)!.length).toBe(1);
    expect(sld).toContain("<Name>SI.GURS.KN:OSNOVNI_PARCELE</Name>");
    expect(sld).toContain(`<ogc:Literal>${E(3)}</ogc:Literal>`);
    expect(sld).toContain('<CssParameter name="stroke-dasharray">10 6</CssParameter>');
    expect(sld).not.toContain("#2E7D32");
    expect(() => parcelStyleSld([{ eids: ["x"], stroke: "#000000" }])).toThrow(EprostorError);
    expect(() => parcelStyleSld([{ eids: [], stroke: "#000000" }])).toThrow(EprostorError);
  });

  test("parcelStyleRequest: GET za malo EID-jev, POST nad MAX_GET_URL", () => {
    const small = parcelStyleRequest("javni lastniki", [{ eids: [E(1)], stroke: "#1565C0" }], b, 800, 600);
    expect(small.postBody).toBeUndefined();
    expect(new URL(small.url).searchParams.get("SLD_BODY")).toContain(E(1));
    const many = Array.from({ length: 300 }, (_, i) => E(i + 1));
    const big = parcelStyleRequest("javni lastniki", [{ eids: many, stroke: "#1565C0", fill: "#1565C0" }], b, 800, 600);
    expect(big.postBody).toBeDefined();
    expect(new URL(big.url).searchParams.get("SLD_BODY")).toBeNull();
    expect(new URL(big.url).searchParams.get("LAYERS")).toBe("SI.GURS.KN:OSNOVNI_PARCELE");
    expect(big.sourceUrl!.length).toBeGreaterThan(MAX_GET_URL);
    expect(new URLSearchParams(big.postBody!).get("SLD_BODY")).toContain(E(300));
  });

  test("legendEntries in legendAnnotations: števila, črtkane obrobe, sidro levo", () => {
    const entries = legendEntries(
      [{ cls: "drzava", parcels: 394 }, { cls: "obcina", parcels: 2 }],
      [{ label: "DRSI", parcels: 31, color: "#FFD600" }],
    );
    expect(entries.map((e) => e.label)).toEqual(["Država (RS): 394 parcel", "Občina: 2 parceli", "Upravljavec DRSI: 31 parcel"]);
    const anns = legendAnnotations("Javni lastniki – k. o. 1651 BABNO POLJE", entries, b, 1800, "opomba");
    const labels = anns.filter((a) => a.label).map((a) => a.label);
    expect(labels).toEqual(["Javni lastniki – k. o. 1651 BABNO POLJE", ...entries.map((e) => e.label), "opomba"]);
    const swatches = anns.filter((a) => a.type === "polygon").slice(1);
    expect(swatches[0]).toMatchObject({ fill: "#1565C0", color: "#1565C0" });
    expect(swatches[2]!.dash).toEqual([5, 3]);
    expect(anns.filter((a) => a.label).every((a) => a.labelAnchor![0] === 0)).toBe(true);
    // Legenda je v spodnjem levem kotu obsega.
    const bg = anns[0]!.coords;
    expect(bg[0]![0]).toBeGreaterThan(b[0]);
    expect(bg[0]![1]).toBeGreaterThan(b[1]);
    expect(bg[2]![0]).toBeLessThan((b[0] + b[2]) / 2 + 300);
  });
});

describe("public: kot legende", () => {
  const b: Bbox = [0, 0, 1000, 1000];
  const box = [[10, 10], [310, 10], [310, 210], [10, 210]];
  test("izbere kot brez parcel; ob enakem številu spodaj levo", () => {
    expect(legendCorner([], box, b)).toBe("sw");
    expect(legendCorner([{ e: 100, n: 100 }], box, b)).toBe("se");
    expect(legendCorner([{ e: 100, n: 100 }, { e: 900, n: 100 }], box, b)).toBe("nw");
    expect(legendCorner([{ e: 100, n: 100 }, { e: 900, n: 100 }, { e: 100, n: 900 }], box, b)).toBe("ne");
  });
  test("legendAnnotations v kotu ne: podlaga ob zgornjem desnem robu", () => {
    const anns = legendAnnotations("Naslov", [{ label: "Država (RS): 1 parcela", color: "#1565C0", kind: "fill" }], b, 1000, undefined, "ne");
    const bg = anns[0]!.coords;
    expect(bg[1]![0]).toBeCloseTo(1000 - 18, 5);
    expect(bg[2]![1]).toBeCloseTo(1000 - 18, 5);
  });
});

// ------------------------------------------------------------------ odjemalec in karta (lažni fetch)

function fc(features: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return { type: "FeatureCollection", features: features.map((p, i) => ({ type: "Feature", id: `X.${i}`, geometry: null, properties: p, ...extra })), numberMatched: features.length };
}

function fakeFetch() {
  const reqs: { url: URL; method: string; body: string }[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? "GET";
    reqs.push({ url, method, body: String(init?.body ?? "") });
    const t = (url.searchParams.get("typeName") ?? "").replace("SI.GURS.KN:", "");
    const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (t === "KATASTRSKE_OBCINE") {
      return json({ type: "FeatureCollection", features: [{ type: "Feature", id: "K.1", geometry: null, properties: { KO_ID: 1651, NAZIV: "BABNO POLJE" }, bbox: [464000, 55000, 466000, 58000] }] });
    }
    if (t === "LASTNISTVO_PRAVNIH_OSEB") return json(fc(OWNER_ROWS));
    if (t === "PARCELE_UPRAVLJAVCI") return json(fc(MANAGER_ROWS));
    if (t === "UPRAVLJAVCI_X_PARCELE") return json(fc([{ UPRAVLJAVEC_ID: 12629, EID_PARCELA: E(3), UPRAVNI_AKT: "Sprememba MŠ", DATUM_VPISA: "2026-09-03T00:00:00Z", STATUS_UPRAVLJAVCA_NAZIV_SL: "Dokončen" }]));
    if (t === "UPRAVLJAVCI") return json(fc([{ UPRAVLJAVEC_ID: 12629, OSEBA_ID: 3827060 }]));
    if (t === "PARCELE") return json(fc([...AREAS.entries()].map(([eid, a]) => ({ EID: eid, ST_PARCELE: a.stParcele, POVRSINA: a.povrsina, E_CEN: a.centroid.e, N_CEN: a.centroid.n }))));
    const w = Number(url.searchParams.get("WIDTH")), h = Number(url.searchParams.get("HEIGHT"));
    const p = new PNG({ width: w, height: h });
    return new Response(new Uint8Array(PNG.sync.write(p)), { headers: { "content-type": "image/png" } });
  };
  return { fetch: fn as unknown as typeof fetch, reqs };
}

describe("PublicOwnersClient (lažni fetch)", () => {
  test("loadKo: pet poizvedb, povezava upravnega akta prek UPRAVLJAVCI, predpomnjenje", async () => {
    const f = fakeFetch();
    const pub = new PublicOwnersClient(new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 }));
    const r = await pub.listPublicParcels({ ko: 1651, managerQuery: "DRSI" });
    expect(r.matchedManagers).toEqual([DRSI]);
    expect(r.items!.map((p) => p.stParcele)).toEqual(["1310/6"]);
    expect(r.items![0]!.managers[0]!.upravniAkt).toBe("Sprememba MŠ");
    const n = f.reqs.length;
    const s = await pub.summary(1651);
    expect(f.reqs.length).toBe(n);
    expect(s.items).toBeUndefined();
    expect(s.parcels).toBe(4);
    expect(s.buildingParts.count).toBe(1);
    expect(s.sources.some((u) => u.includes("LASTNISTVO_PRAVNIH_OSEB"))).toBe(true);
    const types = f.reqs.map((q) => q.url.searchParams.get("typeName"));
    expect(types.filter((t) => t === "SI.GURS.KN:LASTNISTVO_PRAVNIH_OSEB").length).toBe(1);
    expect(f.reqs.find((q) => q.url.searchParams.get("typeName") === "SI.GURS.KN:UPRAVLJAVCI")!.url.searchParams.get("cql_filter")).toBe("UPRAVLJAVEC_ID IN (12629)");
  });

  test("ownerParcels in neznan razred", async () => {
    const f = fakeFetch();
    const pub = new PublicOwnersClient(new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 }));
    const r = await pub.ownerParcels(1651, "občina loška dolina");
    expect(r.matchedOwners).toEqual(["OBČINA LOŠKA DOLINA"]);
    expect(r.total).toBe(1);
    await expect(pub.listPublicParcels({ ko: 1651, classes: ["xx" as never] })).rejects.toThrow(EprostorError);
  });

  test("renderPublicMap (bbox): KO iz obsega, POST ali GET SLD, legenda, metapodatki s klicem in števili", async () => {
    const f = fakeFetch();
    const client = new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 });
    const m = await renderPublicMap(client, new PublicOwnersClient(client), {
      bbox: [464800, 56300, 465200, 56700],
      managerQuery: ["DRSI", "SiDG"],
      width: 400,
      invocation: "test javni-karta --bbox 464800,56300,465200,56700",
    });
    expect(m.kos).toEqual([{ koId: 1651, naziv: "BABNO POLJE" }]);
    expect(m.counts.find((c) => c.cls === "drzava")!.parcels).toBe(1);
    expect(m.counts.find((c) => c.cls === "javno_dobro")!.parcels).toBe(1);
    // SiDG parcela je daleč izven izreza: ni štetja, ni obrobe.
    expect(m.managerCounts.map((x) => [x.label, x.parcels])).toEqual([["DRSI", 1], ["SiDG", 0]]);
    const ko = f.reqs.find((q) => q.url.searchParams.get("typeName") === "SI.GURS.KN:KATASTRSKE_OBCINE")!;
    expect(ko.url.searchParams.get("cql_filter")).toBe("BBOX(GEOM, 464800, 56300, 465200, 56700)");
    const styled = f.reqs.find((q) => (q.url.searchParams.get("SLD_BODY") ?? new URLSearchParams(q.body).get("SLD_BODY") ?? "").includes("OSNOVNI_PARCELE") && q.url.searchParams.get("LAYERS") === "SI.GURS.KN:OSNOVNI_PARCELE")!;
    const sld = styled.url.searchParams.get("SLD_BODY") ?? new URLSearchParams(styled.body).get("SLD_BODY")!;
    expect(sld).toContain(E(1));
    expect(sld).not.toContain(E(4));
    const meta = readPngText(m.png);
    expect(meta.Comment).toContain("klic: test javni-karta --bbox 464800,56300,465200,56700");
    expect(meta.Comment).toContain("razred drzava (Država (RS)): 1 parcela");
    expect(meta.Comment).toContain("upravljavec »DRSI« (DRSI): 1 parcela");
    expect(meta.Comment).toContain("fizične osebe niso prikazane");
    expect(meta.Source).toContain("SLD_BODY (parcele po razredih lastnikov/upravljavcev)");
    expect(meta.Comment).toContain("Upravljavec DRSI: 1 parcela");
    expect(m.layers.some((l) => l.startsWith("javni lastniki"))).toBe(true);
  });

  test("renderPublicMap: brez ko in bbox → napaka", async () => {
    const f = fakeFetch();
    const client = new EprostorClient({ fetch: f.fetch, minIntervalMs: 0 });
    await expect(renderPublicMap(client, new PublicOwnersClient(client), { invocation: "x" })).rejects.toThrow(EprostorError);
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1)

describe.skipIf(!process.env.EPROSTOR_LIVE)("javni lastniki (živo, ipi.eprostor.gov.si)", () => {
  const pub = new PublicOwnersClient(new EprostorClient());

  test("KO 1651: RS ≥ 300, Občina Loška dolina ≥ 40, DRSI ≥ 150, upravni akti povezani", async () => {
    const r = await pub.summary(1651);
    const by = (n: string) => r.byOwner.find((o) => o.naziv.toUpperCase() === n)?.parcels ?? 0;
    expect(by("REPUBLIKA SLOVENIJA")).toBeGreaterThanOrEqual(300);
    expect(by("OBČINA LOŠKA DOLINA")).toBeGreaterThanOrEqual(40);
    expect(r.byManager.find((m) => m.short === "DRSI")!.parcels).toBeGreaterThanOrEqual(150);
    expect(r.byOwner.find((o) => o.naziv === "MESTNA OBČINA NOVA GORICA")?.cls).toBe("obcina");
    const all = await pub.listPublicParcels({ ko: 1651, limit: 5000 });
    const mgrs = all.items!.flatMap((p: PublicParcel) => p.managers);
    expect(mgrs.length).toBeGreaterThanOrEqual(400);
    expect(mgrs.filter((m) => m.status).length).toBe(mgrs.length);
    expect(mgrs.filter((m) => m.datumVpisa || m.upravniAkt).length).toBeGreaterThan(0);
    expect(all.items!.every((p) => p.povrsina != null)).toBe(true);
  }, 120_000);
});
