// Prečni profil državne ceste iz izdelkov LiDAR GURS (CLSS) in katastra.
// Robove asfalta določi barvni infrardeči ortofoto POFI (NIR, R, G; 0,16 m) z višinami DMR (0,5 m).
// NDMP (višina nad tlemi) zazna ovire. Kataster (GURS WFS) da mejo cestnega zemljišča.
// Prečni prerezi so pravokotni na os DRSI (ARSO sloj 63).
import type { EprostorClient } from "./client";
import { Canvas, fmtNum, niceStep } from "./chart";
import {
  RangeFetcher,
  clssSheet,
  productUrl,
  readDmr,
  readTiffRows,
  sampleAt,
  sampleBilinear,
  sheetNamesForBbox,
  type ClssSheet,
  type FetchLog,
  type RasterWindow,
} from "./lidar";
import { COPYRIGHT, SOFTWARE, isoLocalTime, renderMap, writePngText, type Annotation, type Bbox, type MapResult } from "./map";
import { PublicOwnersClient, legendAnnotations, type PublicParcel } from "./public";
import type { Pt, RoadsClient } from "./roads";
import { EprostorError } from "./types";

export const DEFAULT_PROFILE_STEP_M = 20;
export const DEFAULT_PROFILE_HALF_WIDTH_M = 15;
export const BIN_M = 0.2;
/** Debelina prereza vzdolž osi (m): povprečje petih vzporednih črt. */
export const SLICE_M = 1.0;
/** Zaporedje neasfaltnih celic, ki pomeni rob (m). */
export const EDGE_RUN_M = 0.8;
/** Višina nad tlemi (NDMP), ki pomeni oviro (m). */
export const OBSTACLE_M = 0.4;
/** Višina nad tlemi, ki pomeni krošnjo nad vozišči (m). */
export const CANOPY_M = 2.0;
/** Največ prerezov v enem klicu. */
export const MAX_SECTIONS = 40;
/** Zahteva iz poglavja 12.4 pobude: 2 × vozni pas 3,00–3,25 m + otok 1,5–2,5 m. */
export const ISLAND_PROFILE_M: [number, number] = [7.5, 9.0];

export const PROFILE_NOTE =
  "Robovi so ocenjeni iz barvnega infrardečega ortofota (POFI 0,16 m) in DMR 0,5 m snemanja CLSS. " +
  "Natančnost roba je približno ±0,3–0,5 m (mešani piksli, sence, nagib stavb). Robnikov pod 0,15 m DMR ne loči. " +
  "Uradne mere da le geodetski posnetek.";

export interface ProfileBin {
  /** Odmik od osi DRSI (m); pozitivno levo v smeri stacionaže. */
  o: number;
  z: number;
  nir: number;
  r: number;
  g: number;
  ndvi: number;
  bright: number;
  /** Največja višina nad tlemi (NDMP) v celici (m). */
  h: number;
}

export type LandKind = "DRSI" | "javno dobro" | "občina" | "država" | "drugo";

export interface CadastreCut {
  eid: string;
  stParcele: string;
  koId: number;
  from: number;
  to: number;
  kind: LandKind;
  managers: string[];
}

export interface EdgeResult {
  /** Odmika robov asfalta (levo > 0, desno < 0); null, če rob ni v prerezu. */
  left: number | null;
  right: number | null;
  width: number | null;
  center: number | null;
  flatLeft: number | null;
  flatRight: number | null;
  flatWidth: number | null;
  /** Prečni nagib asfalta v %: pozitivno = pada proti desni. */
  crossfallPct: number | null;
  /** Višinska razlika tal 0,5–1,5 m zunaj roba glede na rob (m). */
  dropLeft: number | null;
  dropRight: number | null;
  /** Rob zakriva krošnja (NDMP ≥ CANOPY_M): širina je le spodnja meja. */
  leftOccluded: boolean;
  rightOccluded: boolean;
  notes: string[];
}

export interface ProfileSection {
  km: number;
  label: string;
  center: Pt;
  tangent: Pt;
  normal: Pt;
  /** Stran neba za levo in desno stran (npr. »SV«, »JZ«). */
  sideLeft: string;
  sideRight: string;
  bins: ProfileBin[];
  edges: EdgeResult;
  cuts: CadastreCut[];
  /** Meja cestnega zemljišča (DRSI ali javno dobro) levo in desno; null, če je ni v prerezu. */
  roadLand: { left: number | null; right: number | null; parcels: string[] };
  /** Prostor med robom asfalta in mejo cestnega zemljišča (m). */
  spareLeft: number | null;
  spareRight: number | null;
  /** Širina cestnega zemljišča v prerezu (m). */
  roadLandWidth: number | null;
}

export interface ProfileResult {
  cesta: string;
  odsek: string;
  kategorija: string;
  ime: string | null;
  halfWidthM: number;
  stepM: number | null;
  sections: ProfileSection[];
  summary: {
    count: number;
    measured: number;
    asphaltMin: number | null;
    asphaltMedian: number | null;
    asphaltMax: number | null;
    narrowestKm: number | null;
    /** Širine brez prerezov s priključki ali ploščadmi. */
    typicalMin: number | null;
    typicalMax: number | null;
    typicalCount: number;
    wideLimit: number | null;
    roadLandMin: number | null;
    roadLandMinKm: number | null;
  };
  sheets: { name: string; leto: number | null; dmrCreated: string | null; infoUrl: string }[];
  sources: string[];
  fetches: FetchLog[];
  requirement: string;
  note: string;
  queriedAt: string;
}

// ------------------------------------------------------------------ čista geometrija in zaznava

/** Smer neba enotskega vektorja (E, N): S, SV, V, JV, J, JZ, Z, SZ. */
export function compass(v: Pt): string {
  const az = (Math.atan2(v.e, v.n) * 180) / Math.PI;
  const names = ["S", "SV", "V", "JV", "J", "JZ", "Z", "SZ"];
  return names[((Math.round(az / 45) % 8) + 8) % 8]!;
}

/** Enotska tangenta iz dveh točk in leva normala. */
export function frame(a: Pt, b: Pt): { tangent: Pt; normal: Pt } {
  const L = Math.hypot(b.e - a.e, b.n - a.n);
  if (!(L > 0)) throw new EprostorError("Smer osi ni določljiva (enaki točki).");
  const t = { e: (b.e - a.e) / L, n: (b.n - a.n) / L };
  return { tangent: t, normal: { e: -t.n, n: t.e } };
}

