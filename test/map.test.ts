import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import { EprostorClient } from "../src/client";
import {
  ARSO_EXPORT,
  LAND_USE_OPACITY,
  WMS_CADASTRE,
  WMS_LAND_USE,
  WMS_PUBLIC,
  buildLayerRequests,
  composite,
  decodeLayer,
  expandBbox,
  highlightSld,
  imageSize,
  readPngText,
  renderMap,
  resolveExtent,
  writePngText,
  itxtChunk,
  crc32,
  wmsUrl,
  annotationSld,
  type Bbox,
} from "../src/map";
import { EprostorError } from "../src/types";

// ------------------------------------------------------------------ pomožno

/** Majhen PNG w×h, enobarven RGBA. */
function solid(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h * 4; i += 4) {
    p.data[i] = rgba[0]; p.data[i + 1] = rgba[1]; p.data[i + 2] = rgba[2]; p.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(p);
}

function px(p: PNG, x: number, y: number): number[] {
  const i = (y * p.width + x) * 4;
  return [p.data[i]!, p.data[i + 1]!, p.data[i + 2]!, p.data[i + 3]!];
}

const PARCEL_FC = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "PARCELE.100100000273784428",
      geometry: { type: "Polygon", coordinates: [[[465052.86, 56584.28], [465069.24, 56600], [465036.38, 56621.2], [465052.86, 56584.28]]] },
      properties: { EID: "100100000273784428", KO_ID: 1651, NAZIV: "1651 BABNO POLJE", ST_PARCELE: "610/9", POVRSINA: 627, E_CEN: 465052.81, N_CEN: 56602.74 },
    },
  ],
  numberMatched: 1,
};
const RPE_FC = { type: "FeatureCollection", features: [{ type: "Feature", id: "R.1", geometry: null, properties: { RPE_OBCINE_NAZIV: "Loška dolina" } }] };

/** Lažni fetch: WFS vrne parcelo, slikovni URL-ji vrnejo PNG iz handlerja. */
function fakeFetch(image: (url: URL, w: number, h: number) => { body: Buffer | string; type?: string; status?: number }) {
  const urls: URL[] = [];
  const fn = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    urls.push(url);
    const t = url.searchParams.get("typeName") ?? "";
    if (t.endsWith(":PARCELE")) return new Response(JSON.stringify(PARCEL_FC), { headers: { "content-type": "application/json" } });
    if (t.endsWith("RPE_OBCINE")) return new Response(JSON.stringify(RPE_FC), { headers: { "content-type": "application/json" } });
    const w = Number(url.searchParams.get("WIDTH") ?? url.searchParams.get("size")?.split(",")[0]);
    const h = Number(url.searchParams.get("HEIGHT") ?? url.searchParams.get("size")?.split(",")[1]);
    const r = image(url, w, h);
    const body = typeof r.body === "string" ? r.body : new Uint8Array(r.body);
    return new Response(body, { status: r.status ?? 200, headers: { "content-type": r.type ?? "image/png" } });
  };
  return { fetch: fn as unknown as typeof fetch, urls };
}

const B: Bbox = [100, 200, 400, 400]; // 300 × 200 m

// ------------------------------------------------------------------ obseg

