/**
 * ARSO Atlas okolja (ArcGIS REST MapServer, EPSG:3794): seznam slojev, identify, query
 * in delovni postopek »preverjanje vode« za parcelo. Brez avtentikacije.
 */
import type { EprostorClient } from "./client";
import { looksLikeWgs84, wgs84ToD96 } from "./crs";
import { ARSO_MAPSERVER } from "./map";
import { EprostorError, type GeoJsonGeometry, type Manager, type Parcel, type ParcelLandUse, type ParcelOwners, type ParcelRef } from "./types";

export const ARSO_SR = 3794;
/** Rob okoli geometrije za mapExtent (m); 1 px = 1 m, zato je tolerance v px enaka metrom. */
export const EXTENT_PAD_M = 1000;
export const DEFAULT_TOLERANCE_M = 5;
export const DEFAULT_QUERY_LIMIT = 50;
export const MAX_QUERY_LIMIT = 500;
export const DEFAULT_WATER_RADIUS_M = 300;
/** Nad to dolžino URL-ja gre identify prek POST (dolgi poligoni parcel). */
export const MAX_GET_URL = 1800;

export type ArsoGroup = "vode" | "narava" | "tla" | "okolje" | "nevarnosti" | "infrastruktura" | "rpe" | "podnebje" | "hrup" | "drugo";

export interface ArsoLayer {
  id: number;
  name: string;
  group: ArsoGroup;
  description: string | null;
  parentLayerId: number | null;
  geometryType: string | null;
}

export type ArsoGeometry = { point: { e: number; n: number } } | { polygon: number[][][] };

export interface IdentifyOptions {
  geometry: ArsoGeometry;
  layerIds?: number[] | "all";
  toleranceM?: number;
}

export interface IdentifyHit {
  layerId: number;
  layerName: string;
  group: ArsoGroup;
  attributes: Record<string, string>;
}

export interface QueryOptions {
  where?: string;
  point?: { e: number; n: number };
  distanceM?: number;
  outFields?: string[];
  limit?: number;
  /** Vrni geometrijo (ArcGIS JSON: paths/rings/x,y) v QueryResult.geometries. */
  returnGeometry?: boolean;
  outSR?: number;
  orderByFields?: string;
}

export interface QueryResult {
  layerId: number;
  layerName: string;
  fields: { name: string; type: string; alias: string }[];
  count: number;
  exceededLimit: boolean;
  features: Record<string, unknown>[];
  /** Vzporedno s features; le pri returnGeometry: true. */
  geometries?: (Record<string, unknown> | null)[];
}