export interface Samplers {
  z(e: number, n: number): number;
  cir(e: number, n: number): [number, number, number];
  h(e: number, n: number): number;
}

/** Celice prereza: povprečje petih vzporednih črt v razmiku SLICE_M/4. */
export function buildBins(s: Samplers, center: Pt, tangent: Pt, normal: Pt, half: number, bin = BIN_M, slice = SLICE_M): ProfileBin[] {
  const out: ProfileBin[] = [];
  const along = [-0.5, -0.25, 0, 0.25, 0.5].map((f) => f * slice);
  const nb = Math.round((2 * half) / bin);
  for (let k = 0; k <= nb; k++) {
    const o = -half + k * bin;
    const zs: number[] = [];
    let nir = 0, r = 0, g = 0, cnt = 0, h = -Infinity;
    for (const a of along) {
      const e = center.e + normal.e * o + tangent.e * a, n = center.n + normal.n * o + tangent.n * a;
      const z = s.z(e, n);
      if (Number.isFinite(z)) zs.push(z);
      const c = s.cir(e, n);
      if (c.every(Number.isFinite)) { nir += c[0]; r += c[1]; g += c[2]; cnt++; }
      const hh = s.h(e, n);
      if (Number.isFinite(hh)) h = Math.max(h, hh);
    }
    if (!zs.length || !cnt) continue;
    nir /= cnt; r /= cnt; g /= cnt;
    out.push({ o: r3(o), z: median(zs), nir, r, g, ndvi: nir + r > 0 ? (nir - r) / (nir + r) : 0, bright: (r + g) / 2, h: Number.isFinite(h) ? h : 0 });
  }
  return out;
}

/** Premica z = a + b·o po najmanjših kvadratih; robustno: dvakrat zavrže odstopanja nad 5 cm. */
export function fitLine(pts: { o: number; z: number }[]): { a: number; b: number } | null {
  let use = pts;
  let fit: { a: number; b: number } | null = null;
  for (let it = 0; it < 3; it++) {
    if (use.length < 3) return fit;
    const n = use.length;
    const mo = use.reduce((s, p) => s + p.o, 0) / n, mz = use.reduce((s, p) => s + p.z, 0) / n;
    let sxx = 0, sxz = 0;
    for (const p of use) { sxx += (p.o - mo) ** 2; sxz += (p.o - mo) * (p.z - mz); }
    if (sxx <= 0) return fit;
    const b = sxz / sxx;
    fit = { a: mz - b * mo, b };
    const f = fit;
    const kept = pts.filter((p) => Math.abs(p.z - (f.a + f.b * p.o)) <= 0.05);
    if (kept.length === use.length || kept.length < 3) break;
    use = kept;
  }
  return fit;
}

// Robova asfalta, ravnine, prečni nagib in višinski skoki.
// Seme je asfalt ob osi (|o| ≤ 2,5 m). Hoja navzven se ustavi ob neasfaltnem nizu, dolgem vsaj EDGE_RUN_M.
export function detectEdges(bins: ProfileBin[], bin = BIN_M): EdgeResult {
  const notes: string[] = [];
  const empty: EdgeResult = { left: null, right: null, width: null, center: null, flatLeft: null, flatRight: null, flatWidth: null, crossfallPct: null, dropLeft: null, dropRight: null, leftOccluded: false, rightOccluded: false, notes };
  if (bins.length < 10) { notes.push("premalo podatkov v prerezu"); return empty; }
  const looksAsphalt = (b: ProfileBin) => b.ndvi < 0 && b.h < OBSTACLE_M;
  let seed = bins.filter((b) => Math.abs(b.o) <= 2.5 && looksAsphalt(b));
  if (seed.length < 5) {
    // Os DRSI ni na asfaltu: najdaljši niz asfaltnih celic v ±6 m.
    let best: ProfileBin[] = [], cur: ProfileBin[] = [];
    for (const b of bins.filter((x) => Math.abs(x.o) <= 6)) {
      if (looksAsphalt(b)) { cur.push(b); if (cur.length > best.length) best = cur.slice(); } else cur = [];
    }
    if (best.length < 5) { notes.push("ob osi ni asfalta (NDVI ≥ 0 ali ovira)"); return empty; }
    seed = best;
    notes.push("os DRSI ni na asfaltu; seme premaknjeno");
  }
  const refNdvi = median(seed.map((b) => b.ndvi)), refB = median(seed.map((b) => b.bright));
  const tNdvi = Math.min(0.02, refNdvi + 0.12), tB = Math.max(30, 0.2 * refB);
  // Temnejše celice (senca, krpa) so lahko asfalt. Svetlejše pomenijo gramoz, beton ali makadam.
  const isAsphalt = (b: ProfileBin) => b.ndvi < tNdvi && b.bright - refB <= tB && b.h < OBSTACLE_M;
  let fit = fitLine(seed);
  const resid = (b: ProfileBin) => (fit ? Math.abs(b.z - (fit.a + fit.b * b.o)) : 0);
  const ok = (b: ProfileBin) => isAsphalt(b) && resid(b) <= 0.2;
  const runBins = Math.max(2, Math.round(EDGE_RUN_M / bin));
  const startO = median(seed.map((b) => b.o));
  const i0 = bins.reduce((m, b, i) => (Math.abs(b.o - startO) < Math.abs(bins[m]!.o - startO) ? i : m), 0);

  const occluded = { left: false, right: false }, tall = { left: false, right: false };
  const walk = (dir: 1 | -1): number | null => {
    let lastOk = i0;
    let i = i0 + dir;
    while (i >= 0 && i < bins.length) {
      if (ok(bins[i]!)) { lastOk = i; i += dir; continue; }
      // Niz neasfaltnih celic. Ovira (vozilo) do 2,6 m, ki ji sledi asfalt, ne pomeni roba.
      let j = i, allObstacle = true;
      while (j >= 0 && j < bins.length && !ok(bins[j]!)) { if (bins[j]!.h < OBSTACLE_M) allObstacle = false; j += dir; }
      const runLen = Math.abs(j - i);
      if (runLen < runBins && j >= 0 && j < bins.length) { i = j; continue; }
      if (allObstacle && runLen * bin <= 2.6 && j >= 0 && j < bins.length) {
        let k = j, good = 0;
        while (k >= 0 && k < bins.length && ok(bins[k]!) && good < 5) { good++; k += dir; }
        if (good >= 5) { notes.push(`ovira na vozišču pri ${fmtNum(bins[i]!.o, 1)} m (vozilo?) – premoščena`); i = j; continue; }
      }
      // Visoka ovira nad ravnimi tlemi (prve 3 m niza). Krošnja (NDVI > −0,08) zakrije rob. Streha ali stavba ne.
      const span = bins.slice(Math.min(i, j - dir), Math.max(i, j - dir) + 1);
      const run = (dir === 1 ? span : span.reverse()).slice(0, Math.round(3 / bin));
      const high = run.filter((b) => b.h >= CANOPY_M && resid(b) <= 0.2);
      const k = dir === 1 ? "left" : "right";
      if (high.length >= Math.ceil(0.6 * run.length)) {
        if (high.filter((b) => b.ndvi > -0.08).length * 3 >= high.length) occluded[k] = true;
        else tall[k] = true;
      }
      return r2(bins[lastOk]!.o + (dir * bin) / 2);
    }
    return null;
  };
  const left = walk(1), right = walk(-1);
  for (const k of ["left", "right"] as const) {
    const w = k === "left" ? "levi" : "desni";
    if (occluded[k]) notes.push(`${w} rob zakriva krošnja (NDMP ≥ ${fmtNum(CANOPY_M, 0)} m, NDVI > −0,08) – širina je spodnja meja`);
    if (tall[k]) notes.push(`${w} rob ob visoki oviri brez vegetacije (stavba ali streha?) – preveri na ortofotu`);
  }
  if (left === null) notes.push("levi rob asfalta je izven prereza (križišče, priključek ali dovoz)");
  if (right === null) notes.push("desni rob asfalta je izven prereza (križišče, priključek ali dovoz)");
  // Nagib iz celic na asfaltu znotraj najdenih robov.
  const lo = right ?? bins[0]!.o, hi = left ?? bins[bins.length - 1]!.o;
  const onRoad = bins.filter((b) => b.o > lo + 0.3 && b.o < hi - 0.3 && isAsphalt(b));
  const fit2 = fitLine(onRoad);
  if (fit2) fit = fit2;
  const crossfallPct = fit ? r2(fit.b * 100) : null;
  const zAt = (o: number) => (fit ? fit.a + fit.b * o : NaN);
  const drop = (edge: number | null, dir: 1 | -1): number | null => {
    if (edge === null) return null;
    const out = bins.filter((b) => dir * (b.o - edge) >= 0.5 && dir * (b.o - edge) <= 1.5).map((b) => b.z);
    return out.length ? r2(median(out) - zAt(edge)) : null;
  };
  // Ravnina: od roba asfalta navzven, dokler je teren blizu ravnine vozišča in brez ovir.
  const flat = (edge: number | null, dir: 1 | -1): number | null => {
    if (edge === null) return null;
    const list = bins.filter((b) => dir * (b.o - edge) > 0).sort((a, b) => dir * (a.o - b.o));
    let last = edge, bad = 0, prev: ProfileBin | null = null;
    for (const b of list) {
      const slope = prev ? Math.abs(b.z - prev.z) / Math.abs(b.o - prev.o) : 0;
      const good = b.h < OBSTACLE_M && Math.abs(b.z - zAt(b.o)) < 0.25 && slope < 0.15;
      prev = b;
      if (good) { last = b.o + (dir * bin) / 2; bad = 0; } else if (++bad >= 3) return r2(last);
    }
    return null;
  };
  const fl = flat(left, 1), fr = flat(right, -1);
  return {
    left,
    right,
    width: left !== null && right !== null ? r2(left - right) : null,
    center: left !== null && right !== null ? r2((left + right) / 2) : null,
    flatLeft: fl,
    flatRight: fr,
    flatWidth: fl !== null && fr !== null ? r2(fl - fr) : null,
    crossfallPct,
    dropLeft: drop(left, 1),
    dropRight: drop(right, -1),
    leftOccluded: occluded.left,
    rightOccluded: occluded.right,
    notes,
  };
}

