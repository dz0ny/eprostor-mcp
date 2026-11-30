/**
 * Zamaknjeno križišče: zamik stranskih cest vzdolž glavne osi.
 * Vir so osi GJI (GURS CESTE_L).
 */
import type { EprostorClient } from "./client";
import { renderMap, type Annotation, type Bbox, type MapResult } from "./map";
import { CATEGORY_LABELS, categoryLabel, managerLabel, pathLength, projectPointToPath, pointAlongPath, repairMojibake, type Path, type Pt } from "./roads";
import { EprostorError } from "./types";

export const DEFAULT_JUNCTION_RADIUS_M = 60;
export const PRIMARY_BAND: [number, number] = [12, 45];
export const SENSITIVITY_BANDS: [number, number][] = [[8, 30], [20, 60]];
/** Konec stranske osi je priključen, če je največ 1 m od glavne osi. */
export const ATTACH_TOL_M = 1;
const MAIN_LOCAL_M = 40;
const SAMPLE_STEP_M = 0.5;

export const JUNCTION_NOTE =
  "Vrednost je izračunana iz generaliziranih osi GJI (GURS, CESTE_L), ne iz robov vozišča. " +
  "Dejanski zamik med robovi priključkov mora izmeriti projektant oz. geodet.";

export interface GjiLine {
  id: string;
  props: Record<string, unknown>;
  path: Path;
}

export interface RoadInfo {
  ids: string[];
  kategorijaKoda: number | null;
  kategorija: string;
  /** Kratica kategorije, npr. »R1«, »JP«. */
  kratica: string;
  stevilka: string | null;
  ime: string | null;
  upravljavecMaticna: string | null;
  upravljavec: string | null;
}

export interface SideFit {
  band: [number, number];
  samples: number;
  /** Težišče vzorcev in smer premice (enotski vektor, stran od glavne osi). */
  point: Pt;
  dir: Pt;
  rmsM: number;
  /** Projekcija prvega in zadnjega vzorca na premico. */
  fitStart: Pt;
  fitEnd: Pt;
  intersection: Pt;
  /** Razdalja presečišča vzdolž glavne osi (m od začetka lomljenke). */
  alongM: number;
  angleDeg: number;
  side: "levo" | "desno";
}

export interface SideRoad extends RoadInfo {
  /** Konec osi na glavni cesti. */
  attach: Pt;
  /** Os, usmerjena od glavne ceste navzven. */
  path: Path;
  fit: SideFit;
  fits: SideFit[];
}

export interface BandResult {
  band: [number, number];
  offsetM: number | null;
  intersections: Pt[];
}

export interface JunctionGeometry {
  node: Pt;
  /** GJI ima obe stranski osi v isti točki (generalizacija). */
  singleNode: boolean;
  main: RoadInfo & { path: Path; nodeAlongM: number };
  sides: SideRoad[];
  /** Indeksa stranskih cest v `sides`, med katerima je zamik. */
  pair: [number, number];
  offsetM: number;
  offsetMinM: number;
  offsetMaxM: number;
  /** Zračna razdalja med presečiščema (pas 12–45 m). */
  euclidM: number;
  bands: BandResult[];
  warnings: string[];
}

// ------------------------------------------------------------------ vektorji

const sub = (a: Pt, b: Pt): Pt => ({ e: a.e - b.e, n: a.n - b.n });
const dot = (a: Pt, b: Pt) => a.e * b.e + a.n * b.n;
const cross = (a: Pt, b: Pt) => a.e * b.n - a.n * b.e;
const dist = (a: Pt, b: Pt) => Math.hypot(a.e - b.e, a.n - b.n);
const unit = (a: Pt): Pt => { const L = Math.hypot(a.e, a.n) || 1; return { e: a.e / L, n: a.n / L }; };
const pt = (c: number[]): Pt => ({ e: c[0]!, n: c[1]! });
const arr = (p: Pt): number[] => [r2(p.e), r2(p.n)];

function r1(x: number): number { return Math.round(x * 10) / 10; }
function r2(x: number): number { return Math.round(x * 100) / 100; }
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

// ------------------------------------------------------------------ geometrija

