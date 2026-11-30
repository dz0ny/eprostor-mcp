// Katalog vseh servisov ARSO (gis.arso.gov.si/arcgis/rest/services).
// Seznam, opis, legenda, identify, query in export za poljuben servis.
// Koordinate so vedno v EPSG:3794. ArcGIS sam preračuna tudi servise v 3912.
// Napake ArcGIS (error, 500 »json«, 504) dajo EprostorError. Ob 5xx sledi en ponovni poskus.
import { bboxOfGeometryInput, cleanAttributes, extentFor, type ArsoGeometry, type Bbox4 } from "./arso";
import type { EprostorClient } from "./client";
import { ARSO_HEAVY_TIMEOUT_MS, ARSO_REST, arsoServiceExportRequest, arsoServiceUrl, type Bbox, type LayerRequest } from "./map";
import { EprostorError } from "./types";

export const CATALOG_SR = 3794;
export const D48_SR = 3912;
/** Najdaljši GET URL. Daljše zahteve gredo prek POST. */
export const CATALOG_MAX_GET_URL = 1800;
export const CATALOG_DEFAULT_LIMIT = 50;
export const CATALOG_MAX_LIMIT = 1000;

export interface ArsoService {
  name: string;
  folder: string | null;
  type: string;
  url: string;
}

export interface ArsoServiceLayerInfo {
  id: number;
  name: string;
  type: string | null;
  parentLayerId: number | null;
  subLayerIds: number[];
  geometryType: string | null;
  minScale: number | null;
  maxScale: number | null;
}

export interface ArsoServiceInfo {
  path: string;
  type: string;
  url: string;
  title: string | null;
  description: string | null;
  wkid: number | null;
  extent: number[] | null;
  capabilities: string | null;
  maxRecordCount: number | null;
  layers: ArsoServiceLayerInfo[];
  tables: { id: number; name: string }[];
  /** Opozorila, npr. testni dokument, prazen obseg ali podsloji brez opisa. */
  warnings: string[];
}

export interface ArsoLayerDetails {
  path: string;
  id: number;
  name: string;
  type: string | null;
  geometryType: string | null;
  fields: { name: string; type: string; alias: string }[];
  minScale: number | null;
  maxScale: number | null;
  wkid: number | null;
}

export interface ArsoLegendEntry {
  layerId: number;
  layerName: string;
  labels: string[];
}

export interface AnyIdentifyHit {
  layerId: number;
  layerName: string;
  attributes: Record<string, string>;
}

export interface AnyQueryOptions {
  where?: string;
  point?: { e: number; n: number };
  envelope?: Bbox4;
  /** Poligon: obroči v EPSG:3794. */
  polygon?: number[][][];
  distanceM?: number;
  outFields?: string[];
  limit?: number;
  returnGeometry?: boolean;
  returnCountOnly?: boolean;
  /** Generalizacija geometrije v metrih (maxAllowableOffset). */
  maxOffsetM?: number;
}

export interface AnyQueryResult {
  path: string;
  layerId: number;
  fields: { name: string; type: string; alias: string }[];
  count: number;
  exceededLimit: boolean;
  features: Record<string, unknown>[];
  geometries?: (Record<string, unknown> | null)[];
}

export interface CatalogOptions {
  /** Časovna omejitev ene zahteve. Privzeto 60 s, ker prehod ARSO vrne 504 po približno 50 s. */
  timeoutMs?: number;
  /** Število ponovnih poskusov pri 5xx ali časovni omejitvi. Privzeto 1. */
  retries?: number;
  /** Premor pred ponovnim poskusom v ms. Privzeto 2000. Vsak naslednji je dvakrat daljši. */
  retryDelayMs?: number;
}

type Json = Record<string, unknown>;

// ------------------------------------------------------------------ napake

/** Ali je napaka prehodna (5xx, časovna omejitev). Take napake ponovimo. */
export function isTransient(e: unknown): boolean {
  return e instanceof EprostorError && (e as EprostorError & { transient?: boolean }).transient === true;
}