type Ring = number[][];

function polygonsOf(g: { type: string; coordinates: unknown } | null): Ring[][] {
  if (!g) return [];
  if (g.type === "Polygon") return [g.coordinates as Ring[]];
  if (g.type === "MultiPolygon") return g.coordinates as Ring[][];
  return [];
}

/** Odseki prereza (odmiki od, do) znotraj mnogokotnika (pravilo sodo-liho, z luknjami). */
export function cutIntervals(center: Pt, normal: Pt, half: number, rings: Ring[]): [number, number][] {
  const ts: number[] = [];
  const ax = center.e - normal.e * half, ay = center.n - normal.n * half;
  const dx = normal.e * 2 * half, dy = normal.n * 2 * half;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1] as [number, number], [x2, y2] = ring[i] as [number, number];
      const ex = x2 - x1, ey = y2 - y1;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((x1 - ax) * ey - (y1 - ay) * ex) / den;
      const u = ((x1 - ax) * dy - (y1 - ay) * dx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u < 1) ts.push(t);
    }
  }
  ts.sort((a, b) => a - b);
  const inside = (t: number) => {
    const px = ax + dx * t, py = ay + dy * t;
    let c = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i] as [number, number], [xj, yj] = ring[j] as [number, number];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
      }
    }
    return c;
  };
  const cuts = [0, ...ts, 1];
  const out: [number, number][] = [];
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1]!, b = cuts[i]!;
    if (b - a < 1e-9 || !inside((a + b) / 2)) continue;
    const oa = -half + a * 2 * half, ob = -half + b * 2 * half;
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - oa) < 1e-6) last[1] = ob;
    else out.push([oa, ob]);
  }
  return out.map(([a, b]) => [r2(a), r2(b)]);
}

/** Vrsta zemljišča iz javnih lastnikov in upravljavcev (GURS). */
export function landKind(p: PublicParcel | undefined): { kind: LandKind; managers: string[] } {
  if (!p) return { kind: "drugo", managers: [] };
  const managers = p.managers.map((m) => m.short);
  if (managers.includes("DRSI")) return { kind: "DRSI", managers };
  if (p.classes.includes("javno_dobro")) return { kind: "javno dobro", managers };
  if (p.managers.some((m) => /OBČIN/i.test(m.naziv)) || p.classes.includes("obcina")) return { kind: "občina", managers };
  if (p.classes.includes("drzava")) return { kind: "država", managers };
  return { kind: "drugo", managers };
}