/** Del lomljenke med razdaljama a0 in a1 vzdolž nje. */
export function subPath(path: Path, a0: number, a1: number): Path {
  const L = pathLength(path);
  const s = Math.max(0, Math.min(a0, a1)), t = Math.min(L, Math.max(a0, a1));
  const out: Path = [arr(pointAlongPath(path, s))];
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    acc += dist(pt(path[i - 1]!), pt(path[i]!));
    if (acc > s && acc < t) out.push([path[i]![0]!, path[i]![1]!]);
  }
  out.push(arr(pointAlongPath(path, t)));
  return out;
}

/** Enotska smer lomljenke pri razdalji along. */
export function tangentAt(path: Path, along: number): Pt {
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const a = pt(path[i - 1]!), b = pt(path[i]!);
    const L = dist(a, b);
    if (L > 0 && (acc + L >= along || i === path.length - 1)) return unit(sub(b, a));
    acc += L;
  }
  return { e: 1, n: 0 };
}

/** Vzorci osi na 0,5 m v pasu [d0, d1] od izhodišča. Ob prvem izhodu iz pasu se ustavi. */
export function bandSamples(path: Path, origin: Pt, d0: number, d1: number, step = SAMPLE_STEP_M): Pt[] {
  const L = pathLength(path);
  const out: Pt[] = [];
  for (let a = 0; a <= L; a += step) {
    const p = pointAlongPath(path, a);
    const d = dist(p, origin);
    if (d > d1) { if (out.length) break; continue; }
    if (d >= d0) out.push(p);
  }
  return out;
}

/** Premica po metodi najmanjših pravokotnih kvadratov (PCA): težišče, smer, RMS. */
export function fitLine(points: Pt[]): { point: Pt; dir: Pt; rmsM: number } {
  if (points.length < 2) throw new EprostorError("Premice ni mogoče določiti iz manj kot 2 točk.");
  const m = { e: points.reduce((s, p) => s + p.e, 0) / points.length, n: points.reduce((s, p) => s + p.n, 0) / points.length };
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of points) { const d = sub(p, m); sxx += d.e * d.e; sxy += d.e * d.n; syy += d.n * d.n; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dir = { e: Math.cos(th), n: Math.sin(th) };
  const rms = Math.sqrt(points.reduce((s, p) => s + cross(dir, sub(p, m)) ** 2, 0) / points.length);
  return { point: m, dir, rmsM: rms };
}

/** Presečišče premice P + t·d z lomljenko, najbližje točki ref, ali null. */
export function intersectLinePath(P: Pt, d: Pt, path: Path, ref: Pt): Pt | null {
  let best: Pt | null = null;
  for (let i = 1; i < path.length; i++) {
    const A = pt(path[i - 1]!), B = pt(path[i]!);
    const s = sub(B, A);
    const den = cross(d, s);
    if (Math.abs(den) < 1e-12) continue;
    const u = cross(d, sub(A, P)) / -den;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    const X = { e: A.e + u * s.e, n: A.n + u * s.n };
    if (!best || dist(X, ref) < dist(best, ref)) best = X;
  }
  return best;
}

function intersectLines(P: Pt, d: Pt, Q: Pt, f: Pt): Pt | null {
  const den = cross(d, f);
  if (Math.abs(den) < 1e-12) return null;
  const t = cross(sub(Q, P), f) / den;
  return { e: P.e + t * d.e, n: P.n + t * d.n };
}

// ------------------------------------------------------------------ ceste iz GJI

/** Zapisi GeoJSON iz GetFeatureInfo → lomljenke. MultiLineString se razdeli. */
export function gjiLines(features: { id?: string; geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> }[]): GjiLine[] {
  const out: GjiLine[] = [];
  for (const f of features) {
    const p = f.properties ?? {};
    const id = String(p.ID ?? f.id ?? out.length);
    const g = f.geometry;
    if (g?.type === "LineString") out.push({ id, props: p, path: g.coordinates as Path });
    else if (g?.type === "MultiLineString") for (const part of g.coordinates as Path[]) out.push({ id, props: p, path: part });
  }
  return out.filter((l) => l.path.length >= 2);
}