function err(msg: string, url: string, transient = false, hint?: string): EprostorError {
  const e = new EprostorError(msg, hint ?? url.slice(0, 500)) as EprostorError & { transient?: boolean; url?: string };
  e.transient = transient;
  e.url = url;
  return e;
}

// Preslika odgovor ArcGIS v napako. Vrne null, ko je odgovor v redu.
// HTTP 502, 503, 504 ali HTML »Gateway Time-out« pomeni, da servis ne odgovarja.
// Napaka 500 »json« pomeni nedostopen podsloj ali pokvarjen vir podatkov.
// Druge napake z HTTP 200 vrnejo sporočilo ArcGIS.
export function arcgisFailure(status: number, text: string, body: unknown, what: string, url: string): EprostorError | null {
  const b = body as Json | null;
  if (b && typeof b === "object" && b.error && typeof b.error === "object") {
    const e = b.error as { code?: number; message?: string; details?: unknown };
    const det = Array.isArray(e.details) && e.details.length ? ` (${e.details.join("; ")})` : "";
    const code = e.code ?? status;
    if (code === 500 && /^json$/i.test(String(e.message ?? "").trim())) {
      return err(`ARSO ${what}: strežnik vrne napako 500 »json« – podsloj ni javno dostopen ali ima pokvarjen vir podatkov.`, url, false, `Preveri opis servisa (eprostor_arso_describe). ${url.slice(0, 400)}`);
    }
    const transient = code === 502 || code === 503 || code === 504;
    return err(`ARSO ${what}: ${e.message ?? "napaka"}${det} [koda ${code}]`, url, transient);
  }
  if (status >= 500 || /gateway time-?out|didn't respond in time/i.test(text.slice(0, 300))) {
    const t = status === 504 || /time-?out|in time/i.test(text) ? "prehod je potekel (504, ~50 s)" : `HTTP ${status}`;
    return err(`ARSO ${what}: servis ARSO trenutno ne odgovarja – ${t}.`, url, true, `Vir podatkov servisa je verjetno nedosegljiv; poskusi kasneje. ${url.slice(0, 400)}`);
  }
  if (status >= 400) return err(`ARSO ${what}: HTTP ${status}`, url);
  if (!b || typeof b !== "object") return err(`ARSO ${what}: nepričakovan odgovor (HTTP ${status}): ${text.slice(0, 160).replace(/\s+/g, " ")}`, url);
  return null;
}

// ------------------------------------------------------------------ čiste funkcije

/** Seznam servisov iz korena in map (odgovori ?f=json). */
export function parseServiceList(root: Json, folders: Record<string, Json>): ArsoService[] {
  const out: ArsoService[] = [];
  const add = (s: Json) => {
    const full = String(s.name ?? "");
    const type = String(s.type ?? "");
    if (!full || !type) return;
    const i = full.indexOf("/");
    out.push({ name: full, folder: i >= 0 ? full.slice(0, i) : null, type, url: arsoServiceUrl(`${full}/${type}`).url });
  };
  for (const s of (root.services as Json[] | undefined) ?? []) add(s);
  for (const f of Object.keys(folders).sort()) for (const s of (folders[f]!.services as Json[] | undefined) ?? []) add(s);
  return out;
}