/** Kurirani sloji: opis v slovenščini in ključna polja za kratek izpis. */
export const ARSO_LAYER_INFO: Record<number, { opis: string; polja?: string[] }> = {
  23: { opis: "merilna mesta podzemne vode" },
  29: { opis: "kopalne vode (merilna mesta)" },
  36: { opis: "območja kopalnih voda (linije)" },
  37: { opis: "evtrofična občutljiva območja" },
  38: { opis: "prispevna območja občutljivih območij (evtrofikacija) – vodno telo površinske vode", polja: ["VODA", "TELESA", "SIFRA_VT"] },
  39: { opis: "prispevna območja kopalnih voda" },
  43: { opis: "območja kopalnih voda" },
  68: { opis: "AJDA – meje odsekov vodotokov" },
  90: { opis: "ribiški odseki" },
  114: { opis: "vodna telesa podzemne vode", polja: ["IME_VOD_TE", "VTPODV_ID", "VOD_OBMOCJ", "VOD_SKUP1", "VODON_2"] },
  115: { opis: "hidrogeološka karta (vodonosniki)", polja: ["IAH", "IAH_T", "TIP VODONOSNIKA"] },
  155: { opis: "specifični odtok" },
  286: { opis: "vodna telesa podzemne vode (VT)", polja: ["IME_VOD_TE", "VTPODV_ID"] },
  288: { opis: "kategorizacija vodotokov (razred, ime)", polja: ["RAZRED", "IME_VODOTO"] },
  317: { opis: "kategorije hidrogeografskih tablic" },
  329: { opis: "ribji tipi vodotokov" },
  381: { opis: "ponikanje vode (vodna območja)" },
  307: { opis: "sledenje voda ZRC SAZU – mesta injiciranja", polja: ["MESTO_I", "TIP"] },
  308: { opis: "sledenje voda ZRC SAZU – mesta vzorčenja (izviri, zajetja); YV/XV niso D96/TM, uporabi geometrijo", polja: ["MESTO_V", "TIP", "MESTO_I"] },
  309: { opis: "sledenje voda ZRC SAZU – dokazane podzemne povezave", polja: ["MESTO_I", "MESTO_V", "POV_TIP"] },
  310: { opis: "sledenje voda ZRC SAZU – zaledja izvirov", polja: ["IME", "IZVIR", "NAZIV"] },
  156: { opis: "naravne vrednote – točke", polja: ["IME", "NAZIV", "ZVRST", "POMEN"] },
  157: { opis: "naravne vrednote – jame", polja: ["IME", "IME_JAME", "NAZIV"] },
  158: { opis: "ekološko pomembna območja – jame" },
  165: { opis: "Natura 2000", polja: ["IME_OBM", "IME", "NAZIV", "SDF", "SPA", "SCI"] },
  167: { opis: "Natura 2000 – SPA dodatki" },
  168: { opis: "naravne vrednote", polja: ["IME", "NAZIV", "ZVRST", "POMEN"] },
  169: { opis: "ekološko pomembna območja (EPO)", polja: ["IME", "NAZIV"] },
  171: { opis: "območne enote ZRSVN (pristojna OE, ne zavarovano območje)", polja: ["REG_ZAVOD", "POVR_HA"] },
  172: { opis: "življenjski prostor medveda", polja: ["IME", "OBMOCJE", "OPIS"] },
  173: { opis: "gozdni rezervati (ZGS)" },
  174: { opis: "varovalni gozdovi (ZGS)" },
  456: { opis: "zavarovana območja – točke (ZOS)" },
  457: { opis: "zavarovana območja – poligoni (ZOS)", polja: ["IME", "NAZIV", "KATEGORIJA"] },
  458: { opis: "zavarovana območja – cone (ZOS)" },
  236: { opis: "erozijska območja", polja: ["RAZRED", "OPIS", "TIP"] },
  237: { opis: "plazljiva območja", polja: ["RAZRED", "OPIS", "VERJETNOST"] },
  238: { opis: "plazovita območja", polja: ["RAZRED", "OPIS"] },
  388: { opis: "potresna nevarnost (nova karta)", polja: ["PGA", "POSPESEK", "OPIS"] },
  390: { opis: "potresna nevarnost", polja: ["PGA", "POSPESEK", "OPIS"] },
  40: { opis: "aglomeracije (komunalna odpadna voda) – z oznako VVO", polja: ["AGLO_IME", "AGLO_ID", "OB_IME", "VVO", "POVODJE"] },
  323: { opis: "aglomeracije 2019" },
  34: { opis: "komunalne čistilne naprave" },
  31: { opis: "IPPC naprave" },
  63: { opis: "državne ceste", polja: ["ODSEK", "CESTA", "OPIS", "KATEGORIJA"] },
  447: { opis: "državne ceste – PLDP 2023", polja: ["ODSEK", "PLDP", "CESTA", "OPIS"] },
  184: { opis: "pedološka karta 1:250 000" },
  185: { opis: "pedološka karta 1:25 000" },
  428: { opis: "boniteta (BEST25)" },
  296: { opis: "CORINE Land Cover 2018" },
  335: { opis: "občine (RPE)", polja: ["OB_IME", "OB_UIME", "OB_ID"] },
  337: { opis: "naselja (RPE)", polja: ["NA_IME", "NA_UIME"] },
  1111: { opis: "hišne številke (RPE)" },
  0: { opis: "katastrske občine (RPE)" },
  5: { opis: "zemljiški kataster (RPE)" },
};