function roadInfo(lines: GjiLine[]): RoadInfo {
  const p = lines[0]!.props;
  const code = num(p.ATR1);
  const ime = str(p.OPIS);
  const label = code !== null ? CATEGORY_LABELS[code] : undefined;
  return {
    ids: [...new Set(lines.map((l) => l.id))],
    kategorijaKoda: code,
    kategorija: categoryLabel(code),
    kratica: label ? label.split(" ")[0]! : code !== null ? `kat. ${code}` : "cesta",
    stevilka: str(p.ATR4),
    ime: ime ? repairMojibake(ime) : null,
    upravljavecMaticna: str(p.MAT_ST),
    upravljavec: managerLabel(str(p.MAT_ST)),
  };
}

const near1 = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= ATTACH_TOL_M;

/** Združi kose iste ceste v verige. Pri znanem ATR3 je smer verige smer stacionaže. */
export function chainPieces(lines: GjiLine[]): { path: Path; lines: GjiLine[] }[] {
  const pieces = lines.map((l) => ({ path: l.path.map((c) => [c[0]!, c[1]!]), lines: [l], atr3: num(l.props.ATR3) }));
  if (pieces.every((p) => p.atr3 !== null)) pieces.sort((a, b) => a.atr3! - b.atr3!);
  const chains: { path: Path; lines: GjiLine[] }[] = [];
  while (pieces.length) {
    const cur = pieces.shift()!;
    for (let found = true; found; ) {
      found = false;
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i]!.path;
        const s = cur.path[0]!, e = cur.path[cur.path.length - 1]!;
        if (near1(e, p[0]!)) cur.path.push(...p.slice(1));
        else if (near1(e, p[p.length - 1]!)) cur.path.push(...[...p].reverse().slice(1));
        else if (near1(s, p[p.length - 1]!)) cur.path.unshift(...p.slice(0, -1));
        else if (near1(s, p[0]!)) cur.path.unshift(...[...p].reverse().slice(0, -1));
        else continue;
        cur.lines.push(...pieces[i]!.lines);
        pieces.splice(i, 1);
        found = true;
        break;
      }
    }
    chains.push({ path: cur.path, lines: cur.lines });
  }
  return chains;
}

const groupKey = (l: GjiLine) => `${num(l.props.ATR1) ?? ""}|${str(l.props.ATR4) ?? ""}|${repairMojibake(str(l.props.OPIS) ?? "").toLowerCase()}`;
const isState = (code: number | null) => code !== null && code >= 1 && code <= 8;

function fitSide(path: Path, attach: Pt, band: [number, number], main: Path, mainLocal: Path): SideFit | null {
  const samples = bandSamples(path, attach, band[0], band[1]);
  if (samples.length < 2 || dist(samples[0]!, samples[samples.length - 1]!) < 3) return null;
  const f = fitLine(samples);
  let dir = f.dir;
  if (dot(dir, sub(f.point, attach)) < 0) dir = { e: -dir.e, n: -dir.n };
  let X = intersectLinePath(f.point, dir, mainLocal, attach);
  if (!X) {
    const m = fitLine(bandSamples(mainLocal, pt(mainLocal[0]!), 0, Infinity, 1));
    X = intersectLines(f.point, dir, m.point, m.dir);
  }
  if (!X) return null;
  const proj = (p: Pt) => { const t = dot(sub(p, f.point), dir); return { e: f.point.e + t * dir.e, n: f.point.n + t * dir.n }; };
  const alongM = projectPointToPath(X, main).alongM;
  const t = tangentAt(main, alongM);
  return {
    band,
    samples: samples.length,
    point: { e: r2(f.point.e), n: r2(f.point.n) },
    dir: { e: Math.round(dir.e * 1e4) / 1e4, n: Math.round(dir.n * 1e4) / 1e4 },
    rmsM: r2(f.rmsM),
    fitStart: pt(arr(proj(samples[0]!))),
    fitEnd: pt(arr(proj(samples[samples.length - 1]!))),
    intersection: { e: r2(X.e), n: r2(X.n) },
    alongM: r2(alongM),
    angleDeg: r1((Math.acos(Math.min(1, Math.abs(dot(dir, t)))) * 180) / Math.PI),
    side: cross(t, sub(f.point, X)) > 0 ? "levo" : "desno",
  };
}