/** Cestno zemljišče v prerezu: neprekinjen niz parcel DRSI ali javnega dobra okoli odmika ref. */
export function roadLandExtent(cuts: CadastreCut[], ref: number): { left: number | null; right: number | null; parcels: string[] } {
  const isRoad = (c: CadastreCut) => c.kind === "DRSI" || c.kind === "javno dobro";
  const s = [...cuts].sort((a, b) => a.from - b.from);
  const i = s.findIndex((c) => c.from <= ref && c.to >= ref);
  if (i < 0 || !isRoad(s[i]!)) return { left: null, right: null, parcels: [] };
  let lo = i, hi = i;
  while (lo > 0 && isRoad(s[lo - 1]!) && Math.abs(s[lo - 1]!.to - s[lo]!.from) < 0.1) lo--;
  while (hi < s.length - 1 && isRoad(s[hi + 1]!) && Math.abs(s[hi + 1]!.from - s[hi]!.to) < 0.1) hi++;
  const parcels = [...new Set(s.slice(lo, hi + 1).map((c) => c.stParcele))];
  return { right: s[lo]!.from, left: s[hi]!.to, parcels };
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function r2(x: number): number {
  return Math.round(x * 100) / 100;
}

function r3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function fmtKm3(km: number): string {
  return km.toFixed(3).replace(".", ",");
}

// ------------------------------------------------------------------ odjemalec

export interface ProfileOptions {
  cesta?: string;
  odsek?: string;
  kmFrom?: number;
  kmTo?: number;
  stepM?: number;
  halfWidthM?: number;
  /** En prerez v točki (D96/TM ali WGS84), pravokotno na najbližjo državno cesto. */
  point?: { x: number; y: number };
  fetchFn?: typeof fetch;
  cacheDir?: string;
}

type Placed = { km: number; center: Pt; tangent: Pt; normal: Pt };

/** Postavi prereze: središče na osi in smer iz točk ±8 m vzdolž osi. */
async function placeSections(roads: RoadsClient, o: ProfileOptions): Promise<{ cesta: string; odsek: string; kategorija: string; ime: string | null; list: Placed[]; stepM: number | null }> {
  let cesta = o.cesta?.trim(), odsek = o.odsek?.trim();
  let kms: number[];
  let stepM: number | null = null;
  if (o.point) {
    const st = await roads.stationAtPoint({ x: o.point.x, y: o.point.y }, 150);
    cesta = st.cesta; odsek = st.odsek;
    kms = [st.stacKm];
  } else {
    if (!cesta || !odsek) throw new EprostorError("Podaj cesto in odsek (npr. 213, 1366) ali točko (x, y).");
    if (o.kmFrom === undefined || o.kmTo === undefined) throw new EprostorError("Podaj km_from in km_to.");
    stepM = o.stepM ?? DEFAULT_PROFILE_STEP_M;
    if (!(stepM >= 1)) throw new EprostorError("step_m mora biti ≥ 1.");
    const a = Math.min(o.kmFrom, o.kmTo), b = Math.max(o.kmFrom, o.kmTo);
    const n = Math.floor(((b - a) * 1000) / stepM + 1e-6) + 1;
    if (n > MAX_SECTIONS) throw new EprostorError(`Preveč prerezov (${n}, največ ${MAX_SECTIONS}); povečaj korak ali zmanjšaj odsek.`);
    kms = Array.from({ length: n }, (_, i) => r3(a + (i * stepM!) / 1000));
  }
  const list: Placed[] = [];
  let meta = { kategorija: "", ime: null as string | null };
  for (const km of kms) {
    const c = await roads.pointAtStation({ cesta: cesta!, odsek: odsek!, km });
    meta = { kategorija: c.kategorija, ime: c.ime };
    const back = await roads.pointAtStation({ cesta: cesta!, odsek: odsek!, m: Math.max(0, c.stacM - 8) });
    const fwd = await roads.pointAtStation({ cesta: cesta!, odsek: odsek!, m: c.stacM + 8 }).catch(() => c);
    const f = frame({ e: back.e, n: back.n }, { e: fwd.e, n: fwd.n });
    list.push({ km: c.stacKm, center: { e: c.e, n: c.n }, ...f });
  }
  return { cesta: cesta!, odsek: odsek!, kategorija: meta.kategorija, ime: meta.ime, list, stepM };
}

function sectionBbox(s: { center: Pt; normal: Pt; tangent: Pt }, half: number, pad = 1): Bbox {
  const pts = [-1, 1].flatMap((a) => [-1, 1].map((b) => ({ e: s.center.e + s.normal.e * half * a + s.tangent.e * (SLICE_M / 2 + pad) * b, n: s.center.n + s.normal.n * half * a + s.tangent.n * (SLICE_M / 2 + pad) * b })));
  return [Math.min(...pts.map((p) => p.e)) - pad, Math.min(...pts.map((p) => p.n)) - pad, Math.max(...pts.map((p) => p.e)) + pad, Math.max(...pts.map((p) => p.n)) + pad];
}

function unionBbox(bs: Bbox[]): Bbox {
  return [Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))];
}