/** Prednastavljeni nabori slojev za identify. */
export const ARSO_SETS: Record<string, number[]> = {
  vode: [38, 37, 39, 43, 114, 286, 115, 288, 68, 90, 329, 155, 317, 381, 307, 308, 309, 310, 23, 29],
  narava: [165, 167, 168, 156, 157, 158, 169, 172, 456, 457, 458, 173, 174, 171],
  nevarnosti: [236, 237, 238, 388, 390],
  okolje: [40, 323, 34, 31],
  tla: [184, 185, 428, 296],
  infrastruktura: [63, 447],
};

export const WATER_CHECK_NATURE_IDS = [165, 168, 156, 157, 169, 172, 456, 457, 458, 171];
/** Zavarovana območja (ZOS): točke, poligoni, cone. Sloj 171 so le območne enote ZRSVN. */
export const PROTECTED_AREA_IDS = [456, 457, 458];
/** Informativni sloj: pristojna območna enota ZRSVN (REG_ZAVOD). */
export const ZRSVN_OE_ID = 171;
/** Sloj 40 (aglomeracije) nosi oznako VVO – posreden pokazatelj vodovarstvenega območja. */
export const WATER_CHECK_EXTRA_IDS = [40];

/** Skupina po predponi imena sloja (brez lay_). */
export function groupOf(name: string): ArsoGroup {
  const n = name.toUpperCase();
  if (/^(VODE_|VT_PODZEMNE|OBC_OBM_|ZRC_SAZU_|MM_POD_VODE|MM_KOPALNE|MM_PRETOKI|MM_POVR_KAKOV|MM_PODZ_KAKOV|MM_KAK_JEZERA|OKOLJ_VO_PONIKANJE|REFERENCNA_MM_HIDRO)/.test(n)) return "vode";
  if (/^(NRAV_PEDO|NRAV_BEST25|NRAV_CLC|NRAV_SPR_CLC|NRAV_TLA_)/.test(n)) return "tla";
  if (/^(NRAV_|ZIV_PROST)/.test(n)) return "narava";
  if (/^(EROZIJSKA|PLAZLJIVA|PLAZOVITA|POTRS_|SEVESO|MM_POTRESI)/.test(n)) return "nevarnosti";
  if (/^KRT_HRUP/.test(n)) return "hrup";
  if (/^INFR_/.test(n)) return "infrastruktura";
  if (/^PODN_/.test(n)) return "podnebje";
  if (/^RPE_/.test(n)) return "rpe";
  if (/^(OKOLJ|IED_|MM_ZRAK|MM_KAK_MORJE|MM_PVOPV)/.test(n)) return "okolje";
  return "drugo";
}

export function stripLay(name: string): string {
  return name.replace(/^lay_/, "");
}

const DROP_KEY = /^(objectid|shape|fid)/i;
const DROP_VAL = new Set(["", "null", "-999", "<null>"]);

/** Odstrani sistemske atribute (OBJECTID*, SHAPE*, FID*) in prazne/Null/-999 vrednosti. */
export function cleanAttributes(a: Record<string, unknown> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!a) return out;
  for (const [k, v] of Object.entries(a)) {
    if (DROP_KEY.test(k)) continue;
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (DROP_VAL.has(s.toLowerCase())) continue;
    out[k] = s;
  }
  return out;
}

export type Bbox4 = [number, number, number, number];

