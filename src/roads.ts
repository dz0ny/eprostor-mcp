/**
 * Ceste in stacionaža: državne ceste DRSI (ARSO sloj 63, PLDP sloji) in javne ceste GJI (GURS WMS).
 * Projekcija točke na os ceste in obratno (km → točka).
 */
import type { ArsoClient } from "./arso";
import { toD96 } from "./arso";
import type { EprostorClient } from "./client";
import { d96ToWgs84 } from "./crs";
import { DEFAULT_JUNCTION_RADIUS_M, JUNCTION_NOTE, analyzeJunction, gjiLines, sideLabel, type JunctionResult } from "./junction";
import { WMS_PUBLIC } from "./map";
import { EprostorError, type ParcelRef } from "./types";

export const STATE_ROADS_LAYER = 63;
export const GJI_ROADS_LAYER = "SI.GURS.KGI:CESTE_L";
export const DEFAULT_STATION_DISTANCE_M = 500;
export const DEFAULT_ROADS_RADIUS_M = 250;
export const DEFAULT_SECTIONS_DISTANCE_M = 300;
/** Strežnik omeji BUFFER pri GetFeatureInfo na ~25 px. */
export const GJI_BUFFER_PX = 25;
/** Dovoljena špranja med STAC_KON in STAC_ZAC sosednjih pododsekov (m). */
const STAC_TOL_M = 0.05;

/** Sloji PLDP (DRSI) po letih v ARSO Atlasu okolja; 258 je »2013/14«, leta 2017 ni. */
export const TRAFFIC_LAYERS: { year: number; layerId: number; label: string }[] = [
  { year: 2008, layerId: 64, label: "2008" },
  { year: 2009, layerId: 249, label: "2009" },
  { year: 2010, layerId: 250, label: "2010" },
  { year: 2011, layerId: 251, label: "2011" },
  { year: 2012, layerId: 253, label: "2012" },
  { year: 2013, layerId: 258, label: "2013/14" },
  { year: 2014, layerId: 256, label: "2014" },
  { year: 2015, layerId: 257, label: "2015" },
  { year: 2016, layerId: 377, label: "2016" },
  { year: 2018, layerId: 379, label: "2018" },
  { year: 2019, layerId: 378, label: "2019" },
  { year: 2020, layerId: 397, label: "2020" },
  { year: 2021, layerId: 420, label: "2021" },
  { year: 2022, layerId: 446, label: "2022" },
  { year: 2023, layerId: 447, label: "2023" },
];

/**
 * Šifrant kategorij cest v GJI (atribut ATR1). V živo potrjeno: 5 = R1, 10 = JP, 17 = gozdna cesta.
 * Ostale kode sledijo šifrantu GJI in NISO preverjene (gl. VERIFIED_CATEGORY_CODES).
 */
export const CATEGORY_LABELS: Record<number, string> = {
  1: "AC – avtocesta",
  2: "HC – hitra cesta",
  3: "G1 – glavna cesta I.",
  4: "G2 – glavna cesta II.",
  5: "R1 – regionalna cesta I.",
  6: "R2 – regionalna cesta II.",
  7: "R3 – regionalna cesta III.",
  8: "RT – regionalna turistična cesta",
  9: "LC – lokalna cesta",
  10: "JP – javna pot",
  11: "LG – glavna mestna cesta",
  12: "LZ – zbirna mestna cesta",
  13: "LK – mestna/krajevna cesta",
  14: "KJ – javna pot za kolesarje",
  15: "DK – državna kolesarska pot",
  16: "GK – gozdna/kolesarska (nepreverjeno)",
  17: "GC – gozdna cesta",
};
export const VERIFIED_CATEGORY_CODES = new Set([5, 10, 17]);

/** Matične številke znanih upravljavcev cest (MAT_ST v GJI). */
export const MANAGER_LABELS: Record<string, string> = {
  "5854814": "Republika Slovenija (DRSI)",
  "5880165": "Občina Loška dolina",
  "5786380": "Slovenski državni gozdovi",
};

export type Pt = { e: number; n: number };
export type Path = number[][];

export interface SubSegment {
  zapst: number;
  stacZac: number;
  stacKon: number;
  pododsekIme: string | null;
  path: Path;
}