/** Prečni profili ceste: izdelki CLSS po listih, kataster in zaznava robov. */
export async function roadProfile(client: EprostorClient, roads: RoadsClient, o: ProfileOptions): Promise<ProfileResult> {
  const half = o.halfWidthM ?? DEFAULT_PROFILE_HALF_WIDTH_M;
  if (!(half >= 3 && half <= 40)) throw new EprostorError("half_width_m mora biti med 3 in 40 m.");
  const placed = await placeSections(roads, o);
  const fetcher = new RangeFetcher(o.fetchFn ?? globalThis.fetch, o.cacheDir);
  const boxes = placed.list.map((s) => sectionBbox(s, half));
  const all = unionBbox(boxes);
  // Po listih: obseg le prerezov, ki list sekajo.
  const windows: { sheet: ClssSheet; dmr: RasterWindow; ndmp: RasterWindow; pofi: RasterWindow; dmrCreated: string | null }[] = [];
  for (const name of sheetNamesForBbox(all)) {
    const [e0, n0] = name.split("_").map((x) => Number(x) * 1000) as [number, number];
    const hit = boxes.filter((b) => b[0] < e0 + 1000 && b[2] > e0 && b[1] < n0 + 1000 && b[3] > n0);
    if (!hit.length) continue;
    const sheet = await clssSheet(client, name);
    const u = unionBbox(hit);
    const clip: Bbox = [Math.max(u[0], e0), Math.max(u[1], n0), Math.min(u[2], e0 + 1000), Math.min(u[3], n0 + 1000)];
    const dmr = await readDmr(fetcher, productUrl("dmr", name), clip);
    const ndmp = await readTiffRows(fetcher, productUrl("ndmp", name), clip[1], clip[3]);
    const pofi = await readTiffRows(fetcher, productUrl("pofi", name), clip[1], clip[3]);
    windows.push({ sheet, dmr: dmr.window, ndmp, pofi, dmrCreated: dmr.header.created });
  }
  if (!windows.length) throw new EprostorError("Za prereze ni listov CLSS.");
  const win = (e: number, n: number) => windows.find((w) => e >= w.sheet.bbox[0] && e < w.sheet.bbox[2] && n >= w.sheet.bbox[1] && n < w.sheet.bbox[3]);
  const samplers: Samplers = {
    z: (e, n) => { const w = win(e, n); return w ? sampleBilinear(w.dmr, e, n) : NaN; },
    cir: (e, n) => { const w = win(e, n); return w ? [sampleAt(w.pofi, e, n, 0), sampleAt(w.pofi, e, n, 1), sampleAt(w.pofi, e, n, 2)] : [NaN, NaN, NaN]; },
    h: (e, n) => { const w = win(e, n); return w ? sampleAt(w.ndmp, e, n) : NaN; },
  };

  // Kataster: parcele v obsegu prerezov, javni lastniki in upravljavci po KO.
  const wfsBbox = all.map((x) => Math.round(x * 100) / 100).join(", ");
  const fc = await client.wfs("PARCELE", { cql: `BBOX(GEOM, ${wfsBbox})`, propertyName: ["EID", "KO_ID", "ST_PARCELE", "GEOM"], count: 1000 });
  const pub = new PublicOwnersClient(client);
  const kos = [...new Set(fc.features.map((f) => Number(f.properties.KO_ID)).filter((k) => k > 0))];
  const byEid = new Map<string, PublicParcel>();
  for (const ko of kos) for (const p of (await pub.loadKo(ko)).parcels) byEid.set(p.eid, p);

  const sections: ProfileSection[] = placed.list.map((s) => {
    const bins = buildBins(samplers, s.center, s.tangent, s.normal, half);
    const edges = detectEdges(bins);
    const cuts: CadastreCut[] = [];
    for (const f of fc.features) {
      for (const poly of polygonsOf(f.geometry)) {
        for (const [from, to] of cutIntervals(s.center, s.normal, half, poly)) {
          const eid = String(f.properties.EID);
          cuts.push({ eid, stParcele: String(f.properties.ST_PARCELE), koId: Number(f.properties.KO_ID), from, to, ...landKind(byEid.get(eid)) });
        }
      }
    }
    cuts.sort((a, b) => a.from - b.from);
    const roadLand = roadLandExtent(cuts, edges.center ?? 0);
    const spareLeft = roadLand.left !== null && edges.left !== null ? r2(roadLand.left - edges.left) : null;
    const spareRight = roadLand.right !== null && edges.right !== null ? r2(edges.right - roadLand.right) : null;
    if (roadLand.left === null) edges.notes.push("na sredini vozišča ni parcele DRSI ali javnega dobra");
    return {
      km: s.km,
      label: `km ${fmtKm3(s.km)}`,
      center: { e: r2(s.center.e), n: r2(s.center.n) },
      tangent: s.tangent,
      normal: s.normal,
      sideLeft: compass(s.normal),
      sideRight: compass({ e: -s.normal.e, n: -s.normal.n }),
      bins,
      edges,
      cuts,
      roadLand,
      spareLeft,
      spareRight,
      roadLandWidth: roadLand.left !== null && roadLand.right !== null ? r2(roadLand.left - roadLand.right) : null,
    };
  });

  // Prerezi, kjer asfalt teče v priključek, ploščad ali dovoz: širina ni širina vozišča.
  const w0 = sections.map((s) => s.edges.width).filter((x): x is number => x !== null);
  const wideLimit = w0.length >= 5 ? Math.max(ISLAND_PROFILE_M[1], 1.4 * median(w0)) : ISLAND_PROFILE_M[1];
  for (const s of sections) {
    if (s.edges.width !== null && s.edges.width > wideLimit) s.edges.notes.push(`širina nad ${fmtNum(wideLimit, 1)} m: asfalt se nadaljuje v priključek, ploščad ali dovoz (ni širina vozišča)`);
  }
  const widths = sections.filter((s) => s.edges.width !== null && !s.edges.leftOccluded && !s.edges.rightOccluded);
  const typical = widths.filter((s) => s.edges.width! <= wideLimit);
  const tw = typical.map((s) => s.edges.width!);
  const ws = widths.map((s) => s.edges.width!);
  const narrow = widths.reduce<ProfileSection | null>((m, s) => (!m || s.edges.width! < m.edges.width! ? s : m), null);
  const rl = sections.filter((s) => s.roadLandWidth !== null);
  const rlMin = rl.reduce<ProfileSection | null>((m, s) => (!m || s.roadLandWidth! < m.roadLandWidth! ? s : m), null);
  const wfsUrl = `https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs?request=GetFeature&version=2.0.0&outputFormat=application/json&typeName=SI.GURS.KN:PARCELE&cql_filter=${encodeURIComponent(`BBOX(GEOM, ${wfsBbox})`)}`;
  return {
    cesta: placed.cesta,
    odsek: placed.odsek,
    kategorija: placed.kategorija,
    ime: placed.ime,
    halfWidthM: half,
    stepM: placed.stepM,
    sections,
    summary: {
      count: sections.length,
      measured: widths.length,
      asphaltMin: ws.length ? Math.min(...ws) : null,
      asphaltMedian: ws.length ? r2(median(ws)) : null,
      asphaltMax: ws.length ? Math.max(...ws) : null,
      narrowestKm: narrow?.km ?? null,
      typicalMin: tw.length ? Math.min(...tw) : null,
      typicalMax: tw.length ? Math.max(...tw) : null,
      typicalCount: tw.length,
      wideLimit: Number.isFinite(wideLimit) ? r2(wideLimit) : null,
      roadLandMin: rlMin?.roadLandWidth ?? null,
      roadLandMinKm: rlMin?.km ?? null,
    },
    sheets: windows.map((w) => ({ name: w.sheet.name, leto: w.sheet.leto, dmrCreated: w.dmrCreated, infoUrl: w.sheet.infoUrl })),
    sources: [
      ...windows.map((w) => `GURS CLSS list ${w.sheet.name} (leto ${w.sheet.leto ?? "–"}): ${w.sheet.infoUrl}`),
      ...summarizeFetches(fetcher.log),
      `GURS kataster, sloj PARCELE: ${wfsUrl}`,
      `GURS javni lastniki in upravljavci (LASTNISTVO_PRAVNIH_OSEB, PARCELE_UPRAVLJAVCI, UPRAVLJAVCI_X_PARCELE), KO ${kos.join(", ")}: https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs`,
      "DRSI os državne ceste (stacionaža): ARSO Atlas okolja, sloj 63, https://gis.arso.gov.si/arcgis/rest/services/Atlasokolja_javni_D96/MapServer/63",
    ],
    fetches: fetcher.log,
    requirement: `Sredinski otok po poglavju 12.4 pobude (TSC 02.203): 2 × vozni pas 3,00–3,25 m + otok 1,5–2,5 m ≈ ${fmtNum(ISLAND_PROFILE_M[0], 1)}–${fmtNum(ISLAND_PROFILE_M[1], 1)} m.`,
    note: PROFILE_NOTE,
    queriedAt: isoLocalTime(),
  };
}