export function bboxOfGeometryInput(g: ArsoGeometry): Bbox4 {
  if ("point" in g) return [g.point.e, g.point.n, g.point.e, g.point.n];
  let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
  for (const ring of g.polygon) for (const [e, n] of ring) {
    if (typeof e !== "number" || typeof n !== "number") continue;
    minE = Math.min(minE, e); maxE = Math.max(maxE, e); minN = Math.min(minN, n); maxN = Math.max(maxN, n);
  }
  if (!Number.isFinite(minE)) throw new EprostorError("Poligon brez koordinat.");
  return [minE, minN, maxE, maxN];
}

/** mapExtent = bbox ± pad; imageDisplay = širina × višina v px = metri, tako da je 1 px = 1 m. */
export function extentFor(b: Bbox4, padM = EXTENT_PAD_M): { mapExtent: string; imageDisplay: string } {
  const minE = Math.floor(b[0] - padM), minN = Math.floor(b[1] - padM);
  const maxE = Math.ceil(b[2] + padM), maxN = Math.ceil(b[3] + padM);
  const w = maxE - minE, h = maxN - minN;
  return { mapExtent: `${minE},${minN},${maxE},${maxN}`, imageDisplay: `${w},${h},96` };
}

/** GeoJSON geometrija parcele (Polygon/MultiPolygon) → obroči za ArcGIS. */
export function ringsOfGeoJson(g: GeoJsonGeometry): number[][][] {
  if (!g) throw new EprostorError("Parcela nima geometrije.");
  const c = g.coordinates as unknown;
  const toRing = (r: unknown): number[][] => (r as number[][]).map(([e, n]) => [round2(e!), round2(n!)]);
  if (g.type === "Polygon") return (c as number[][][]).map(toRing);
  if (g.type === "MultiPolygon") return (c as number[][][][]).flatMap((poly) => poly.map(toRing));
  throw new EprostorError(`Nepodprt tip geometrije: ${g.type}.`);
}

/** Parametri za identify (brez URL-ja). Izvoženo za teste. */
export function identifyParams(o: IdentifyOptions): URLSearchParams {
  const p = new URLSearchParams();
  const tol = o.toleranceM ?? DEFAULT_TOLERANCE_M;
  if (!(tol >= 0)) throw new EprostorError("tolerance_m mora biti ≥ 0.");
  if ("point" in o.geometry) {
    p.set("geometry", `${fmt(o.geometry.point.e)},${fmt(o.geometry.point.n)}`);
    p.set("geometryType", "esriGeometryPoint");
  } else {
    if (!o.geometry.polygon.length) throw new EprostorError("Poligon brez obročev.");
    p.set("geometry", JSON.stringify({ rings: o.geometry.polygon, spatialReference: { wkid: ARSO_SR } }));
    p.set("geometryType", "esriGeometryPolygon");
  }
  p.set("sr", String(ARSO_SR));
  const ids = o.layerIds;
  if (ids === undefined || ids === "all") p.set("layers", "all");
  else {
    const list = [...new Set(ids.filter((n) => Number.isInteger(n) && n >= 0))];
    if (!list.length) throw new EprostorError("Seznam slojev je prazen.");
    p.set("layers", `all:${list.join(",")}`);
  }
  p.set("tolerance", String(Math.round(tol)));
  const { mapExtent, imageDisplay } = extentFor(bboxOfGeometryInput(o.geometry));
  p.set("mapExtent", mapExtent);
  p.set("imageDisplay", imageDisplay);
  p.set("returnGeometry", "false");
  p.set("f", "json");
  return p;
}