/** Analiza zamaknjenega križišča iz osi GJI okoli točke near. Čista funkcija, brez omrežja. */
export function analyzeJunction(all: GjiLine[], near: Pt, o: { radiusM?: number } = {}): JunctionGeometry {
  const radius = o.radiusM ?? DEFAULT_JUNCTION_RADIUS_M;
  const lines = all.filter((l) => { const v = num(l.props.SIF_VRSTE); return v === null || v === 1101; });
  const groups = new Map<string, GjiLine[]>();
  for (const l of lines) groups.set(groupKey(l), [...(groups.get(groupKey(l)) ?? []), l]);

  // Glavna cesta: najprej državna (ATR1 1–8), nato nižja koda, nato bližina.
  const chains = [...groups.entries()].flatMap(([key, ls]) => chainPieces(ls).map((c) => ({ key, ...c, d: projectPointToPath(near, c.path).distanceM })));
  const cands = chains.filter((c) => c.d <= radius).sort((a, b) => {
    const ca = num(a.lines[0]!.props.ATR1), cb = num(b.lines[0]!.props.ATR1);
    return Number(isState(cb)) - Number(isState(ca)) || (ca ?? 99) - (cb ?? 99) || a.d - b.d;
  });
  // Glavna cesta mora imeti vsaj dve priključeni stranski cesti. Sicer poskusi naslednjo.
  for (const main of cands) {
    const sidesRaw: { lines: GjiLine[]; path: Path; attach: Pt }[] = [];
    for (const c of chains) {
      if (c === main || c.key === main.key) continue;
      const ends = [c.path[0]!, c.path[c.path.length - 1]!].map((e, i) => ({ i, p: pt(e), dMain: projectPointToPath(pt(e), main.path).distanceM }))
        .filter((x) => x.dMain <= ATTACH_TOL_M && dist(x.p, near) <= radius)
        .sort((a, b) => dist(a.p, near) - dist(b.p, near));
      const e = ends[0];
      if (!e || pathLength(c.path) < 8) continue;
      sidesRaw.push({ lines: c.lines, path: e.i === 0 ? c.path : [...c.path].reverse(), attach: e.p });
    }
    if (sidesRaw.length < 2) continue;

    const mainAlongs = sidesRaw.map((s) => projectPointToPath(s.attach, main.path).alongM);
    const nodeAlong0 = mainAlongs.reduce((a, b) => a + b, 0) / mainAlongs.length;
    const mainLocal = subPath(main.path, nodeAlong0 - MAIN_LOCAL_M, nodeAlong0 + MAIN_LOCAL_M);
    const warnings: string[] = [];
    const sides: SideRoad[] = [];
    for (const s of sidesRaw) {
      const fits = [PRIMARY_BAND, ...SENSITIVITY_BANDS].map((b) => fitSide(s.path, s.attach, b, main.path, mainLocal));
      if (!fits[0]) { warnings.push(`Stranska cesta ${roadInfo(s.lines).stevilka ?? "?"}: v pasu ${PRIMARY_BAND.join("–")} m ni dovolj osi za premico.`); continue; }
      sides.push({ ...roadInfo(s.lines), attach: { e: r2(s.attach.e), n: r2(s.attach.n) }, path: s.path, fit: fits[0], fits: fits.filter((f): f is SideFit => !!f) });
    }
    if (sides.length < 2) continue;

    // Par: ena cesta levo in ena desno z najmanjšim zamikom. Sicer prvi dve.
    let pair: [number, number] = [0, 1];
    let bestOff = Infinity, opposite = false;
    for (let i = 0; i < sides.length; i++) for (let j = i + 1; j < sides.length; j++) {
      const opp = sides[i]!.fit.side !== sides[j]!.fit.side;
      const off = Math.abs(sides[i]!.fit.alongM - sides[j]!.fit.alongM);
      if ((opp && !opposite) || (opp === opposite && off < bestOff)) { pair = [i, j]; bestOff = off; opposite = opp; }
    }
    if (!opposite) warnings.push("Stranski cesti nista na nasprotnih straneh glavne ceste – to ni klasično zamaknjeno križišče.");
    const A = sides[pair[0]]!, B = sides[pair[1]]!;
    const bands: BandResult[] = [PRIMARY_BAND, ...SENSITIVITY_BANDS].map((band) => {
      const fa = A.fits.find((f) => f.band === band), fb = B.fits.find((f) => f.band === band);
      return { band, offsetM: fa && fb ? r1(Math.abs(fa.alongM - fb.alongM)) : null, intersections: fa && fb ? [fa.intersection, fb.intersection] : [] };
    });
    const offs = bands.map((b) => b.offsetM).filter((x): x is number => x !== null);
    const singleNode = dist(A.attach, B.attach) <= ATTACH_TOL_M;
    const nodeAlong = (projectPointToPath(A.attach, main.path).alongM + projectPointToPath(B.attach, main.path).alongM) / 2;
    const node = pointAlongPath(main.path, nodeAlong);
    return {
      node: { e: r2(node.e), n: r2(node.n) },
      singleNode,
      main: { ...roadInfo(main.lines), path: main.path, nodeAlongM: r2(nodeAlong) },
      sides,
      pair,
      offsetM: bands[0]!.offsetM!,
      offsetMinM: Math.min(...offs),
      offsetMaxM: Math.max(...offs),
      euclidM: r1(dist(A.fit.intersection, B.fit.intersection)),
      bands,
      warnings,
    };
  }
  throw new EprostorError(
    `V polmeru ${radius} m ni glavne ceste z vsaj dvema priključenima stranskima cestama (GJI CESTE_L).`,
    "Podaj točko bliže križišču ali povečaj radius_m.",
  );
}