export interface RoadSection {
  kategorija: string;
  cesta: string;
  odsek: string;
  ime: string | null;
  /** Uradna dolžina odseka DOLZ_ODS (m). */
  dolzinaM: number | null;
  /** Grafična dolžina DOLZ_GRF (m) – konec stacionaže v geometriji. */
  dolzinaGrfM: number | null;
  stacMinM: number;
  stacMaxM: number;
  subsegments: SubSegment[];
}

export interface StationResult {
  kategorija: string;
  cesta: string;
  odsek: string;
  ime: string | null;
  zapst: number;
  stacM: number;
  stacKm: number;
  distanceM: number;
  pointOnRoad: Pt;
  pointOnRoadWgs84: { lat: number; lon: number };
  input: Pt;
  inputWgs84: { lat: number; lon: number };
  label: string | null;
}

export interface RoadPoint {
  kategorija: string;
  cesta: string;
  odsek: string;
  ime: string | null;
  stacM: number;
  stacKm: number;
  e: number;
  n: number;
  wgs84: { lat: number; lon: number };
  subsegment: { zapst: number; stacZac: number; stacKon: number; pododsekIme: string | null };
}

export interface TrafficRow {
  year: number;
  label: string;
  layerId: number;
  cesta: string;
  odsek: string;
  odsekIme: string | null;
  stm: number | null;
  imeStm: string | null;
  pldp: number | null;
  mo: number | null;
  oa: number | null;
  bus: number | null;
  lt: number | null;
  st: number | null;
  tt: number | null;
  tp: number | null;
  tpp: number | null;
}

export interface TrafficResult {
  cesta: string;
  odsek: string;
  rows: TrafficRow[];
  trend: string;
}

export interface GjiRoad {
  /** SIF_VRSTE: 1101 = os ceste; 1102 v živo = objekt na cesti (most/prepust, nepreverjeno). */
  sifVrste: number | null;
  kategorijaKoda: number | null;
  kategorija: string;
  stevilka: string | null;
  ime: string | null;
  upravljavecMaticna: string | null;
  upravljavec: string | null;
  stacZacM: number | null;
  ccKlas: number | null;
  idUpr: string | null;
  lengthInWindowM: number;
}

export interface RoadsNearResult {
  center: Pt;
  centerWgs84: { lat: number; lon: number };
  radiusM: number;
  label: string | null;
  items: GjiRoad[];
}

// ------------------------------------------------------------------ čista geometrija

export function pathLength(path: Path): number {
  let L = 0;
  for (let i = 1; i < path.length; i++) L += Math.hypot(path[i]![0]! - path[i - 1]![0]!, path[i]![1]! - path[i - 1]![1]!);
  return L;
}

/** Projekcija točke na lomljenko: najbližja točka, oddaljenost in razdalja vzdolž lomljenke. */
export function projectPointToPath(pt: Pt, path: Path): { distanceM: number; alongM: number; point: Pt; lengthM: number } {
  if (path.length === 0) throw new EprostorError("Prazna lomljenka.");
  let best = { distanceM: Infinity, alongM: 0, point: { e: path[0]![0]!, n: path[0]![1]! } };
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1] as [number, number];
    const [bx, by] = path[i] as [number, number];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((pt.e - ax) * dx + (pt.n - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy;
    const d = Math.hypot(pt.e - px, pt.n - py);
    const segLen = Math.sqrt(len2);
    if (d < best.distanceM) best = { distanceM: d, alongM: acc + t * segLen, point: { e: px, n: py } };
    acc += segLen;
  }
  if (path.length === 1) best.distanceM = Math.hypot(pt.e - path[0]![0]!, pt.n - path[0]![1]!);
  return { ...best, lengthM: acc };
}

/** Stacionaža (m) iz razdalje vzdolž pododseka: STAC_ZAC + (along / dolžina) × (STAC_KON − STAC_ZAC). */
export function stationFromPath(sub: { stacZac: number; stacKon: number; path: Path }, alongM: number): number {
  const L = pathLength(sub.path);
  if (L <= 0) return sub.stacZac;
  const t = Math.max(0, Math.min(1, alongM / L));
  return sub.stacZac + t * (sub.stacKon - sub.stacZac);
}