/** Prenosi po datotekah: URL, število zahtev, bajti in obsegi. */
export function summarizeFetches(log: FetchLog[]): string[] {
  const by = new Map<string, FetchLog[]>();
  for (const l of log) by.set(l.url, [...(by.get(l.url) ?? []), l]);
  return [...by].map(([url, ls]) => {
    const bytes = ls.reduce((a, l) => a + l.bytes, 0);
    const ranges = ls.filter((l) => l.range).map((l) => l.range!.replace("bytes=", ""));
    const what = ranges.length ? `Range ${ranges.length}× (bytes=${ranges.join(", ")})` : "cela datoteka";
    return `${url} | ${what} | ${(bytes / 1e6).toFixed(2)} MB`;
  });
}

// ------------------------------------------------------------------ izpis vrednosti za metapodatke

function side(v: number | null): string {
  return v === null ? "–" : fmtNum(Math.abs(v), 2);
}

function fmtOpt(x: number | null): string {
  return x === null ? "–" : fmtNum(x, 2);
}

/** Vrstica vrednosti prereza za metapodatke PNG. */
export function sectionLine(s: ProfileSection): string {
  const e = s.edges;
  return (
    `${s.label}: asfalt ${e.leftOccluded || e.rightOccluded ? "≥ " : ""}${fmtOpt(e.width)} m (${s.sideLeft} ${side(e.left)}, ${s.sideRight} ${side(e.right)} od osi DRSI), ` +
    `ravnina ${fmtOpt(e.flatWidth)} m, nagib ${e.crossfallPct === null ? "–" : fmtNum(e.crossfallPct, 1)} %, ` +
    `cestno zemljišče ${fmtOpt(s.roadLandWidth)} m (${s.roadLand.parcels.join(", ") || "–"}), ` +
    `rezerva ${s.sideLeft} ${fmtOpt(s.spareLeft)} m / ${s.sideRight} ${fmtOpt(s.spareRight)} m` +
    (e.notes.length ? `; ${e.notes.join("; ")}` : "")
  );
}

function profileExtra(r: ProfileResult): Record<string, string> {
  const extra: Record<string, string> = {
    cesta: `${r.kategorija}-${r.cesta}, odsek ${r.odsek} ${r.ime ?? ""}`.trim(),
    "listi CLSS": r.sheets.map((s) => `${s.name} (leto ${s.leto ?? "–"}, DMR ustvarjen ${s.dmrCreated ?? "–"})`).join("; "),
    prerez: `±${r.halfWidthM} m od osi DRSI, celica ${BIN_M} m, debelina ${SLICE_M} m vzdolž osi`,
    metoda: "rob asfalta: NDVI pod pragom in svetlost blizu asfalta ob osi (POFI), odstopanje od ravnine DMR ≤ 0,2 m, NDMP < 0,4 m; rob = začetek ≥ 0,8 m dolgega neasfaltnega niza",
    povzetek: `asfalt min ${fmtOpt(r.summary.asphaltMin)} / mediana ${fmtOpt(r.summary.asphaltMedian)} / max ${fmtOpt(r.summary.asphaltMax)} m; najožje pri km ${r.summary.narrowestKm === null ? "–" : fmtKm3(r.summary.narrowestKm)}; cestno zemljišče min ${fmtOpt(r.summary.roadLandMin)} m`,
    zahteva: r.requirement,
    natančnost: r.note,
  };
  r.sections.forEach((s, i) => (extra[`prerez ${i + 1}`] = sectionLine(s)));
  extra["viri LiDAR in kataster"] = r.sources.join("\n");
  return extra;
}

// ------------------------------------------------------------------ slika tlorisa

/** Anotacije: prerezi, asfalt, cestno zemljišče, robova in napisi. */
export function profileAnnotations(r: ProfileResult, b: Bbox, w: number): Annotation[] {
  const anns: Annotation[] = [];
  const at = (s: ProfileSection, o: number) => [r2(s.center.e + s.normal.e * o), r2(s.center.n + s.normal.n * o)];
  const fs = w >= 1500 ? 20 : 16;
  const leftE: number[][] = [], rightE: number[][] = [];
  for (const s of r.sections) {
    const e = s.edges;
    anns.push({ type: "line", coords: [at(s, -r.halfWidthM), at(s, r.halfWidthM)], color: "#ffffff", width: 2, dash: [6, 4] });
    if (s.roadLand.left !== null && s.roadLand.right !== null) anns.push({ type: "line", coords: [at(s, s.roadLand.right), at(s, s.roadLand.left)], color: "#e040fb", width: 9 });
    const lo = e.right ?? -r.halfWidthM, hi = e.left ?? r.halfWidthM;
    anns.push({ type: "line", coords: [at(s, lo), at(s, hi)], color: "#ffd600", width: 5 });
    if (e.left !== null) { anns.push({ type: "point", coords: [at(s, e.left)], color: "#ff1744", size: 9 }); leftE.push(at(s, e.left)); }
    if (e.right !== null) { anns.push({ type: "point", coords: [at(s, e.right)], color: "#ff1744", size: 9 }); rightE.push(at(s, e.right)); }
    const lab = `${fmtKm3(s.km)}: ${e.width === null ? "–" : `${e.leftOccluded || e.rightOccluded ? "≥" : ""}${fmtNum(e.width, 1)} m`}`;
    // Vodoravni napisi: en slog za vse (GeoServer ima omejen pomnilnik za pravila).
    const end = at(s, -r.halfWidthM - 0.5);
    anns.push({ type: "point", coords: [end], size: 0, label: lab, labelSize: fs, labelColor: "#ffffff", labelAnchor: [s.normal.e > 0 ? 1 : 0, 0.5] });
  }
  if (leftE.length >= 2) anns.push({ type: "line", coords: leftE, color: "#ff1744", width: 2, dash: [4, 4] });
  if (rightE.length >= 2) anns.push({ type: "line", coords: rightE, color: "#ff1744", width: 2, dash: [4, 4] });
  anns.push(
    ...legendAnnotations(
      `Prečni prerezi ${r.kategorija}-${r.cesta}/${r.odsek} (LiDAR CLSS)`,
      [
        { label: "asfalt (zaznan iz POFI + DMR)", color: "#ffd600", kind: "fill" },
        { label: "rob asfalta", color: "#ff1744", kind: "fill" },
        { label: "cestno zemljišče (DRSI / javno dobro)", color: "#e040fb", kind: "fill" },
        { label: `prerez ±${r.halfWidthM} m; napis km: širina asfalta`, color: "#ffffff", kind: "fill" },
      ],
      b,
      w,
      "Informativno; natančnost roba ±0,3–0,5 m",
      "ne",
    ),
  );
  return anns;
}