// ------------------------------------------------------------------ rezultat z omrežjem

export interface JunctionStation {
  kategorija: string;
  cesta: string;
  odsek: string;
  ime: string | null;
  nodeKm: number;
  intersectionsKm: number[];
}

export interface JunctionResult extends JunctionGeometry {
  input: Pt;
  label: string | null;
  radiusM: number;
  /** Stacionaža iz ARSO sloja 63 (DRSI), če je glavna cesta državna. */
  station: JunctionStation | null;
  /** ATR3 kosa glavne ceste, ki se začne v vozlišču (stacionaža GJI, m). */
  gjiStacNodeM: number | null;
  mainLabel: string;
  sideLabels: string[];
  sourceUrl: string;
  note: string;
}

/** Oznaka stranske ceste, npr. »JP 729211 Blažev žleb–Farjevka«. */
export function sideLabel(s: RoadInfo): string {
  return [s.kratica, s.stevilka, s.ime?.replace(/\s*-\s*/g, "–")].filter(Boolean).join(" ");
}

/** Razpon zamika, zaokrožen na m, npr. "11–15". */
export function offsetRange(j: { offsetMinM: number; offsetMaxM: number }): string {
  const a = Math.round(j.offsetMinM), b = Math.round(j.offsetMaxM);
  return a === b ? `${a}` : `${a}–${b}`;
}

export function fmtKm2(km: number): string {
  return km.toFixed(2).replace(".", ",");
}

// ------------------------------------------------------------------ slika

/** Del lomljenke znotraj pravokotnika (prvi neprekinjen kos od začetka). */
export function clipToBbox(path: Path, b: Bbox): Path {
  const inside = (p: number[]) => p[0]! >= b[0] && p[0]! <= b[2] && p[1]! >= b[1] && p[1]! <= b[3];
  const L = pathLength(path);
  let a0 = -1, a1 = -1;
  for (let a = 0; a <= L; a += 1) {
    if (inside(arr(pointAlongPath(path, a)))) { if (a0 < 0) a0 = a; a1 = a; }
    else if (a0 >= 0) break;
  }
  return a0 < 0 ? [] : subPath(path, a0, Math.min(L, a1 + 1));
}