/** Točka na lomljenki pri razdalji alongM od začetka (omejeno na [0, dolžina]). */
export function pointAlongPath(path: Path, alongM: number): Pt {
  if (path.length === 0) throw new EprostorError("Prazna lomljenka.");
  if (path.length === 1 || alongM <= 0) return { e: path[0]![0]!, n: path[0]![1]! };
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1] as [number, number];
    const [bx, by] = path[i] as [number, number];
    const segLen = Math.hypot(bx - ax, by - ay);
    if (acc + segLen >= alongM && segLen > 0) {
      const t = (alongM - acc) / segLen;
      return { e: ax + t * (bx - ax), n: ay + t * (by - ay) };
    }
    acc += segLen;
  }
  const last = path[path.length - 1] as [number, number];
  return { e: last[0], n: last[1] };
}

/** Parametri GetFeatureInfo za iskanje v polmeru: 1 px = radius/25 m, X=Y=sredina, BUFFER=25. */
export function gjiWindowParams(center: Pt, radiusM: number): { bbox: [number, number, number, number]; width: number; height: number; x: number; y: number; buffer: number; mPerPx: number } {
  if (!(radiusM > 0)) throw new EprostorError("radius_m mora biti > 0.");
  const half = GJI_BUFFER_PX;
  return {
    bbox: [r2(center.e - radiusM), r2(center.n - radiusM), r2(center.e + radiusM), r2(center.n + radiusM)],
    width: 2 * half,
    height: 2 * half,
    x: half,
    y: half,
    buffer: half,
    mPerPx: r2(radiusM / half),
  };
}

export function gjiFeatureInfoUrl(center: Pt, radiusM: number, featureCount = 50): string {
  const w = gjiWindowParams(center, radiusM);
  const u = new URL(WMS_PUBLIC);
  const s = u.searchParams;
  s.set("SERVICE", "WMS");
  s.set("VERSION", "1.1.1");
  s.set("REQUEST", "GetFeatureInfo");
  s.set("LAYERS", GJI_ROADS_LAYER);
  s.set("QUERY_LAYERS", GJI_ROADS_LAYER);
  s.set("STYLES", "");
  s.set("SRS", "EPSG:3794");
  s.set("BBOX", w.bbox.join(","));
  s.set("WIDTH", String(w.width));
  s.set("HEIGHT", String(w.height));
  s.set("X", String(w.x));
  s.set("Y", String(w.y));
  s.set("INFO_FORMAT", "application/json");
  s.set("FEATURE_COUNT", String(featureCount));
  s.set("BUFFER", String(w.buffer));
  return u.toString();
}

export function categoryLabel(code: number | null | undefined): string {
  if (code === null || code === undefined || !Number.isFinite(code)) return "koda –";
  return CATEGORY_LABELS[code] ?? `koda ${code}`;
}

export function managerLabel(matSt: string | number | null | undefined): string | null {
  if (matSt === null || matSt === undefined || matSt === "") return null;
  return MANAGER_LABELS[String(matSt)] ?? null;
}

/** Popravi mojibake (UTF-8, bran kot CP1250) v slovenskih imenih: 'BlaĹľev Ĺľleb' → 'Blažev žleb'. */
export function repairMojibake(s: string): string {
  return s
    .replace(/Ĺľ/g, "ž").replace(/Ĺž/g, "ž").replace(/Ĺ˝/g, "Ž")
    .replace(/Ĺˇ/g, "š").replace(/Ĺš/g, "š").replace(/Ĺ /g, "Š")
    .replace(/ÄŤ/g, "č").replace(/Äč/g, "č").replace(/ÄŚ/g, "Č")
    .replace(/Ä‡/g, "ć").replace(/Ä†/g, "Ć")
    .replace(/Ä‘/g, "đ")
    .normalize("NFC");
}