/** Parametri za query sloja. Izvoženo za teste. */
export function queryParams(o: QueryOptions): URLSearchParams {
  const p = new URLSearchParams();
  p.set("where", o.where?.trim() || "1=1");
  if (o.point) {
    p.set("geometry", `${fmt(o.point.e)},${fmt(o.point.n)}`);
    p.set("geometryType", "esriGeometryPoint");
    p.set("inSR", String(ARSO_SR));
    p.set("spatialRel", "esriSpatialRelIntersects");
    if (o.distanceM !== undefined) {
      if (!(o.distanceM > 0)) throw new EprostorError("distance_m mora biti > 0.");
      p.set("distance", String(o.distanceM));
      p.set("units", "esriSRUnit_Meter");
    }
  }
  p.set("outFields", o.outFields?.length ? o.outFields.join(",") : "*");
  p.set("returnGeometry", o.returnGeometry ? "true" : "false");
  if (o.returnGeometry && o.outSR) p.set("outSR", String(o.outSR));
  if (o.orderByFields) p.set("orderByFields", o.orderByFields);
  const limit = Math.max(1, Math.min(o.limit ?? DEFAULT_QUERY_LIMIT, MAX_QUERY_LIMIT));
  p.set("resultRecordCount", String(limit));
  p.set("f", "json");
  return p;
}

/** Vrne točko v D96/TM; WGS84 (lat, lon) zazna samodejno. */
export function toD96(x: number, y: number): { e: number; n: number } {
  if (looksLikeWgs84(x, y)) return wgs84ToD96(x, y);
  return { e: x, n: y };
}