/** Zasuk napisa v stopinjah (v smeri urinega kazalca) vzdolž smeri d. Napis ni na glavo. */
export function textRotation(d: Pt): number {
  let deg = (-Math.atan2(d.n, d.e) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  if (deg < -90) deg += 180;
  return r1(deg) + 0;
}

/** Anotacije za sliko križišča: osi, podaljški, presečišči, kotirna črta in km vozlišča. */
export function junctionAnnotations(j: JunctionResult, bbox: Bbox, widthPx: number): Annotation[] {
  const mpp = (bbox[2] - bbox[0]) / widthPx;
  const out: Annotation[] = [];
  const A = j.sides[j.pair[0]]!, B = j.sides[j.pair[1]]!;
  const t = tangentAt(j.main.path, j.main.nodeAlongM);
  const left = { e: -t.n, n: t.e };
  const off = (p: Pt, v: Pt, m: number): Pt => ({ e: p.e + v.e * m, n: p.n + v.n * m });
  const mainClip = clipToBbox(j.main.path, bbox);
  if (mainClip.length >= 2) out.push({ type: "line", coords: mainClip, color: "#ffdd00", width: 6 });
  for (const s of [A, B]) {
    const c = clipToBbox(s.path, bbox);
    if (c.length >= 2) out.push({ type: "line", coords: c, color: "#ffffff", width: 4 });
  }
  for (const s of [A, B]) out.push({ type: "line", coords: [arr(s.fit.fitEnd), arr(s.fit.intersection)], color: "#ffffff", width: 2, dash: [10, 6] });

  // Kotirna črta je vzporedna z osjo, 8 m (vsaj 30 px) od nje, na strani ceste B.
  const gap = Math.max(8, 30 * mpp);
  const ia = A.fit.intersection, ib = B.fit.intersection;
  const sign = B.fit.side === "levo" ? 1 : -1;
  const nrm = { e: left.e * sign, n: left.n * sign };
  const da = off(ia, nrm, gap), db = off(ib, nrm, gap);
  out.push({ type: "line", coords: [arr(off(ia, nrm, 8 * mpp)), arr(off(da, nrm, 10 * mpp))], color: "#ff3b30", width: 2 });
  out.push({ type: "line", coords: [arr(off(ib, nrm, 8 * mpp)), arr(off(db, nrm, 10 * mpp))], color: "#ff3b30", width: 2 });
  out.push({ type: "line", coords: [arr(da), arr(db)], color: "#ff3b30", width: 4 });
  const mid = { e: (da.e + db.e) / 2, n: (da.n + db.n) / 2 };
  // Napisa sta v praznem kvadrantu: na strani osi brez stranske ceste.
  const away = (s: SideRoad) => (dot(sub(pointAlongPath(s.path, 30), s.attach), t) >= 0 ? -1 : 1);
  const zl = off(off(mid, nrm, 40 * mpp), t, away(B) * 130 * mpp);
  out.push({ type: "line", coords: [arr(mid), arr(off(zl, t, -away(B) * 80 * mpp))], color: "#ff3b30", width: 2 });
  out.push({ type: "point", coords: [arr(zl)], size: 0, label: `zamik ≈ ${offsetRange(j)} m`, labelSize: 26, rotation: textRotation(t) });

  for (const s of [A, B]) out.push({ type: "point", coords: [arr(s.fit.intersection)], color: "#ff3b30", size: 16 });

  // Napis glavne osi je stran od vozlišča. Napisa stranskih osi sta pri ~45 m.
  const along = j.main.nodeAlongM + (bbox[2] - bbox[0]) * 0.28 * (t.e >= 0 ? 1 : -1);
  const mp = pointAlongPath(j.main.path, along);
  out.push({ type: "point", coords: [arr(off(mp, left, 26 * mpp))], size: 0, label: j.mainLabel, labelSize: 24, labelColor: "#ffdd00", rotation: textRotation(tangentAt(j.main.path, along)) });
  j.sides.forEach((s, i) => {
    if (s !== A && s !== B) return;
    // Napis se začne ~20 m od vozlišča in ostane znotraj slike.
    const half = j.sideLabels[i]!.length * 0.31 * 22 * mpp;
    const L = Math.max(20, Math.min(20 + half, pathLength(clipToBbox(s.path, bbox)) - half - 5));
    const p = pointAlongPath(s.path, L);
    const d = tangentAt(s.path, L);
    // Napis je na strani, kjer ni napisa zamika oz. km.
    let n = { e: -d.n, n: d.e };
    if (dot(n, t) * away(s) > 0) n = { e: -n.e, n: -n.n };
    out.push({ type: "point", coords: [arr(off(p, n, 22 * mpp))], size: 0, label: j.sideLabels[i]!, labelSize: 22, rotation: textRotation(d) });
  });
  if (j.station) {
    out.push({ type: "point", coords: [arr(j.node)], color: "#ffdd00", size: 10, width: 2 });
    const kl = off(off(j.node, nrm, -42 * mpp), t, away(A) * 80 * mpp);
    out.unshift({ type: "line", coords: [arr(j.node), arr(off(kl, t, -away(A) * 40 * mpp))], color: "#ffdd00", width: 2 });
    out.push({ type: "point", coords: [arr(kl)], size: 0, label: `km ${fmtKm2(j.station.nodeKm)}`, labelSize: 24, labelColor: "#ffdd00" });
  }
  // Opomba v spodnjem levem kotu.
  const noteTxt = "Osi: GURS GJI (generalizirano) · zamik informativen – izmeri projektant/geodet";
  out.push({ type: "point", coords: [[r2(bbox[0] + (noteTxt.length * 5.6 + 16) * mpp), r2(bbox[1] + 22 * mpp)]], size: 0, label: noteTxt, labelSize: 18 });
  return out;
}

export interface JunctionRenderOptions {
  bbox?: Bbox;
  width?: number;
  invocation: string;
  annotations?: Annotation[];
  title?: string;
  description?: string;
}

/** Privzeti obseg slike: 200 × 120 m okoli vozlišča. */
export function junctionBbox(j: { node: Pt }): Bbox {
  return [r2(j.node.e - 100), r2(j.node.n - 60), r2(j.node.e + 100), r2(j.node.n + 60)];
}

/** Vrstice z izračunanimi vrednostmi za metapodatke. */
export function junctionExtra(j: JunctionResult): Record<string, string> {
  const A = j.sides[j.pair[0]]!, B = j.sides[j.pair[1]]!;
  return {
    "zamik (os GJI)": `${j.offsetM} m (pas ${PRIMARY_BAND.join("–")} m); občutljivost ${j.bands.map((b) => `${b.band.join("–")} m: ${b.offsetM ?? "–"} m`).join(", ")}; razpon ${j.offsetMinM}–${j.offsetMaxM} m`,
    "presečišči (EPSG:3794)": `${sideLabel(A)}: ${A.fit.intersection.e}, ${A.fit.intersection.n}; ${sideLabel(B)}: ${B.fit.intersection.e}, ${B.fit.intersection.n}`,
    "vozlišče GJI": `${j.node.e}, ${j.node.n}${j.singleNode ? " (obe stranski cesti v isti točki – generalizacija GJI)" : ""}`,
    stacionaža: j.station
      ? `${j.station.kategorija} ${j.station.cesta}/${j.station.odsek}: vozlišče km ${j.station.nodeKm.toFixed(3)}, presečišči km ${j.station.intersectionsKm.map((k) => k.toFixed(3)).join(" in ")} (ARSO sloj 63)${j.gjiStacNodeM !== null ? `; GJI ATR3 ${j.gjiStacNodeM} m` : ""}`
      : j.gjiStacNodeM !== null ? `GJI ATR3 ${j.gjiStacNodeM} m` : "ni državna cesta",
    "koti stranskih cest": `${sideLabel(A)} ${A.fit.angleDeg}° (${A.fit.side}), ${sideLabel(B)} ${B.fit.angleDeg}° (${B.fit.side})`,
    opomba: JUNCTION_NOTE,
  };
}

/** Slika križišča: DOF, kataster brez stavb in poudarka, osi in kotirna črta. */
export async function renderJunctionMap(client: EprostorClient, j: JunctionResult, o: JunctionRenderOptions): Promise<MapResult> {
  const bbox = o.bbox ?? junctionBbox(j);
  const width = Math.max(100, Math.min(o.width ?? 1200, 2000));
  const anns = o.annotations ?? junctionAnnotations(j, bbox, width);
  return renderMap(client, {
    extent: { bbox },
    width,
    basemap: "dof",
    cadastre: true,
    labels: true,
    buildings: false,
    highlight: [],
    annotations: anns,
    annotationSource: `GURS GJI CESTE_L (ID ${[...j.main.ids, ...j.sides.flatMap((s) => s.ids)].join(", ")}; ${j.sourceUrl}), stacionaža ARSO sloj 63 (DRSI)`,
    provenance: {
      invocation: o.invocation,
      title: o.title ?? `Zamaknjeno križišče ${j.mainLabel}${j.station ? `, km ${fmtKm2(j.station.nodeKm)}` : ""}`,
      description:
        o.description ??
        `Ortofoto s katastrom (GURS) in osmi cest iz GJI: glavna cesta ${j.mainLabel} ter ${j.sideLabels.filter((_, i) => j.pair.includes(i)).join(" in ")}, s presečiščema premic stranskih osi in zamikom ≈ ${offsetRange(j)} m vzdolž glavne osi (informativno, iz generaliziranih osi GJI).`,
      extra: junctionExtra(j),
    },
  });
}