/** Dolžina dela lomljenke znotraj pravokotnika (Liang–Barsky po segmentih). */
export function lengthInBbox(path: Path, b: [number, number, number, number]): number {
  let L = 0;
  for (let i = 1; i < path.length; i++) {
    const [x0, y0] = path[i - 1] as [number, number];
    const [x1, y1] = path[i] as [number, number];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1, ok = true;
    const clip = (p: number, q: number) => {
      if (p === 0) { if (q < 0) ok = false; return; }
      const r = q / p;
      if (p < 0) { if (r > t1) ok = false; else if (r > t0) t0 = r; }
      else { if (r < t0) ok = false; else if (r < t1) t1 = r; }
    };
    clip(-dx, x0 - b[0]); clip(dx, b[2] - x0); clip(-dy, y0 - b[1]); clip(dy, b[3] - y0);
    if (ok && t1 >= t0) L += (t1 - t0) * Math.hypot(dx, dy);
  }
  return L;
}

/** Združi GJI zapise po (ATR1, ATR4, OPIS po popravku mojibake); dolžine se seštejejo. */
export function dedupeGjiRoads(rows: GjiRoad[]): GjiRoad[] {
  const map = new Map<string, GjiRoad>();
  for (const r of rows) {
    const ime = r.ime ? repairMojibake(r.ime) : null;
    const key = `${r.sifVrste ?? ""}|${r.kategorijaKoda ?? ""}|${r.stevilka ?? ""}|${(ime ?? "").toLowerCase()}`;
    const prev = map.get(key);
    if (prev) {
      prev.lengthInWindowM = r2(prev.lengthInWindowM + r.lengthInWindowM);
      if (prev.stacZacM === null && r.stacZacM !== null) prev.stacZacM = r.stacZacM;
      if (!prev.idUpr && r.idUpr) prev.idUpr = r.idUpr;
    } else map.set(key, { ...r, ime, lengthInWindowM: r2(r.lengthInWindowM) });
  }
  return [...map.values()].sort((a, b) => (a.sifVrste ?? 0) - (b.sifVrste ?? 0) || (a.kategorijaKoda ?? 99) - (b.kategorijaKoda ?? 99) || b.lengthInWindowM - a.lengthInWindowM);
}

/** Enovrstični povzetek trenda PLDP: prvo in zadnje leto s podatkom, sprememba v %. */
export function trafficTrend(rows: TrafficRow[]): string {
  const withData = rows.filter((r) => r.pldp !== null).sort((a, b) => a.year - b.year);
  if (withData.length === 0) return "Ni podatkov o štetju prometa za ta odsek.";
  const first = withData[0]!, last = withData[withData.length - 1]!;
  if (withData.length === 1) return `PLDP ${last.label}: ${fmtInt(last.pldp)} vozil/dan (le eno leto s podatkom).`;
  const pct = first.pldp ? Math.round(((last.pldp! - first.pldp) / first.pldp) * 100) : 0;
  const dir = pct > 0 ? "porast" : pct < 0 ? "upad" : "brez spremembe";
  const peak = withData.reduce((m, r) => (r.pldp! > m.pldp! ? r : m), withData[0]!);
  return `PLDP ${first.label}: ${fmtInt(first.pldp)} → ${last.label}: ${fmtInt(last.pldp)} vozil/dan (${dir} ${pct > 0 ? "+" : ""}${pct} %); najvišji ${peak.label}: ${fmtInt(peak.pldp)}.`;
}

function fmtInt(x: number | null): string {
  return x === null ? "–" : String(Math.round(x));
}

function r2(x: number): number {
  return Math.round(x * 100) / 100;
}

function r3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Vhod: točka (x,y – D96 ali WGS84) ali parcela (centroid). */
export type LocationInput = { x: number; y: number } | ParcelRef;

type SubRow = { attrs: Record<string, unknown>; path: Path };

/** Zapis GeoJSON iz GetFeatureInfo GJI. */
export type GjiFeature = { id?: string; geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> };

// ------------------------------------------------------------------ odjemalec

export class RoadsClient {
  private readonly sectionCache = new Map<string, Promise<RoadSection>>();

  constructor(private readonly client: EprostorClient, private readonly arso: ArsoClient) {}