export interface ProfileRenderOptions {
  invocation: string;
  width?: number;
  bbox?: Bbox;
  title?: string;
  description?: string;
}

/** Tloris: DOF5 s katastrom, prerezi in robovi. */
export async function renderProfileMap(client: EprostorClient, r: ProfileResult, o: ProfileRenderOptions): Promise<MapResult> {
  const u = unionBbox(r.sections.map((s) => sectionBbox(s, r.halfWidthM, 0)));
  const pad = 14;
  // Napisi so na koncu prereza na desni strani: tam dodaj prostor za besedilo (~24 m).
  const n0 = r.sections[0]!.normal, lab = 24;
  let bbox: Bbox = o.bbox ?? [u[0] - pad - (n0.e > 0 ? lab : 0), u[1] - pad - (n0.n > 0 ? 4 : 0), u[2] + pad + (n0.e > 0 ? 0 : lab), u[3] + pad];
  // Najmanj 80 m v obe smeri, da so napisi berljivi.
  const minW = 80;
  if (bbox[2] - bbox[0] < minW) { const c = (bbox[0] + bbox[2]) / 2; bbox = [c - minW / 2, bbox[1], c + minW / 2, bbox[3]]; }
  if (bbox[3] - bbox[1] < minW) { const c = (bbox[1] + bbox[3]) / 2; bbox = [bbox[0], c - minW / 2, bbox[2], c + minW / 2]; }
  bbox = bbox.map((x) => Math.round(x * 100) / 100) as Bbox;
  const width = Math.max(600, Math.min(o.width ?? (r.sections.length === 1 ? 1200 : 1800), 2000));
  const kmTxt = r.sections.length === 1 ? `km ${fmtKm3(r.sections[0]!.km)}` : `km ${fmtKm3(r.sections[0]!.km)}–${fmtKm3(r.sections[r.sections.length - 1]!.km)}`;
  return renderMap(client, {
    extent: { bbox },
    width,
    basemap: "dof",
    cadastre: true,
    labels: true,
    buildings: false,
    highlight: [],
    annotations: profileAnnotations(r, bbox, width),
    annotationSource: `lastni izračun VO iz GURS CLSS (POFI, DMR, NDMP; listi ${r.sheets.map((s) => s.name).join(", ")}), os DRSI (ARSO sloj 63), kataster GURS (PARCELE)`,
    provenance: {
      invocation: o.invocation,
      title: o.title ?? `Prečni profil ${r.kategorija}-${r.cesta}, odsek ${r.odsek}, ${kmTxt}`,
      description:
        o.description ??
        `Ortofoto DOF5 s katastrom (GURS) in ${r.sections.length} prečnimi prerezi ±${r.halfWidthM} m: zaznan asfalt (rumeno), robova (rdeče) in cestno zemljišče DRSI ali javno dobro (vijolično); robovi iz LiDAR CLSS (POFI, DMR, NDMP), informativno.`,
      extra: profileExtra(r),
    },
  });
}

// ------------------------------------------------------------------ graf prereza

const COL = { asphalt: "#424242", veg: "#2e7d32", other: "#a1887f", edge: "#d50000", flat: "#ef6c00", land: "#aa00ff", axis: "#1565c0", grid: "#e0e0e0", text: "#212121" };

function binColor(b: ProfileBin, e: EdgeResult): string {
  if (b.ndvi >= 0.1) return COL.veg;
  if (e.left !== null && e.right !== null && b.o <= e.left && b.o >= e.right) return COL.asphalt;
  return COL.other;
}