describe("map: obseg", () => {
  test("expandBbox: rob in najmanjša širina/višina", () => {
    expect(expandBbox([10, 10, 20, 20], 5, 0)).toEqual([5, 5, 25, 25]);
    // 10 m parcela + 2×5 m roba = 20 m < 120 m → sredinsko razširi na 120 m
    expect(expandBbox([10, 10, 20, 20], 5)).toEqual([-45, -45, 75, 75]);
    // široka a nizka: le višina se razširi
    expect(expandBbox([0, 0, 500, 10], 0)).toEqual([0, -55, 500, 65]);
  });

  test("imageSize: višina sledi razmerju, omejitev 2000", () => {
    expect(imageSize(B, 1200)).toEqual({ width: 1200, height: 800 });
    expect(imageSize(B)).toEqual({ width: 1200, height: 800 });
    expect(imageSize(B, 5000)).toEqual({ width: 2000, height: 1333 });
    // visok bbox: višina bi presegla 2000 → zmanjšamo širino
    expect(imageSize([0, 0, 100, 400], 2000)).toEqual({ width: 500, height: 2000 });
    expect(imageSize(B, 10).width).toBe(100);
  });

  test("resolveExtent: parcela (geometrija + rob), točka (WGS84 samodejno), bbox", async () => {
    const { fetch } = fakeFetch(() => ({ body: "" }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const p = await resolveExtent(c, { parcel: { ko: 1651, stParcele: "610/9" } });
    expect(p.parcelEid).toBe("100100000273784428");
    // geometrija: E 465036.38–465069.24 (32.86 m), N 56584.28–56621.2 (36.92 m); +60 m roba → 152.86 × 156.92 m
    expect(p.bbox).toEqual([464976.38, 56524.28, 465129.24, 56681.2]);
    const p2 = await resolveExtent(c, { parcel: { eid: "100100000273784428" }, paddingM: 10 });
    // 52.86 × 56.92 m < 120 m → sredinsko 120 m
    expect(p2.bbox[2] - p2.bbox[0]).toBeCloseTo(120, 5);
    expect(p2.bbox[3] - p2.bbox[1]).toBeCloseTo(120, 5);
    expect((p2.bbox[0] + p2.bbox[2]) / 2).toBeCloseTo(465052.81, 1);

    const d96 = await resolveExtent(c, { point: { x: 465052, y: 56600 } });
    expect(d96.bbox).toEqual([464902, 56450, 465202, 56750]);
    expect(d96.parcelEid).toBeUndefined();
    const wgs = await resolveExtent(c, { point: { x: 45.64827294, y: 14.5516427 }, radiusM: 50 });
    expect(wgs.bbox[0]).toBeCloseTo(465052.86 - 50, 0);
    expect(wgs.bbox[1]).toBeCloseTo(56584.28 - 50, 0);

    expect(await resolveExtent(c, { bbox: B })).toEqual({ bbox: B });
    await expect(resolveExtent(c, { bbox: [45.6, 14.5, 45.7, 14.6] })).rejects.toBeInstanceOf(EprostorError);
    await expect(resolveExtent(c, { bbox: [400, 200, 100, 400] })).rejects.toBeInstanceOf(EprostorError);
  });
});

// ------------------------------------------------------------------ URL-ji

describe("map: URL-ji slojev", () => {
  const q = (u: string) => new URL(u).searchParams;

  test("privzeto: DOF podlaga + kataster (parcele dvakrat, stavbe)", () => {
    const r = buildLayerRequests({ extent: { bbox: B } }, B, 1200, 800, []);
    expect(r.map((x) => x.name)).toEqual(["DOF5 (ortofoto, GURS)", "kataster: parcele, številke parcel, stavbe (GURS)"]);
    const dof = q(r[0]!.url);
    expect(r[0]!.url.startsWith(WMS_PUBLIC)).toBe(true);
    expect(dof.get("LAYERS")).toBe("SI.GURS.ZPDZ:DOF5");
    expect(dof.get("SRS")).toBe("EPSG:3794");
    expect(dof.get("BBOX")).toBe("100,200,400,400");
    expect(dof.get("WIDTH")).toBe("1200");
    expect(dof.get("HEIGHT")).toBe("800");
    expect(dof.get("FORMAT")).toBe("image/png");
    expect(dof.get("VERSION")).toBe("1.1.1");
    expect(dof.get("TRANSPARENT")).toBe("false");
    const kn = q(r[1]!.url);
    expect(r[1]!.url.startsWith(WMS_CADASTRE)).toBe(true);
    expect(kn.get("LAYERS")).toBe("SI.GURS.KN:OSNOVNI_PARCELE,SI.GURS.KN:OSNOVNI_PARCELE,SI.GURS.KN:STAVBE_OBRIS");
    expect(kn.get("STYLES")).toBe("nep_kn_parcele,nep_kn_parcele_lbl,nep_kn_stavbe");
    expect(kn.get("TRANSPARENT")).toBe("true");
  });

  test("brez številk/stavb, dtk50, none", () => {
    const r = buildLayerRequests({ extent: { bbox: B }, basemap: "dtk50", labels: false, buildings: false }, B, 600, 400, []);
    expect(q(r[0]!.url).get("LAYERS")).toBe("SI.GURS.DK:DTK50");
    expect(q(r[1]!.url).get("LAYERS")).toBe("SI.GURS.KN:OSNOVNI_PARCELE");
    expect(q(r[1]!.url).get("STYLES")).toBe("nep_kn_parcele");
    const n = buildLayerRequests({ extent: { bbox: B }, basemap: "none", cadastre: false }, B, 600, 400, []);
    expect(n).toEqual([]);
  });

  test("raba, ARSO, dodatni WMS, poudarek – vrstni red in parametri", () => {
    const r = buildLayerRequests(
      {
        extent: { bbox: B },
        overlays: ["dejanska_raba", "namenska_raba"],
        arsoLayers: [165, 171],
        extraWms: [{ url: "https://example.org/wms?foo=1", layers: "L1,L2", styles: "s1,s2" }],
      },
      B, 600, 400, ["100100000273784428", "100100000273804200"],
    );
    expect(r.map((x) => x.name)).toEqual([
      "DOF5 (ortofoto, GURS)",
      "dejanska raba (GURS)",
      "namenska raba (GURS)",
      "ARSO Atlas okolja: Natura 2000, območne enote ZRSVN (ne zavarovano območje)",
      "WMS L1,L2 (example.org)",
      "poudarek parcel (100100000273784428, 100100000273804200)",
      "kataster: parcele, številke parcel, stavbe (GURS)",
    ]);
    expect(r[1]!.url.startsWith(WMS_LAND_USE)).toBe(true);
    expect(q(r[1]!.url).get("LAYERS")).toBe("SI.GURS.KN:DEJANSKE_RABE");
    expect(q(r[1]!.url).get("STYLES")).toBe("nep_skup_draba");
    expect(r[1]!.opacity).toBe(LAND_USE_OPACITY);
    expect(q(r[2]!.url).get("LAYERS")).toBe("SI.GURS.KN:NAMENSKE_RABE");
    expect(q(r[2]!.url).get("STYLES")).toBe("nep_ost_namenska_raba");
    const a = q(r[3]!.url);
    expect(r[3]!.url.startsWith(ARSO_EXPORT)).toBe(true);
    expect(a.get("bbox")).toBe("100,200,400,400");
    expect(a.get("bboxSR")).toBe("3794");
    expect(a.get("imageSR")).toBe("3794");
    expect(a.get("size")).toBe("600,400");
    expect(a.get("layers")).toBe("show:165,171");
    expect(a.get("format")).toBe("png32");
    expect(a.get("transparent")).toBe("true");
    expect(a.get("f")).toBe("image");
    const x = q(r[4]!.url);
    expect(x.get("foo")).toBe("1");
    expect(x.get("LAYERS")).toBe("L1,L2");
    expect(x.get("STYLES")).toBe("s1,s2");
    const hl = q(r[5]!.url);
    expect(hl.get("LAYERS")).toBe("SI.GURS.KN:OSNOVNI_PARCELE");
    const sld = hl.get("SLD_BODY")!;
    expect(sld).toContain("<ogc:Or>");
    expect(sld).toContain("<ogc:Literal>100100000273784428</ogc:Literal>");
    expect(sld).toContain("<ogc:Literal>100100000273804200</ogc:Literal>");
    expect(sld).toContain('<CssParameter name="fill">#ff0000</CssParameter>');
    expect(highlightSld(["1"])).not.toContain("<ogc:Or>");
  });

  test("neveljavni vhodi", () => {
    expect(() => buildLayerRequests({ extent: { bbox: B } }, B, 10, 10, ["abc"])).toThrow(EprostorError);
    expect(() => buildLayerRequests({ extent: { bbox: B } }, B, 10, 10, Array(7).fill("1001000002737844"))).toThrow(/največ 6/);
    expect(() => buildLayerRequests({ extent: { bbox: B }, extraWms: [{ url: "ftp://x", layers: "a" }] }, B, 10, 10, [])).toThrow(EprostorError);
  });
});

// ------------------------------------------------------------------ zlaganje

describe("map: zlaganje", () => {
  test("composite: vrstni red, alfa 'over' in opacity", () => {
    const red = PNG.sync.read(solid(4, 4, [255, 0, 0, 255]));
    const blueHalf = PNG.sync.read(solid(4, 4, [0, 0, 255, 128]));
    const clear = PNG.sync.read(solid(4, 4, [0, 255, 0, 0]));
    const out = composite([{ png: red }, { png: blueHalf }, { png: clear }], 4, 4);
    expect(out.width).toBe(4);
    // 128/255 modre čez rdečo: r ≈ 127, b ≈ 128, alfa 255
    const [r, g, b, a] = px(out, 1, 1);
    expect(a).toBe(255);
    expect(g).toBe(0);
    expect(Math.abs(r - 127)).toBeLessThanOrEqual(1);
    expect(Math.abs(b - 128)).toBeLessThanOrEqual(1);
    // obratni vrstni red: rdeča neprosojna na vrhu prekrije vse
    expect(px(composite([{ png: blueHalf }, { png: red }], 4, 4), 0, 0)).toEqual([255, 0, 0, 255]);
    // opacity 0.5 na neprosojni modri čez rdečo
    const [r2, , b2, a2] = px(composite([{ png: red }, { png: PNG.sync.read(solid(4, 4, [0, 0, 255, 255])), opacity: 0.5 }], 4, 4), 2, 2);
    expect(a2).toBe(255);
    expect(Math.abs(r2 - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(b2 - 128)).toBeLessThanOrEqual(1);
    // prosojen sloj na prazno platno ostane prosojen
    const [, , , a3] = px(composite([{ png: blueHalf }], 4, 4), 0, 0);
    expect(a3).toBe(128);
    expect(px(composite([{ png: clear }], 4, 4), 0, 0)).toEqual([0, 0, 0, 0]);
  });

  test("decodeLayer: ne-PNG odgovor in napačna velikost", () => {
    const xml = new TextEncoder().encode('<?xml version="1.0"?><ServiceExceptionReport><ServiceException>Layer not defined</ServiceException></ServiceExceptionReport>');
    expect(() => decodeLayer("DOF5", xml, 4, 4, 200)).toThrow(/Sloj »DOF5« ni vrnil PNG \(HTTP 200\): <\?xml.*Layer not defined/);
    expect(() => decodeLayer("x", new Uint8Array(solid(2, 2, [0, 0, 0, 255])), 4, 4)).toThrow(/2×2 px, pričakovano 4×4/);
    expect(decodeLayer("x", new Uint8Array(solid(4, 4, [0, 0, 0, 255])), 4, 4).width).toBe(4);
  });

  test("renderMap: lažni sloji → PNG prave velikosti, samodejni poudarek parcele", async () => {
    const { fetch, urls } = fakeFetch((u, w, h) => {
      if (u.searchParams.get("LAYERS") === "SI.GURS.ZPDZ:DOF5") return { body: solid(w, h, [100, 100, 100, 255]) };
      if (u.searchParams.has("SLD_BODY")) return { body: solid(w, h, [255, 0, 0, 90]) };
      return { body: solid(w, h, [0, 0, 0, 0]) };
    });
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const m = await renderMap(c, { extent: { parcel: { ko: 1651, stParcele: "610/9" } }, width: 200 });
    expect(m.width).toBe(200);
    expect(m.height).toBe(Math.round(200 * ((m.bbox[3] - m.bbox[1]) / (m.bbox[2] - m.bbox[0]))));
    expect(m.scaleMPerPx).toBeCloseTo((m.bbox[2] - m.bbox[0]) / 200, 2);
    expect(m.layers).toEqual(["DOF5 (ortofoto, GURS)", "poudarek parcel (100100000273784428)", "kataster: parcele, številke parcel, stavbe (GURS)"]);
    const out = PNG.sync.read(m.png);
    expect([out.width, out.height]).toEqual([m.width, m.height]);
    const [r, , , a] = px(out, 0, 0);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(100); // rdeč poudarek čez sivo podlago
    const img = urls.filter((u) => u.searchParams.has("REQUEST"));
    expect(img.length).toBe(3);
    expect(img.every((u) => u.searchParams.get("WIDTH") === "200")).toBe(true);
  });

  test("renderMap: napaka sloja nosi ime sloja", async () => {
    const { fetch } = fakeFetch((u, w, h) =>
      u.searchParams.get("LAYERS") === "SI.GURS.ZPDZ:DOF5"
        ? { body: "<html><body>Service Unavailable</body></html>", type: "text/html", status: 503 }
        : { body: solid(w, h, [0, 0, 0, 0]) },
    );
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const err = await renderMap(c, { extent: { bbox: B }, width: 300 }).catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toContain("DOF5");
    expect(err.message).toContain("HTTP 503");
    expect(err.message).toContain("Service Unavailable");
  });

  test("renderMap: omrežna napaka nosi ime sloja", async () => {
    const fetchFn = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (url.searchParams.get("LAYERS") === "SI.GURS.ZPDZ:DOF5") throw new Error("socket hang up");
      const w = Number(url.searchParams.get("WIDTH")), h = Number(url.searchParams.get("HEIGHT"));
      return new Response(new Uint8Array(solid(w, h, [0, 0, 0, 0])), { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const c = new EprostorClient({ fetch: fetchFn, minIntervalMs: 0 });
    const err = await renderMap(c, { extent: { bbox: B }, width: 300 }).catch((e) => e);
    expect(err).toBeInstanceOf(EprostorError);
    expect(err.message).toMatch(/Sloj »DOF5 \(ortofoto, GURS\)«: .*socket hang up/);
  });
});

// ------------------------------------------------------------------ živo (EPROSTOR_LIVE=1)

const OUT_DIR =
  process.env.EPROSTOR_OUT_DIR ?? tmpdir();

describe("map: metapodatki PNG (iTXt)", () => {
  test("crc32 in iTXt kosec", () => {
    expect(crc32(Buffer.from("IEND", "latin1"))).toBe(0xae426082);
    const c = itxtChunk("Title", "Čšž");
    expect(c.toString("latin1", 4, 8)).toBe("iTXt");
    expect(c.readUInt32BE(0)).toBe(c.length - 12);
  });

  test("writePngText / readPngText: krožni prenos s č/š/ž", () => {
    const png = writePngText(solid(2, 2, [0, 0, 0, 255]), { Title: "Kataster k. o. 1651, parcela 1322", Comment: "čšž ČŠŽ\ndruga vrstica" });
    expect(PNG.sync.read(png).width).toBe(2);
    const t = readPngText(png);
    expect(t.Title).toBe("Kataster k. o. 1651, parcela 1322");
    expect(t.Comment).toBe("čšž ČŠŽ\ndruga vrstica");
    expect(readPngText(solid(1, 1, [0, 0, 0, 0]))).toEqual({});
  });

  test("renderMap: slika nosi metapodatke z izvorom in klicem", async () => {
    const { fetch } = fakeFetch((_u, w, h) => ({ body: solid(w, h, [10, 20, 30, 255]) }));
    const c = new EprostorClient({ fetch, minIntervalMs: 0 });
    const m = await renderMap(c, { extent: { parcel: { ko: 1651, stParcele: "610/9" } }, width: 200, overlays: ["namenska_raba"], provenance: { invocation: "eprostor slika 'babno polje' 610/9" } });
    const t = readPngText(m.png);
    expect(t.Title).toBe("Kataster k. o. 1651, parcela 610/9");
    expect(t.Description).toMatch(/^Informativna slika karte za parcela 610\/9 v k\. o\. 1651/);
    expect(t.Software).toBe("eprostor-mcp 0.1.0 (tools/eprostor-mcp)");
    expect(t.Copyright).toContain("GURS (CC BY 4.0)");
    expect(t["Creation Time"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    expect(t.Comment).toContain("klic: eprostor slika 'babno polje' 610/9");
    expect(t.Comment).toContain("poudarjene parcele (EID): 100100000273784428");
    expect(t.Comment).toContain("sloji rabe: namenska_raba");
    const src = t.Source!.split("\n");
    expect(src.length).toBe(m.requests.length);
    expect(src[0]).toContain("GURS (Geodetska uprava RS)");
    expect(src[0]).toContain("sloj: SI.GURS.ZPDZ:DOF5");
    expect(src[0]).toContain(m.requests[0]!.url);
    expect(src.some((l) => l.includes("slog: nep_ost_namenska_raba"))).toBe(true);
    expect(src.some((l) => l.includes("SLD_BODY (poudarek)"))).toBe(true);
    expect(m.metadata).toEqual(t);
  });
});

describe.skipIf(!process.env.EPROSTOR_LIVE)("map (živo, GURS + ARSO)", () => {
  const c = new EprostorClient();

  test("parcela 610/9, DOF, širina 600", async () => {
    const m = await renderMap(c, { extent: { parcel: { ko: "babno polje", stParcele: "610/9" } }, width: 600 });
    const p = PNG.sync.read(m.png);
    expect(p.width).toBe(600);
    expect(p.height).toBe(m.height);
    expect(m.height).toBeGreaterThan(500);
    expect(m.png.length).toBeGreaterThan(20_000);
    expect(m.layers.length).toBe(3);
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(`${OUT_DIR}/karta_610_9.png`, m.png);
  }, 120_000);

  test("parcela 610/9 z namensko rabo in ARSO 165,171", async () => {
    const m = await renderMap(c, {
      extent: { parcel: { eid: "100100000273784428" } },
      width: 600,
      overlays: ["namenska_raba"],
      arsoLayers: [165, 171],
    });
    expect(PNG.sync.read(m.png).width).toBe(600);
    expect(m.png.length).toBeGreaterThan(20_000);
    expect(m.layers.length).toBe(5);
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(`${OUT_DIR}/karta_610_9_overlays.png`, m.png);
  }, 120_000);
});

describe("extraWms za tiskane liste (SAR)", () => {
  test("extraWms: dpi, opacity in ime", () => {
    const r = buildLayerRequests(
      { extent: { bbox: B }, basemap: "none", cadastre: false,
        extraWms: [{ url: WMS_PUBLIC, layers: "SI.GURS.RPE:HS", styles: "rpe_hs_lbl", dpi: 200, opacity: 0.8, name: "hišne številke" }] },
      B, 100, 50, [],
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.name).toBe("hišne številke");
    expect(r[0]!.opacity).toBe(0.8);
    expect(new URL(r[0]!.url).searchParams.get("FORMAT_OPTIONS")).toBe("dpi:200");
  });
  test("extraWms brez dpi nima FORMAT_OPTIONS", () => {
    const r = buildLayerRequests({ extent: { bbox: B }, basemap: "none", cadastre: false, extraWms: [{ url: WMS_PUBLIC, layers: "x" }] }, B, 100, 50, []);
    expect(new URL(r[0]!.url).searchParams.has("FORMAT_OPTIONS")).toBe(false);
    expect(r[0]!.opacity).toBe(1);
  });
  test("wmsUrl je izvožen in sprejme FORMAT_OPTIONS", () => {
    expect(new URL(wmsUrl(WMS_PUBLIC, B, 10, 10, { LAYERS: "x", FORMAT_OPTIONS: "dpi:300" })).searchParams.get("FORMAT_OPTIONS")).toBe("dpi:300");
  });
});

describe("anotacije: oblika točke", () => {
  test("shape triangle in privzeti krog", () => {
    const sld = annotationSld([
      { type: "point", coords: [[458000, 63000]], shape: "triangle", fill: "#1b5e20" },
      { type: "point", coords: [[458100, 63000]] },
    ]);
    expect(sld).toContain("<WellKnownName>triangle</WellKnownName>");
    expect(sld).toContain("<WellKnownName>circle</WellKnownName>");
  });
  test("neznana oblika je napaka", () => {
    expect(() => annotationSld([{ type: "point", coords: [[458000, 63000]], shape: "hexagon" as never }])).toThrow(/shape/);
  });
});

describe("anotacije: prelom in obroba napisa", () => {
  test("wrap → autoWrap, haloColor in haloRadius", () => {
    const sld = annotationSld([{ type: "point", coords: [[458000, 63000]], label: "Dolgo ime objekta", wrap: 120, haloColor: "#1f5fbf", haloRadius: 1, labelColor: "#ffffff" }]);
    expect(sld).toContain('<VendorOption name="autoWrap">120</VendorOption>');
    expect(sld).toContain("<Radius>1</Radius>");
    expect(sld).toContain('<CssParameter name="fill">#1f5fbf</CssParameter></Fill></Halo>');
  });
  test("privzeto brez autoWrap, obroba 3", () => {
    const sld = annotationSld([{ type: "point", coords: [[458000, 63000]], label: "X" }]);
    expect(sld).not.toContain("autoWrap");
    expect(sld).toContain("<Radius>3</Radius>");
  });
});