  /** Točka iz vhoda; pri parceli uporabi centroid. Vrne še oznako za izpis. */
  async resolveLocation(loc: LocationInput): Promise<{ point: Pt; label: string | null }> {
    if ("x" in loc && "y" in loc && typeof loc.x === "number" && typeof loc.y === "number") {
      return { point: toD96(loc.x, loc.y), label: null };
    }
    const p = await this.client.getParcel(loc as ParcelRef);
    if (!p.centroid) throw new EprostorError(`Parcela ${p.stParcele} (k. o. ${p.koId}) nima centroida.`);
    return { point: p.centroid, label: `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}` };
  }

  private async querySubsegments(o: { cesta?: string; odsek?: string; near?: Pt; distanceM?: number }): Promise<SubRow[]> {
    const where: string[] = [];
    if (o.cesta) where.push(`CESTA='${sqlSafe(o.cesta)}'`);
    if (o.odsek) where.push(`ODSEK='${sqlSafe(o.odsek)}'`);
    if (!where.length && !o.near) throw new EprostorError("Podaj cesto (in odsek) ali točko.");
    const r = await this.arso.query(STATE_ROADS_LAYER, {
      where: where.length ? where.join(" AND ") : undefined,
      point: o.near,
      distanceM: o.near ? (o.distanceM ?? DEFAULT_SECTIONS_DISTANCE_M) : undefined,
      returnGeometry: true,
      outSR: 3794,
      orderByFields: "CESTA,ODSEK,ZAPST",
      limit: 500,
    });
    if (r.exceededLimit) throw new EprostorError("Preveč pododsekov (nad 500) – zoži poizvedbo (cesta/odsek ali manjši polmer).");
    const out: SubRow[] = [];
    r.features.forEach((attrs, i) => {
      const g = r.geometries?.[i];
      const paths = (g?.paths as number[][][] | undefined) ?? [];
      for (const path of paths) if (Array.isArray(path) && path.length) out.push({ attrs, path });
    });
    return out;
  }

  /** Odseki državnih cest (ARSO sloj 63), združeni po (KATEGORIJA, CESTA, ODSEK). */
  async stateRoadSections(o: { cesta?: string; odsek?: string; near?: Pt; distanceM?: number } = {}): Promise<RoadSection[]> {
    return groupSections(await this.querySubsegments(o));
  }

  private section(cesta: string, odsek: string): Promise<RoadSection> {
    const key = `${cesta}/${odsek}`;
    let p = this.sectionCache.get(key);
    if (!p) {
      p = this.stateRoadSections({ cesta, odsek }).then((list) => {
        const s = list.find((x) => x.cesta === cesta && x.odsek === odsek) ?? list[0];
        if (!s) throw new EprostorError(`Odsek ${cesta}/${odsek} ni najden v sloju državnih cest (ARSO 63).`, "Preveri številko ceste in odseka, npr. 213 in 1366.");
        return s;
      });
      p.catch(() => this.sectionCache.delete(key));
      this.sectionCache.set(key, p);
    }
    return p;
  }

  /** Najbližja državna cesta in stacionaža točke (ali centroida parcele). */
  async stationAtPoint(loc: LocationInput, maxDistanceM = DEFAULT_STATION_DISTANCE_M): Promise<StationResult> {
    if (!(maxDistanceM > 0)) throw new EprostorError("max_distance_m mora biti > 0.");
    const { point, label } = await this.resolveLocation(loc);
    const rows = await this.querySubsegments({ near: point, distanceM: maxDistanceM });
    if (!rows.length) throw new EprostorError(`V polmeru ${maxDistanceM} m ni državne ceste (sloj ARSO 63).`, "Povečaj max_distance_m ali preveri, ali gre za občinsko cesto (eprostor_roads_near).");
    return stationOnRows(point, rows, label);
  }

  /** Stacionaža več točk z eno poizvedbo ARSO (pododseki v polmeru okoli prve točke). */
  async stationsAtPoints(points: Pt[], maxDistanceM = 150): Promise<StationResult[]> {
    if (!points.length) return [];
    const rows = await this.querySubsegments({ near: points[0]!, distanceM: maxDistanceM });
    if (!rows.length) throw new EprostorError(`V polmeru ${maxDistanceM} m ni državne ceste (sloj ARSO 63).`);
    return points.map((p) => stationOnRows(p, rows, null));
  }