function fmt(x: number): string {
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

type Json = Record<string, unknown>;

export class ArsoClient {
  private layersCache: Promise<ArsoLayer[]> | null = null;
  private layersResolved: ArsoLayer[] | null = null;

  constructor(private readonly client: EprostorClient, private readonly baseUrl: string = ARSO_MAPSERVER) {}

  /** GET ali POST (pri dolgem URL-ju); ArcGIS vrača napake kot {error} s HTTP 200. */
  private async call(path: string, params: URLSearchParams, what: string): Promise<Json> {
    const base = `${this.baseUrl}${path}`;
    const getUrl = `${base}?${params.toString()}`;
    const r =
      getUrl.length <= MAX_GET_URL
        ? await this.client.fetchJson(getUrl)
        : await this.client.fetchJson(base, { method: "POST", body: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    const body = r.body as Json | null;
    if (!body || typeof body !== "object") {
      throw new EprostorError(`ARSO ${what}: nepričakovan odgovor (HTTP ${r.status}): ${r.text.slice(0, 200)}`, getUrl.slice(0, 500));
    }
    const err = body.error as { code?: number; message?: string; details?: string[] } | undefined;
    if (err) {
      const det = Array.isArray(err.details) && err.details.length ? ` (${err.details.join("; ")})` : "";
      throw new EprostorError(`ARSO ${what}: ${err.message ?? "napaka"}${det} [koda ${err.code ?? r.status}]`, getUrl.slice(0, 500));
    }
    if (r.status >= 400) throw new EprostorError(`ARSO ${what}: HTTP ${r.status}`, getUrl.slice(0, 500));
    return body;
  }

  /** Seznam slojev (živo, predpomnjeno v pomnilniku). */
  async listLayers(): Promise<ArsoLayer[]> {
    if (!this.layersCache) {
      this.layersCache = this.fetchLayers().catch((e) => {
        this.layersCache = null;
        throw e;
      });
    }
    return this.layersCache;
  }

  private async fetchLayers(): Promise<ArsoLayer[]> {
    const body = await this.call("", new URLSearchParams({ f: "json" }), "seznam slojev");
    const raw = (body.layers as Json[] | undefined) ?? [];
    const list = raw.map((l) => {
      const name = stripLay(String(l.name ?? ""));
      const id = Number(l.id);
      return {
        id,
        name,
        group: groupOf(name),
        description: ARSO_LAYER_INFO[id]?.opis ?? null,
        parentLayerId: typeof l.parentLayerId === "number" && l.parentLayerId >= 0 ? l.parentLayerId : null,
        geometryType: typeof l.geometryType === "string" ? l.geometryType : null,
      };
    });
    this.layersResolved = list;
    return list;
  }

  /** Ime sloja iz predpomnilnika (brez omrežja); sicer »sloj N«. */
  layerName(id: number): string {
    return this.layersResolved?.find((l) => l.id === id)?.name ?? `sloj ${id}`;
  }

  async identify(o: IdentifyOptions): Promise<IdentifyHit[]> {
    const params = identifyParams(o);
    const body = await this.call("/identify", params, "identify");
    const results = (body.results as Json[] | undefined) ?? [];
    return results.map((r) => {
      const name = stripLay(String(r.layerName ?? ""));
      return {
        layerId: Number(r.layerId),
        layerName: name,
        group: groupOf(name),
        attributes: cleanAttributes(r.attributes as Json | undefined),
      };
    });
  }

  async query(layerId: number, o: QueryOptions = {}): Promise<QueryResult> {
    if (!Number.isInteger(layerId) || layerId < 0) throw new EprostorError(`Neveljaven ID sloja: ${layerId}.`);
    const params = queryParams(o);
    const body = await this.call(`/${layerId}/query`, params, `query sloja ${layerId}`);
    const fields = ((body.fields as Json[] | undefined) ?? []).map((f) => ({
      name: String(f.name ?? ""),
      type: String(f.type ?? "").replace(/^esriFieldType/, ""),
      alias: String(f.alias ?? f.name ?? ""),
    }));
    const features = ((body.features as Json[] | undefined) ?? []).map((f) => {
      const a = (f.attributes as Json | undefined) ?? {};
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(a)) {
        if (DROP_KEY.test(k)) continue;
        if (v === null || v === undefined) continue;
        if (typeof v === "string" && DROP_VAL.has(v.trim().toLowerCase())) continue;
        out[k] = v;
      }
      return out;
    });
    const out: QueryResult = {
      layerId,
      layerName: this.layerName(layerId),
      fields,
      count: features.length,
      exceededLimit: body.exceededTransferLimit === true,
      features,
    };
    if (o.returnGeometry) {
      out.geometries = ((body.features as Json[] | undefined) ?? []).map((f) => (f.geometry && typeof f.geometry === "object" ? (f.geometry as Json) : null));
    }
    return out;
  }
}

// ------------------------------------------------------------------ preverjanje vode

export interface WaterCheck {
  parcel: Omit<Parcel, "geometry">;
  owners: ParcelOwners | null;
  ownersError: string | null;
  managers: Manager[];
  landUse: ParcelLandUse | null;
  radiusM: number;
  water: IdentifyHit[];
  nature: IdentifyHit[];
  other: IdentifyHit[];
  watercourses: { razred: string | null; ime: string | null }[];
  /** Izviri ZRC SAZU (308): atributi + E, N iz geometrije (EPSG:3794) in razdalja od parcele v m. */
  springs: Record<string, unknown>[];
  /** Pristojna območna enota ZRSVN (sloj 171, REG_ZAVOD). */
  zrsvnOe: string | null;
  flags: {
    vtPodzemne: string | null;
    vtPovrsinske: string | null;
    vodotokVPolmeru: boolean;
    upravljavecDrsv: boolean;
    vvoIndikator: boolean;
    natura: boolean;
    zavarovano: boolean;
    epo: boolean;
  };
}

/** Delovni postopek: kataster + ARSO vode/narava + vodotoki in izviri v polmeru. */
export async function waterCheck(client: EprostorClient, arso: ArsoClient, ref: ParcelRef, radiusM = DEFAULT_WATER_RADIUS_M): Promise<WaterCheck> {
  if (!(radiusM > 0)) throw new EprostorError("radius_m mora biti > 0.");
  const parcel = await client.getParcel(ref);
  const eid = parcel.eid;
  const [managers, landUse, ownersRes] = await Promise.all([
    client.getParcelManagers({ eid }),
    client.getParcelLandUse({ eid }).catch(() => null),
    client.getParcelOwners({ eid }).then((o) => ({ o, err: null as string | null }), (e: unknown) => ({ o: null, err: (e as Error).message })),
  ]);
  const rings = ringsOfGeoJson(parcel.geometry);
  const ids = [...new Set([...ARSO_SETS.vode!, ...WATER_CHECK_NATURE_IDS, ...WATER_CHECK_EXTRA_IDS])];
  const hits = await arso.identify({ geometry: { polygon: rings }, layerIds: ids, toleranceM: DEFAULT_TOLERANCE_M });
  const centroid = parcel.centroid ?? centroidOfRings(rings);
  const [wc, sp] = await Promise.all([
    arso.query(288, { point: centroid, distanceM: radiusM, outFields: ["RAZRED", "IME_VODOTO"], limit: 100 }),
    arso.query(308, { point: centroid, distanceM: radiusM, outFields: ["MESTO_V", "TIP", "MESTO_I", "NAMEN"], limit: 100, returnGeometry: true, outSR: ARSO_SR }),
  ]);
  const water = hits.filter((h) => h.group === "vode");
  const nature = hits.filter((h) => h.group === "narava" && h.layerId !== ZRSVN_OE_ID);
  const other = hits.filter((h) => h.group !== "vode" && h.group !== "narava");
  const oe = hits.find((h) => h.layerId === ZRSVN_OE_ID)?.attributes.REG_ZAVOD ?? null;
  const springs = sp.features.map((f, i) => {
    const g = sp.geometries?.[i] as { x?: number; y?: number } | null | undefined;
    const out: Record<string, unknown> = { ...f };
    if (g && typeof g.x === "number" && typeof g.y === "number") {
      out.E = round2(g.x);
      out.N = round2(g.y);
      out.razdaljaM = Math.round(distanceToRings(g.x, g.y, rings) * 10) / 10;
    }
    return out;
  });
  const vt = hits.find((h) => h.layerId === 114 || h.layerId === 286);
  const vtp = hits.find((h) => h.layerId === 38 || h.layerId === 37);
  const { geometry: _g, ...parcelNoGeom } = parcel;
  return {
    parcel: parcelNoGeom,
    owners: ownersRes.o,
    ownersError: ownersRes.err,
    managers,
    landUse,
    radiusM,
    water,
    nature,
    other,
    watercourses: wc.features.map((f) => ({ razred: strOrNull(f.RAZRED), ime: strOrNull(f.IME_VODOTO) })),
    springs,
    zrsvnOe: oe,
    flags: {
      vtPodzemne: vt?.attributes.IME_VOD_TE ?? null,
      vtPovrsinske: vtp?.attributes.TELESA ?? vtp?.attributes.VODA ?? null,
      vodotokVPolmeru: wc.features.length > 0,
      upravljavecDrsv: managers.some((m) => /direkcija.*za vode|DRSV/i.test(m.naziv)),
      vvoIndikator: hits.some((h) => h.layerId === 40 && h.attributes.VVO === "1"),
      natura: hits.some((h) => h.layerId === 165),
      zavarovano: hits.some((h) => PROTECTED_AREA_IDS.includes(h.layerId)),
      epo: hits.some((h) => h.layerId === 169),
    },
  };
}

/** Razdalja točke do poligona v m (0, če je točka znotraj). */
export function distanceToRings(e: number, n: number, rings: number[][][]): number {
  let inside = false;
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i]!, [xj, yj] = r[j]!;
      if (yi! > n !== yj! > n && e < ((xj! - xi!) * (n - yi!)) / (yj! - yi!) + xi!) inside = !inside;
      const dx = xj! - xi!, dy = yj! - yi!;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((e - xi!) * dx + (n - yi!) * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(e - (xi! + t * dx), n - (yi! + t * dy)));
    }
  }
  return inside ? 0 : best;
}

function centroidOfRings(rings: number[][][]): { e: number; n: number } {
  const b = bboxOfGeometryInput({ polygon: rings });
  return { e: round2((b[0] + b[2]) / 2), n: round2((b[1] + b[3]) / 2) };
}

function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}