/** Ena plošča grafa: višine zgoraj in trak CIR spodaj. */
function drawPanel(cv: Canvas, s: ProfileSection, half: number, x0: number, y0: number, w: number, h: number): void {
  const e = s.edges;
  const padL = 86, padR = 24, padT = 84, stripH = 26, padB = 74;
  const px0 = x0 + padL, px1 = x0 + w - padR, py0 = y0 + padT, py1 = y0 + h - padB - stripH - 10;
  const zRef = s.bins.reduce((m, b) => (Math.abs(b.o) < Math.abs(m.o) ? b : m), s.bins[0]!).z;
  const zs = s.bins.map((b) => b.z - zRef);
  let zMin = Math.min(...zs), zMax = Math.max(...zs);
  const span = Math.max(1.2, zMax - zMin);
  const mid = (zMin + zMax) / 2;
  zMin = mid - span / 2 - 0.1; zMax = mid + span / 2 + 0.1;
  const X = (o: number) => px0 + ((o + half) / (2 * half)) * (px1 - px0);
  const Y = (z: number) => py1 - ((z - zMin) / (zMax - zMin)) * (py1 - py0);
  const xs = niceStep(2 * half, 10);
  for (let o = Math.ceil(-half / xs) * xs; o <= half + 1e-9; o += xs) {
    cv.line(X(o), py0, X(o), py1, COL.grid);
    cv.text(fmtNum(o, 0), X(o), py1 + stripH + 16, COL.text, 2, "center");
  }
  const ys = niceStep(zMax - zMin, 5);
  for (let z = Math.ceil(zMin / ys) * ys; z <= zMax + 1e-9; z += ys) {
    cv.line(px0, Y(z), px1, Y(z), COL.grid);
    cv.text(fmtNum(z, ys < 0.1 ? 2 : 1), px0 - 8, Y(z) - 10, COL.text, 2, "right");
  }
  cv.line(px0, py0, px0, py1, "#9e9e9e");
  cv.line(px0, py1, px1, py1, "#9e9e9e");
  if (s.roadLand.left !== null && s.roadLand.right !== null) {
    const a = X(Math.max(-half, s.roadLand.right)), b = X(Math.min(half, s.roadLand.left));
    cv.rect(a, py0 - 12, b - a, 8, COL.land, 0.85);
  }
  for (const c of s.cuts) if (c.from > -half + 0.05) cv.line(X(c.from), py0 - 16, X(c.from), py0 - 2, "#7b1fa2");
  cv.line(X(0), py0, X(0), py1, COL.axis, 2, [8, 6]);
  for (let i = 1; i < s.bins.length; i++) {
    const a = s.bins[i - 1]!, b = s.bins[i]!;
    if (b.o - a.o > BIN_M * 1.5) continue;
    cv.line(X(a.o), Y(a.z - zRef), X(b.o), Y(b.z - zRef), binColor(b, e), 4);
  }
  for (const [v, col, dash] of [[e.left, COL.edge, undefined], [e.right, COL.edge, undefined], [e.flatLeft, COL.flat, [6, 5]], [e.flatRight, COL.flat, [6, 5]]] as [number | null, string, [number, number] | undefined][]) {
    if (v !== null) cv.line(X(v), py0, X(v), py1, col, 3, dash);
  }
  // Trak CIR: NIR je rdeča, R zelena, G modra.
  for (const b of s.bins) {
    const x = X(b.o - BIN_M / 2), wpx = Math.max(1, X(b.o + BIN_M / 2) - x);
    const c = `#${[b.nir, b.r, b.g].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
    cv.rect(x, py1 + 6, wpx + 0.5, stripH - 6, c);
  }
  const lb = e.leftOccluded || e.rightOccluded ? "≥ " : "";
  const title = `${s.label} – asfalt ${e.width === null ? "ni določen" : `${lb}${fmtNum(e.width, 1)} m`}${e.flatWidth !== null ? `, ravnina ${fmtNum(e.flatWidth, 1)} m` : ""}${e.crossfallPct !== null ? `, nagib ${fmtNum(Math.abs(e.crossfallPct), 1)} %` : ""}`;
  cv.text(title, x0 + padL, y0 + 8, COL.text, 2);
  const land = s.roadLandWidth === null ? "cestno zemljišče: ni v prerezu" : `cestno zemljišče ${fmtNum(s.roadLandWidth, 1)} m (${s.roadLand.parcels.join(", ")})`;
  cv.text(land, x0 + padL, y0 + 32, COL.land, 2);
  cv.text(`← ${s.sideRight}`, px0, py1 + stripH + 40, COL.text, 2, "left");
  cv.text(`${s.sideLeft} →`, px1, py1 + stripH + 40, COL.text, 2, "right");
  cv.text("odmik od osi DRSI (m)", (px0 + px1) / 2, py1 + stripH + 40, COL.text, 2, "center");
  cv.text("m", px0 - 8, py0 - 28, COL.text, 2, "right");
}

export interface ChartResult {
  png: Buffer;
  width: number;
  height: number;
  metadata: Record<string, string>;
}

/** Graf prerezov (ena ali več plošč v mreži) s PNG metapodatki. */
export function renderProfileChart(r: ProfileResult, o: { invocation: string; columns?: number; title?: string; description?: string }): ChartResult {
  const n = r.sections.length;
  const cols = Math.max(1, Math.min(o.columns ?? (n === 1 ? 1 : 2), n));
  const rows = Math.ceil(n / cols);
  const pw = n === 1 ? 1600 : 900, ph = n === 1 ? 640 : 420;
  const headH = 110, footH = 70;
  const W = pw * cols, H = headH + ph * rows + footH;
  const cv = new Canvas(W, H, "#ffffff");
  const kmTxt = n === 1 ? `km ${fmtKm3(r.sections[0]!.km)}` : `km ${fmtKm3(r.sections[0]!.km)}–${fmtKm3(r.sections[n - 1]!.km)}`;
  const title = o.title ?? `Prečni profil ${r.kategorija}-${r.cesta}, odsek ${r.odsek} ${r.ime ?? ""}, ${kmTxt}`.replace(/\s+/g, " ");
  cv.text(title, 20, 14, COL.text, 3);
  cv.text(`LiDAR GURS CLSS ${r.sheets.map((s) => `${s.name} (${s.leto ?? "–"})`).join(", ")}: DMR 0,5 m (višine), POFI 0,16 m (trak CIR), NDMP (ovire); kataster GURS.`, 20, 54, "#424242", 2);
  const leg: [string, string][] = [["asfalt", COL.asphalt], ["vegetacija (NDVI ≥ 0,1)", COL.veg], ["drugo", COL.other], ["rob asfalta", COL.edge], ["rob ravnine", COL.flat], ["cestno zemljišče", COL.land], ["os DRSI", COL.axis]];
  let lx = 20;
  for (const [t, c] of leg) { cv.rect(lx, 84, 22, 12, c); cv.text(t, lx + 28, 80, COL.text, 2); lx += 28 + Canvas.textWidth(t, 2) + 26; }
  r.sections.forEach((s, i) => drawPanel(cv, s, r.halfWidthM, (i % cols) * pw, headH + Math.floor(i / cols) * ph, pw, ph));
  cv.text("Višine relativno na os DRSI, navpično povečano. Informativno; rob asfalta ±0,3–0,5 m; uradne mere da geodetski posnetek. Lastni izračun VO (eprostor-mcp, profil).", 20, H - footH + 14, "#424242", 2);
  cv.text(r.requirement, 20, H - footH + 40, "#424242", 2);
  const metadata: Record<string, string> = {
    Title: title,
    Description: o.description ?? `Graf ${n} prečnih prerezov ±${r.halfWidthM} m: višine DMR, trak CIR (POFI), zaznana robova asfalta in ravnine ter cestno zemljišče iz katastra; informativno.`,
    Source: r.sources.join("\n"),
    Software: SOFTWARE,
    Comment: [`klic: ${o.invocation}`, `slika: ${W}×${H} px`, ...Object.entries(profileExtra(r)).filter(([k]) => k !== "viri LiDAR in kataster").map(([k, v]) => `${k}: ${v}`)].join("\n"),
    "Creation Time": isoLocalTime(),
    Copyright: COPYRIGHT,
  };
  return { png: writePngText(cv.toBuffer(), metadata), width: W, height: H, metadata };
}