  /** Točka na cesti pri stacionaži (km ali m). */
  async pointAtStation(o: { cesta: string; odsek: string; km?: number; m?: number }): Promise<RoadPoint> {
    if (o.km === undefined && o.m === undefined) throw new EprostorError("Podaj km ali m.");
    const stacM = o.m !== undefined ? o.m : o.km! * 1000;
    if (!Number.isFinite(stacM) || stacM < 0) throw new EprostorError("Stacionaža mora biti število ≥ 0.");
    const s = await this.section(String(o.cesta).trim(), String(o.odsek).trim());
    const range = `0–${s.stacMaxM} m (km 0,000–${fmtKm(s.stacMaxM)}; uradna dolžina DOLZ_ODS ${s.dolzinaM ?? "–"} m)`;
    if (stacM < s.stacMinM - STAC_TOL_M || stacM > s.stacMaxM + STAC_TOL_M) {
      throw new EprostorError(`Stacionaža km ${fmtKm(stacM)} je izven odseka ${s.cesta}/${s.odsek} ${s.ime ?? ""}: veljavni obseg ${range}.`);
    }
    let sub = s.subsegments.find((x) => stacM >= x.stacZac - STAC_TOL_M && stacM <= x.stacKon + STAC_TOL_M);
    if (!sub) sub = s.subsegments.reduce((m, x) => (Math.abs(x.stacZac - stacM) < Math.abs(m.stacZac - stacM) ? x : m), s.subsegments[0]!);
    const span = sub.stacKon - sub.stacZac;
    const t = span > 0 ? Math.max(0, Math.min(1, (stacM - sub.stacZac) / span)) : 0;
    const pt = pointAlongPath(sub.path, t * pathLength(sub.path));
    const e = r2(pt.e), n = r2(pt.n);
    return {
      kategorija: s.kategorija,
      cesta: s.cesta,
      odsek: s.odsek,
      ime: s.ime,
      stacM: r2(stacM),
      stacKm: r3(stacM / 1000),
      e,
      n,
      wgs84: d96ToWgs84(e, n),
      subsegment: { zapst: sub.zapst, stacZac: sub.stacZac, stacKon: sub.stacKon, pododsekIme: sub.pododsekIme },
    };
  }

  /** Štetje prometa (PLDP) po letih za odsek; sloji se poizvedujejo vzporedno. */
  async trafficCounts(o: { cesta: string; odsek: string; years?: number[] }): Promise<TrafficResult> {
    const cesta = String(o.cesta).trim(), odsek = String(o.odsek).trim();
    let layers = TRAFFIC_LAYERS;
    if (o.years?.length) {
      const want = new Set(o.years);
      layers = layers.filter((l) => want.has(l.year));
      if (!layers.length) throw new EprostorError(`Ni slojev PLDP za leta ${o.years.join(", ")}; na voljo: ${TRAFFIC_LAYERS.map((l) => l.year).join(", ")}.`);
    }
    const where = `CESTA='${sqlSafe(cesta)}' AND ODSEK='${sqlSafe(odsek)}'`;
    const results = await Promise.all(
      layers.map((l) => this.arso.query(l.layerId, { where, limit: 10 }).then((r) => ({ l, r }), (e: unknown) => ({ l, err: (e as Error).message }))),
    );
    const rows: TrafficRow[] = [];
    const errors: string[] = [];
    for (const x of results) {
      if ("err" in x) { errors.push(`${x.l.label}: ${x.err}`); continue; }
      const f = x.r.features[0];
      if (!f) continue;
      rows.push({
        year: x.l.year,
        label: x.l.label,
        layerId: x.l.layerId,
        cesta: str(f.CESTA) ?? cesta,
        odsek: str(f.ODSEK) ?? odsek,
        odsekIme: str(f.PROMODS_PO),
        stm: num(f.STM),
        imeStm: str(f.IME_STM),
        pldp: num(f.PLDP),
        mo: num(f.MO), oa: num(f.OA), bus: num(f.BUS), lt: num(f.LT), st: num(f.ST), tt: num(f.TT), tp: num(f.TP), tpp: num(f.TPP),
      });
    }
    // Sloj 258 je »2013/14«; če ima sloj 2014 (256) podatek, 258 izpustimo.
    const has2014 = rows.some((r) => r.year === 2014);
    const out = rows.filter((r) => !(r.layerId === 258 && has2014)).sort((a, b) => a.year - b.year);
    if (!out.length && errors.length) throw new EprostorError(`Poizvedbe PLDP niso uspele: ${errors.join("; ")}`);
    return { cesta, odsek, rows: out, trend: trafficTrend(out) + (errors.length ? ` (napake: ${errors.join("; ")})` : "") };
  }