/** Filter po mapi, tipu in delu imena. Strešice in velikost črk ne štejejo. */
export function filterServices(list: ArsoService[], o: { folder?: string; query?: string; type?: string } = {}): ArsoService[] {
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return list.filter((s) => {
    if (o.folder !== undefined) {
      const f = o.folder.trim();
      if (f === "" || f === "/" ? s.folder !== null : fold(s.folder ?? "") !== fold(f)) return false;
    }
    if (o.type && s.type.toLowerCase() !== o.type.toLowerCase()) return false;
    if (o.query && !fold(s.name).includes(fold(o.query))) return false;
    return true;
  });
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Opis servisa iz odgovora ?f=json. */
export function parseServiceInfo(path: string, type: string, url: string, j: Json): ArsoServiceInfo {
  const ext = (j.fullExtent ?? j.extent ?? j.initialExtent) as Json | undefined;
  const sr = (j.spatialReference as Json | undefined) ?? (ext?.spatialReference as Json | undefined);
  const wkid = num(sr?.latestWkid) ?? num(sr?.wkid);
  const e = ext ? [num(ext.xmin), num(ext.ymin), num(ext.xmax), num(ext.ymax)] : null;
  const extent = e && e.every((x) => x !== null) ? (e as number[]) : null;
  const layers = ((j.layers as Json[] | undefined) ?? []).map((l) => ({
    id: Number(l.id),
    name: String(l.name ?? ""),
    type: typeof l.type === "string" ? l.type : null,
    parentLayerId: typeof l.parentLayerId === "number" && l.parentLayerId >= 0 ? l.parentLayerId : null,
    subLayerIds: Array.isArray(l.subLayerIds) ? (l.subLayerIds as number[]) : [],
    geometryType: typeof l.geometryType === "string" ? l.geometryType : null,
    minScale: num(l.minScale),
    maxScale: num(l.maxScale),
  }));
  const warnings: string[] = [];
  const doc = (j.documentInfo as Json | undefined)?.Title;
  if (typeof doc === "string" && /test/i.test(doc)) warnings.push(`kartni dokument »${doc}« (testni)`);
  if (ext && !extent) warnings.push("obseg servisa je NaN (vir podatkov verjetno manjka)");
  const known = new Set(layers.map((l) => l.id));
  const missing = layers.flatMap((l) => l.subLayerIds.filter((s) => !known.has(s)));
  if (missing.length) warnings.push(`podsloji ${missing.join(", ")} niso opisani v servisu – podatki verjetno niso dosegljivi`);
  if (wkid === D48_SR) warnings.push("servis je v D48/GK (EPSG:3912); orodje pošlje koordinate v EPSG:3794 (sr/inSR/outSR), ArcGIS preračuna");
  return {
    path,
    type,
    url,
    title: typeof j.mapName === "string" ? j.mapName : typeof j.name === "string" ? j.name : null,
    description: typeof j.serviceDescription === "string" && j.serviceDescription ? j.serviceDescription : typeof j.description === "string" && j.description ? j.description : null,
    wkid,
    extent,
    capabilities: typeof j.capabilities === "string" ? j.capabilities : null,
    maxRecordCount: num(j.maxRecordCount),
    layers,
    tables: ((j.tables as Json[] | undefined) ?? []).map((t) => ({ id: Number(t.id), name: String(t.name ?? "") })),
    warnings,
  };
}

/** Parametri identify za poljuben servis. Vedno sr=3794. */
export function anyIdentifyParams(geometry: ArsoGeometry, o: { layers?: number[]; toleranceM?: number } = {}): URLSearchParams {
  const p = new URLSearchParams();
  const tol = o.toleranceM ?? 5;
  if (!(tol >= 0)) throw new EprostorError("tolerance_m mora biti ≥ 0.");
  if ("point" in geometry) {
    p.set("geometry", `${fmt(geometry.point.e)},${fmt(geometry.point.n)}`);
    p.set("geometryType", "esriGeometryPoint");
  } else {
    if (!geometry.polygon.length) throw new EprostorError("Poligon brez obročev.");
    p.set("geometry", JSON.stringify({ rings: geometry.polygon, spatialReference: { wkid: CATALOG_SR } }));
    p.set("geometryType", "esriGeometryPolygon");
  }
  p.set("sr", String(CATALOG_SR));
  const ids = [...new Set((o.layers ?? []).filter((n) => Number.isInteger(n) && n >= 0))];
  p.set("layers", ids.length ? `all:${ids.join(",")}` : "all");
  p.set("tolerance", String(Math.round(tol)));
  // Majhen mapExtent (±200 m, 1 px = 1 m). Toleranca v px je tako enaka metrom.
  const { mapExtent, imageDisplay } = extentFor(bboxOfGeometryInput(geometry), 200);
  p.set("mapExtent", mapExtent);
  p.set("imageDisplay", imageDisplay);
  p.set("returnGeometry", "false");
  p.set("f", "json");
  return p;
}

/** Parametri query za poljuben sloj. inSR in outSR sta 3794. */
export function anyQueryParams(o: AnyQueryOptions): URLSearchParams {
  const p = new URLSearchParams();
  p.set("where", o.where?.trim() || "1=1");
  const geoms = [o.point, o.envelope, o.polygon].filter((x) => x !== undefined).length;
  if (geoms > 1) throw new EprostorError("Podaj le eno geometrijo: točko, obseg ali poligon.");
  if (o.point) {
    p.set("geometry", `${fmt(o.point.e)},${fmt(o.point.n)}`);
    p.set("geometryType", "esriGeometryPoint");
  } else if (o.envelope) {
    const [a, b, c, d] = o.envelope;
    if (!(c > a && d > b)) throw new EprostorError("Obseg: maxE > minE in maxN > minN.");
    p.set("geometry", JSON.stringify({ xmin: a, ymin: b, xmax: c, ymax: d, spatialReference: { wkid: CATALOG_SR } }));
    p.set("geometryType", "esriGeometryEnvelope");
  } else if (o.polygon) {
    p.set("geometry", JSON.stringify({ rings: o.polygon, spatialReference: { wkid: CATALOG_SR } }));
    p.set("geometryType", "esriGeometryPolygon");
  }
  if (geoms) {
    p.set("inSR", String(CATALOG_SR));
    p.set("spatialRel", "esriSpatialRelIntersects");
    if (o.distanceM !== undefined) {
      if (!(o.distanceM > 0)) throw new EprostorError("distance_m mora biti > 0.");
      p.set("distance", String(o.distanceM));
      p.set("units", "esriSRUnit_Meter");
    }
  }
  if (o.returnCountOnly) {
    p.set("returnCountOnly", "true");
  } else {
    p.set("outFields", o.outFields?.length ? o.outFields.join(",") : "*");
    p.set("returnGeometry", o.returnGeometry ? "true" : "false");
    if (o.returnGeometry) {
      p.set("outSR", String(CATALOG_SR));
      if (o.maxOffsetM && o.maxOffsetM > 0) p.set("maxAllowableOffset", String(o.maxOffsetM));
    }
    const limit = Math.max(1, Math.min(o.limit ?? CATALOG_DEFAULT_LIMIT, CATALOG_MAX_LIMIT));
    p.set("resultRecordCount", String(limit));
  }
  p.set("f", "json");
  return p;
}

// ------------------------------------------------------------------ D96 ⇄ D48 (približno)

// Približna pretvorba D96/TM (3794) v D48/GK (3912): E +372 m, N −486 m.
// Premik je preverjen na Babnem Polju. Atlas okolja izpiše GKY/GKX ob E/N.
// Pet točk se ujema na 1 m. Drugod po Sloveniji je razlika do približno 10 m.
// Za natančno delo uporabi trikotniško transformacijo GURS ali Helmertovo s PROJ.
export const D48_SHIFT = { e: 372, n: -486 } as const;

export function d96ToD48Approx(e: number, n: number): { e: number; n: number } {
  return { e: e + D48_SHIFT.e, n: n + D48_SHIFT.n };
}

export function d48ToD96Approx(e: number, n: number): { e: number; n: number } {
  return { e: e - D48_SHIFT.e, n: n - D48_SHIFT.n };
}

function fmt(x: number): string {
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}

// ------------------------------------------------------------------ odjemalec

export class ArsoCatalog {
  private servicesCache: Promise<ArsoService[]> | null = null;
  private infoCache = new Map<string, Promise<ArsoServiceInfo>>();
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;

  constructor(private readonly client: EprostorClient, opts: CatalogOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? ARSO_HEAVY_TIMEOUT_MS;
    this.retries = opts.retries ?? 1;
    this.retryDelayMs = opts.retryDelayMs ?? 2000;
  }

  /** GET ali POST (dolg URL). Ob prehodni napaki en ponovni poskus. */
  async call(url: string, params: URLSearchParams, what: string, o: { retries?: number; timeoutMs?: number } = {}): Promise<Json> {
    const getUrl = `${url}?${params.toString()}`;
    const retries = o.retries ?? this.retries;
    const timeoutMs = o.timeoutMs ?? this.timeoutMs;
    let delay = this.retryDelayMs;
    for (let attempt = 0; ; attempt++) {
      try {
        const r =
          getUrl.length <= CATALOG_MAX_GET_URL
            ? await this.client.fetchJson(getUrl, { timeoutMs })
            : await this.client.fetchJson(url, { method: "POST", body: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeoutMs });
        const f = arcgisFailure(r.status, r.text, r.body, what, getUrl);
        if (f) throw f;
        return r.body as Json;
      } catch (e) {
        let ex = e;
        if (e instanceof EprostorError && !(e as { url?: string }).url && /zahteva ni uspela/i.test(e.message)) {
          const to = /time|abort/i.test(e.message);
          ex = err(`ARSO ${what}: servis ARSO trenutno ne odgovarja – ${to ? `ni odgovora v ${Math.round(timeoutMs / 1000)} s` : e.message}.`, getUrl, true, `Poskusi kasneje. ${getUrl.slice(0, 400)}`);
        }
        if (attempt < retries && isTransient(ex)) {
          if (delay > 0) await new Promise((res) => setTimeout(res, delay));
          delay *= 2;
          continue;
        }
        throw ex;
      }
    }
  }

  /** Vsi servisi: koren in vse mape. Rezultat ostane v pomnilniku. */
  async listServices(o: { folder?: string; query?: string; type?: string } = {}): Promise<ArsoService[]> {
    if (!this.servicesCache) {
      this.servicesCache = this.fetchServices().catch((e) => {
        this.servicesCache = null;
        throw e;
      });
    }
    return filterServices(await this.servicesCache, o);
  }

  private async fetchServices(): Promise<ArsoService[]> {
    const f = new URLSearchParams({ f: "json" });
    const root = await this.call(ARSO_REST, f, "seznam servisov", { timeoutMs: 30_000 });
    const folders: Record<string, Json> = {};
    for (const name of ((root.folders as string[] | undefined) ?? []).map(String)) {
      try {
        folders[name] = await this.call(`${ARSO_REST}/${encodeURIComponent(name)}`, f, `mapa ${name}`, { timeoutMs: 30_000, retries: 0 });
      } catch {
        folders[name] = { services: [] };
      }
    }
    return parseServiceList(root, folders);
  }

  /** Pot servisa s tipom iz kataloga, npr. Slovenija_DMR_D96TM je ImageServer. */
  async resolveService(service: string): Promise<{ path: string; type: string; url: string }> {
    const s = arsoServiceUrl(service);
    if (s.path.startsWith("geohub:") || /(MapServer|FeatureServer|ImageServer|GPServer|GeocodeServer|GeometryServer)\/?$/.test(service.replace(/\?.*$/, ""))) return s;
    try {
      const hit = (await this.listServices()).filter((x) => x.name.toLowerCase() === s.path.toLowerCase());
      if (hit.length) return arsoServiceUrl(`${hit[0]!.name}/${hit.find((h) => h.type === "MapServer")?.type ?? hit[0]!.type}`);
    } catch {
      // Katalog ni dosegljiv. Ostane MapServer.
    }
    return s;
  }

  async describeService(service: string): Promise<ArsoServiceInfo> {
    const s = await this.resolveService(service);
    const key = s.url;
    let p = this.infoCache.get(key);
    if (!p) {
      p = this.call(s.url, new URLSearchParams({ f: "json" }), `opis servisa ${s.path}`, { timeoutMs: 30_000 }).then((j) => parseServiceInfo(s.path, s.type, s.url, j));
      p.catch(() => this.infoCache.delete(key));
      this.infoCache.set(key, p);
    }
    return p;
  }

  async describeLayer(service: string, id: number): Promise<ArsoLayerDetails> {
    if (!Number.isInteger(id) || id < 0) throw new EprostorError(`Neveljaven ID sloja: ${id}.`);
    const s = await this.resolveService(service);
    const j = await this.call(`${s.url}/${id}`, new URLSearchParams({ f: "json" }), `opis sloja ${s.path}/${id}`, { timeoutMs: 30_000 });
    const sr = (j.extent as Json | undefined)?.spatialReference as Json | undefined;
    return {
      path: s.path,
      id,
      name: String(j.name ?? ""),
      type: typeof j.type === "string" ? j.type : null,
      geometryType: typeof j.geometryType === "string" ? j.geometryType : null,
      fields: ((j.fields as Json[] | undefined) ?? []).map((f) => ({ name: String(f.name ?? ""), type: String(f.type ?? "").replace(/^esriFieldType/, ""), alias: String(f.alias ?? f.name ?? "") })),
      minScale: num(j.minScale),
      maxScale: num(j.maxScale),
      wkid: num(sr?.latestWkid) ?? num(sr?.wkid),
    };
  }

  /** Legenda. Deluje tudi, ko opis podslojev vrne napako. */
  async legend(service: string): Promise<ArsoLegendEntry[]> {
    const s = await this.resolveService(service);
    const j = await this.call(`${s.url}/legend`, new URLSearchParams({ f: "json" }), `legenda ${s.path}`, { timeoutMs: 30_000 });
    return ((j.layers as Json[] | undefined) ?? []).map((l) => ({
      layerId: Number(l.layerId),
      layerName: String(l.layerName ?? ""),
      labels: ((l.legend as Json[] | undefined) ?? []).map((x) => String(x.label ?? "")).filter(Boolean),
    }));
  }

  async identify(service: string, geometry: ArsoGeometry, o: { layers?: number[]; toleranceM?: number; retries?: number } = {}): Promise<AnyIdentifyHit[]> {
    const s = await this.resolveService(service);
    const body = await this.call(`${s.url}/identify`, anyIdentifyParams(geometry, o), `identify ${s.path}`, { retries: o.retries });
    return ((body.results as Json[] | undefined) ?? []).map((r) => ({
      layerId: Number(r.layerId),
      layerName: String(r.layerName ?? ""),
      attributes: cleanAttributes(r.attributes as Json | undefined),
    }));
  }

  async query(service: string, layerId: number, o: AnyQueryOptions & { retries?: number; timeoutMs?: number } = {}): Promise<AnyQueryResult> {
    if (!Number.isInteger(layerId) || layerId < 0) throw new EprostorError(`Neveljaven ID sloja: ${layerId}.`);
    const s = await this.resolveService(service);
    const body = await this.call(`${s.url}/${layerId}/query`, anyQueryParams(o), `query ${s.path}/${layerId}`, { retries: o.retries, timeoutMs: o.timeoutMs });
    if (o.returnCountOnly) {
      return { path: s.path, layerId, fields: [], count: num(body.count) ?? 0, exceededLimit: false, features: [] };
    }
    const raw = (body.features as Json[] | undefined) ?? [];
    const features = raw.map((f) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries((f.attributes as Json | undefined) ?? {})) {
        if (/^(objectid|shape|fid)/i.test(k) || v === null || v === undefined) continue;
        if (typeof v === "string" && ["", "null", "-999", "<null>"].includes(v.trim().toLowerCase())) continue;
        out[k] = v;
      }
      return out;
    });
    const res: AnyQueryResult = {
      path: s.path,
      layerId,
      fields: ((body.fields as Json[] | undefined) ?? []).map((f) => ({ name: String(f.name ?? ""), type: String(f.type ?? "").replace(/^esriFieldType/, ""), alias: String(f.alias ?? f.name ?? "") })),
      count: features.length,
      exceededLimit: body.exceededTransferLimit === true,
      features,
    };
    if (o.returnGeometry) res.geometries = raw.map((f) => (f.geometry && typeof f.geometry === "object" ? (f.geometry as Json) : null));
    return res;
  }

  /** Sloj za renderMap (export v EPSG:3794). Tip servisa dopolni iz kataloga. */
  async exportLayer(service: string, b: Bbox, w: number, h: number, layers?: number[], label?: string): Promise<LayerRequest> {
    const s = await this.resolveService(service);
    return arsoServiceExportRequest({ service: `${s.path}/${s.type}`, layers, label }, b, w, h);
  }
}