  /** Surovi zapisi GJI CESTE_L (GetFeatureInfo) v polmeru okoli točke. */
  async gjiFeatures(point: Pt, radiusM: number): Promise<{ url: string; features: GjiFeature[] }> {
    const url = gjiFeatureInfoUrl(point, radiusM);
    const { status, body, text } = await this.client.fetchJson(url);
    const fc = body as { type?: string; features?: GjiFeature[] } | null;
    if (!fc || !Array.isArray(fc.features)) {
      throw new EprostorError(`GJI GetFeatureInfo: nepričakovan odgovor (HTTP ${status}): ${text.slice(0, 200)}`, url);
    }
    return { url, features: fc.features };
  }

  /** Zamaknjeno križišče: zamik stranskih cest vzdolž glavne osi (osi GJI) in stacionaža (ARSO 63). */
  async junctionOffset(loc: LocationInput, o: { radiusM?: number } = {}): Promise<JunctionResult> {
    const radiusM = o.radiusM ?? DEFAULT_JUNCTION_RADIUS_M;
    if (!(radiusM > 0)) throw new EprostorError("radius_m mora biti > 0.");
    const { point, label } = await this.resolveLocation(loc);
    const { url, features } = await this.gjiFeatures(point, radiusM);
    const lines = gjiLines(features);
    const g = analyzeJunction(lines, point, { radiusM });
    const A = g.sides[g.pair[0]]!, B = g.sides[g.pair[1]]!;
    const warnings = [...g.warnings];
    let station: JunctionResult["station"] = null;
    if (g.main.kategorijaKoda !== null && g.main.kategorijaKoda >= 1 && g.main.kategorijaKoda <= 8) {
      try {
        const [n, a, b] = await this.stationsAtPoints([g.node, A.fit.intersection, B.fit.intersection], 150);
        station = { kategorija: n!.kategorija, cesta: n!.cesta, odsek: n!.odsek, ime: n!.ime, nodeKm: n!.stacKm, intersectionsKm: [a!.stacKm, b!.stacKm] };
      } catch (e) {
        warnings.push(`Stacionaža ARSO ni na voljo: ${(e as Error).message}`);
      }
    }
    // ATR3 kosa glavne ceste, ki se začne v vozlišču, je stacionaža GJI.
    const startPiece = lines.find((l) => g.main.ids.includes(l.id) && Math.hypot(l.path[0]![0]! - g.node.e, l.path[0]![1]! - g.node.n) <= 1);
    const gjiStacNodeM = startPiece ? num(startPiece.props.ATR3) : null;
    const mainLabel = station
      ? `${station.kategorija}-${station.cesta} (odsek ${station.odsek})`
      : [g.main.kratica, g.main.stevilka, g.main.ime].filter(Boolean).join(" ");
    return {
      ...g,
      warnings,
      input: { e: r2(point.e), n: r2(point.n) },
      label,
      radiusM,
      station,
      gjiStacNodeM,
      mainLabel,
      sideLabels: g.sides.map(sideLabel),
      sourceUrl: url,
      note: JUNCTION_NOTE,
    };
  }

  /** Javne ceste (GJI CESTE_L) v polmeru okoli točke ali centroida parcele – GetFeatureInfo. */
  async roadsNear(loc: LocationInput, radiusM = DEFAULT_ROADS_RADIUS_M): Promise<RoadsNearResult> {
    const { point, label } = await this.resolveLocation(loc);
    const fc = await this.gjiFeatures(point, radiusM);
    const bbox = gjiWindowParams(point, radiusM).bbox;
    const raw: GjiRoad[] = fc.features.map((f) => {
      const p = f.properties ?? {};
      const g = f.geometry;
      let len = 0;
      if (g?.type === "LineString") len = lengthInBbox(g.coordinates as Path, bbox);
      else if (g?.type === "MultiLineString") for (const part of g.coordinates as Path[]) len += lengthInBbox(part, bbox);
      const code = num(p.ATR1);
      return {
        sifVrste: num(p.SIF_VRSTE),
        kategorijaKoda: code,
        kategorija: categoryLabel(code),
        stevilka: str(p.ATR4),
        ime: str(p.OPIS),
        upravljavecMaticna: str(p.MAT_ST),
        upravljavec: managerLabel(str(p.MAT_ST)),
        stacZacM: num(p.ATR3),
        ccKlas: num(p.CC_KLAS),
        idUpr: str(p.ID_UPR),
        lengthInWindowM: len,
      };
    });
    return { center: { e: r2(point.e), n: r2(point.n) }, centerWgs84: d96ToWgs84(point.e, point.n), radiusM, label, items: dedupeGjiRoads(raw) };
  }
}


/** Najbližji pododsek in stacionaža točke med danimi pododseki. */
function stationOnRows(point: Pt, rows: SubRow[], label: string | null): StationResult {
  let best: { row: SubRow; proj: ReturnType<typeof projectPointToPath> } | null = null;
  for (const row of rows) {
    const proj = projectPointToPath(point, row.path);
    if (!best || proj.distanceM < best.proj.distanceM) best = { row, proj };
  }
  if (!best) throw new EprostorError("Ni pododsekov državne ceste.");
  const a = best.row.attrs;
  const sub = { stacZac: num(a.STAC_ZAC) ?? 0, stacKon: num(a.STAC_KON) ?? 0, path: best.row.path };
  const stacM = stationFromPath(sub, best.proj.alongM);
  const pr = { e: r2(best.proj.point.e), n: r2(best.proj.point.n) };
  return {
    kategorija: str(a.KATEGORIJA) ?? "",
    cesta: str(a.CESTA) ?? "",
    odsek: str(a.ODSEK) ?? "",
    ime: str(a.ODSEK_IME),
    zapst: num(a.ZAPST) ?? 0,
    stacM: r2(stacM),
    stacKm: r3(stacM / 1000),
    distanceM: r2(best.proj.distanceM),
    pointOnRoad: pr,
    pointOnRoadWgs84: d96ToWgs84(pr.e, pr.n),
    input: { e: r2(point.e), n: r2(point.n) },
    inputWgs84: d96ToWgs84(point.e, point.n),
    label,
  };
}

/** Združi pododseke v odseke; pododseki so urejeni po ZAPST. */
export function groupSections(rows: SubRow[]): RoadSection[] {
  const map = new Map<string, RoadSection>();
  for (const { attrs: a, path } of rows) {
    const kategorija = str(a.KATEGORIJA) ?? "", cesta = str(a.CESTA) ?? "", odsek = str(a.ODSEK) ?? "";
    const key = `${kategorija}|${cesta}|${odsek}`;
    let s = map.get(key);
    if (!s) {
      s = { kategorija, cesta, odsek, ime: str(a.ODSEK_IME), dolzinaM: num(a.DOLZ_ODS), dolzinaGrfM: num(a.DOLZ_GRF), stacMinM: Infinity, stacMaxM: -Infinity, subsegments: [] };
      map.set(key, s);
    }
    const sub: SubSegment = { zapst: num(a.ZAPST) ?? 0, stacZac: num(a.STAC_ZAC) ?? 0, stacKon: num(a.STAC_KON) ?? 0, pododsekIme: str(a.PODOD_IME), path };
    s.subsegments.push(sub);
    s.stacMinM = Math.min(s.stacMinM, sub.stacZac);
    s.stacMaxM = Math.max(s.stacMaxM, sub.stacKon);
  }
  for (const s of map.values()) s.subsegments.sort((x, y) => x.zapst - y.zapst || x.stacZac - y.stacZac);
  return [...map.values()].sort((x, y) => x.cesta.localeCompare(y.cesta) || x.odsek.localeCompare(y.odsek));
}

function sqlSafe(s: string): string {
  return s.replace(/'/g, "''");
}

/** 9517.3 → "9,517" */
export function fmtKm(m: number): string {
  return (m / 1000).toFixed(3).replace(".", ",");
}
