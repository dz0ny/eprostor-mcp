// Vodovarstvena območja (VVO) za parcelo, KO, točko ali obseg.
// Viri po vrsti: DRSV GeoHub Varstvo_voda (5361–5364), nato ARSO: AO_UWWTD_D96, NarcIS, KakovostPodzemnihVodaVVO.
// Če noben vir ne odgovori, orodje vrne posreden pokazatelj (sloj 40) in uradne vire. Con nikoli ne izmisli.
// Slika: DOF + kataster + sloj VVO, ko vir deluje. Vsaka slika ima metapodatke PNG.
import { ringsOfGeoJson, toD96, type Bbox4 } from "./arso";
import { ArsoCatalog, type AnyQueryOptions } from "./arsoCatalog";
import type { EprostorClient } from "./client";
import { expandBbox, renderMap, type ArsoServiceLayer, type Bbox, type MapResult } from "./map";
import { EprostorError, type ParcelRef } from "./types";

export type VvoNivo = "državni" | "občinski" | "arteški vodonosnik" | "vrelčni nivo";

export interface VvoSource {
  service: string;
  label: string;
  layers: { id: number; nivo: VvoNivo }[];
}

// Znani javni sloji VVO. GeoHub DRSV uporablja pregledovalnik PIS (tematika 118).
// GeoHub je 8. 10. 2026 deloval. Sloji ARSO so iz pregleda kataloga gis.arso.gov.si in so vračali 504.
export const VVO_SOURCES: VvoSource[] = [
  {
    service: "geohub:DRSV/Varstvo_voda/MapServer",
    label: "DRSV GeoHub Varstvo_voda (VVO po predpisu Vlade RS in po občinskih odlokih)",
    layers: [{ id: 5361, nivo: "državni" }, { id: 5362, nivo: "občinski" }, { id: 5363, nivo: "arteški vodonosnik" }, { id: 5364, nivo: "vrelčni nivo" }],
  },
  { service: "AO_UWWTD_D96/MapServer", label: "ARSO AO_UWWTD_D96 (lay_VODE_VVO_DRZ_NIVO, lay_VODE_VVO_OB_NIVO)", layers: [{ id: 53, nivo: "državni" }, { id: 54, nivo: "občinski" }] },
  { service: "Narcis/NarcIS_podporni_podatki/MapServer", label: "ARSO NarcIS (ARSO_PARTNERJI.vodovarstvena_obmocja_vlada/obcine_D96)", layers: [{ id: 63, nivo: "državni" }, { id: 64, nivo: "občinski" }] },
  { service: "KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer", label: "ARSO KakovostPodzemnihVodaVVO (D48/GK)", layers: [{ id: 0, nivo: "državni" }, { id: 1, nivo: "občinski" }] },
];

/** Polja VVO (enaka v vseh treh virih). */
export const VVO_FIELDS = ["VVO_ID", "ID_REG_VVO", "VVO_IME", "OBM_TIP", "REZIM_ID", "REZIM_IME", "KATEG_ID", "KATEG_IME", "SODRSV_ID", "SODRSV_IME", "VODOVARSTV", "OPOMBE", "DAT_ZAC", "VERZIJA"];

/** Imena slojev, ki verjetno vsebujejo VVO (za iskanje po katalogu). */
export const VVO_NAME_RE = /vvo|vodovar|varstven.*vod|zajet|črpal|crpal/i;

/** Razredi iz legende KakovostPodzemnihVodaVVO (deluje, ko podatki ne). */
export const VVO_LEGEND: Record<"državni" | "občinski", string[]> = {
  državni: ["I. varstveni režim", "I.A varstveni režim", "I.B varstveni režim", "II. varstveni režim", "II.A varstveni režim", "II.B varstveni režim", "III. varstveni režim", "III.A varstveni režim", "III.B varstveni režim", "Območje zajetja"],
  občinski: ["I. varstveni režim", "II. varstveni režim", "III. varstveni režim", "IV. varstveni režim", "Območje zajetja"],
};

/** Uradni viri, ko javni servisi ne odgovorijo. */
export const VVO_OFFICIAL_SOURCES = [
  "Uredbe Vlade RS o vodovarstvenih območjih (državni nivo) – Uradni list RS (https://www.uradni-list.si), pravni register PISRS (https://pisrs.si).",
  "Občinski odloki o varstvu vodnih virov (občinski nivo) – Uradni list RS / uradno glasilo občine; PISO občine (https://www.geoprostor.net/piso/).",
  "DRSV / MNVP – evidenca VVO (vir slojev ARSO); podatek pisno zahteva Občina pri DRSV.",
  "Ročni pregled: Atlas okolja (https://gis.arso.gov.si/atlasokolja/profile.aspx?id=Atlas_Okolja_AXL@Arso) → Sloji → Vode DRSV → VVO (državni / občinski nivo), orodje »Info«.",
];

export type VvoTarget =
  | { parcel: ParcelRef }
  | { ko: string | number }
  | { point: { x: number; y: number } }
  | { bbox: Bbox4 };

export interface ResolvedTarget {
  label: string;
  kind: "parcela" | "ko" | "tocka" | "obseg";
  bbox: Bbox4;
  /** Obroči poligona (parcela, KO, obseg). */
  polygon: number[][][] | null;
  point: { e: number; n: number } | null;
  parcelEid: string | null;
}

export interface VvoZone {
  nivo: VvoNivo;
  layerId: number;
  ime: string | null;
  vvoId: string | null;
  rezim: string | null;
  kategorija: string | null;
  obmTip: string | null;
  opombe: string | null;
  /** Oznaka območja/akta v evidenci DRSV (VODOVARSTV, npr. 4094). */
  oznaka: string | null;
  /** Začetek veljavnosti v evidenci (DAT_ZAC), YYYY-MM-DD. */
  datumZac: string | null;
  /** Vsi očiščeni atributi. */
  atributi: Record<string, string>;
  /** Presek s poligonom cilja v m² (vzorčenje na mreži). */
  presekM2: number | null;
  presekDelez: number | null;
}

export interface VvoAttempt {
  step: 1 | 2 | 3;
  service: string;
  layerId: number | null;
  what: string;
  ok: boolean;
  error: string | null;
  url: string | null;
  ms: number;
}

export interface VvoResult {
  target: Omit<ResolvedTarget, "polygon">;
  status: "najdeno" | "ni_vvo" | "ni_dosegljivo";
  source: VvoSource | null;
  zones: VvoZone[];
  attempts: VvoAttempt[];
  /** Sloji iz kataloga, ki po imenu ustrezajo VVO (korak 2). */
  candidates: { service: string; layerId: number; name: string }[];
  indicator: { aglomeracija: string; vvo: boolean }[] | null;
  legend: Record<"državni" | "občinski", string[]>;
  officialSources: string[];
  note: string;
}

export interface VvoOptions {
  /** Korak 2: preišči celoten katalog ARSO (~140 opisov servisov). */
  searchCatalog?: boolean;
  /** Največ virov v koraku 1 (privzeto vsi trije). */
  maxSources?: number;
  /** Časovna omejitev ene zahteve v ms (privzeto 60 s). */
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

// ------------------------------------------------------------------ cilj

export async function resolveTarget(client: EprostorClient, t: VvoTarget): Promise<ResolvedTarget> {
  if ("bbox" in t) {
    const [a, b, c, d] = t.bbox;
    if (!(c > a && d > b)) throw new EprostorError("bbox: maxE > minE in maxN > minN (EPSG:3794).");
    const ring = [[a, b], [c, b], [c, d], [a, d], [a, b]];
    return { label: `obseg E ${a}–${c}, N ${b}–${d}`, kind: "obseg", bbox: t.bbox, polygon: [ring], point: null, parcelEid: null };
  }
  if ("point" in t) {
    const p = toD96(t.point.x, t.point.y);
    return { label: `točka E ${p.e}, N ${p.n}`, kind: "tocka", bbox: [p.e, p.n, p.e, p.n], polygon: null, point: p, parcelEid: null };
  }
  if ("ko" in t) {
    const ko = await client.resolveKo(t.ko);
    const fc = await client.wfs("KATASTRSKE_OBCINE", { cql: `KO_ID=${ko.koId}`, propertyName: ["KO_ID", "NAZIV", "GEOM"], count: 1 });
    const f = fc.features[0];
    if (!f?.geometry) throw new EprostorError(`KO ${ko.koId} nima geometrije.`);
    const polygon = ringsOfGeoJson(f.geometry);
    return { label: `k. o. ${ko.koId} ${ko.naziv}`, kind: "ko", bbox: bboxOfRings(polygon), polygon, point: null, parcelEid: null };
  }
  const p = await client.getParcel(t.parcel);
  const polygon = ringsOfGeoJson(p.geometry);
  return { label: `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}`, kind: "parcela", bbox: bboxOfRings(polygon), polygon, point: null, parcelEid: p.eid };
}

export function bboxOfRings(rings: number[][][]): Bbox4 {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const r of rings) for (const [e, n] of r) {
    a = Math.min(a, e!); c = Math.max(c, e!); b = Math.min(b, n!); d = Math.max(d, n!);
  }
  if (!Number.isFinite(a)) throw new EprostorError("Geometrija brez koordinat.");
  return [r2(a), r2(b), r2(c), r2(d)];
}

// ------------------------------------------------------------------ geometrija

/** Točka v poligonu (pravilo sodo-liho čez vse obroče; luknje so izvzete). */
export function pointInRings(e: number, n: number, rings: number[][][]): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i]!, [xj, yj] = r[j]!;
      if (yi! > n !== yj! > n && e < ((xj! - xi!) * (n - yi!)) / (yj! - yi!) + xi!) inside = !inside;
    }
  }
  return inside;
}

/** Presek dveh poligonov v m² z vzorčenjem na mreži (največ ~maxSamples točk). Natančnost je ±1 celica. */
export function overlapArea(target: number[][][], zone: number[][][], maxSamples = 40_000): { m2: number; share: number } {
  const [a, b, c, d] = bboxOfRings(target);
  const step = Math.max(0.5, Math.sqrt(((c - a) * (d - b)) / maxSamples));
  let inT = 0, inBoth = 0;
  for (let n = b + step / 2; n < d; n += step) {
    for (let e = a + step / 2; e < c; e += step) {
      if (!pointInRings(e, n, target)) continue;
      inT++;
      if (pointInRings(e, n, zone)) inBoth++;
    }
  }
  return { m2: Math.round(inBoth * step * step), share: inT ? Math.round((inBoth / inT) * 1000) / 1000 : 0 };
}

function geometryOf(t: ResolvedTarget): Pick<AnyQueryOptions, "point" | "envelope" | "polygon"> {
  if (t.point) return { point: t.point };
  // Parcela: pravi poligon. KO in obseg: obseg (manj dela za strežnik); presek nato lokalno.
  if (t.kind === "parcela" && t.polygon) return { polygon: t.polygon };
  return { envelope: t.bbox };
}

function zoneOf(nivo: VvoNivo, layerId: number, a: Record<string, unknown>): VvoZone {
  const s = (k: string) => (a[k] === undefined || a[k] === null || String(a[k]).trim() === "" ? null : String(a[k]).trim());
  const atributi: Record<string, string> = {};
  for (const [k, v] of Object.entries(a)) if (v !== null && v !== undefined && String(v).trim() !== "") atributi[k] = String(v);
  return {
    nivo,
    layerId,
    ime: s("VVO_IME"),
    vvoId: s("VVO_ID") ?? s("ID_REG_VVO"),
    rezim: s("REZIM_IME") ?? s("REZIM_ID"),
    kategorija: s("KATEG_IME") ?? s("KATEG_ID"),
    obmTip: s("OBM_TIP"),
    opombe: s("OPOMBE"),
    oznaka: s("VODOVARSTV"),
    datumZac: epochDate(a.DAT_ZAC),
    atributi,
    presekM2: null,
    presekDelez: null,
  };
}

// ------------------------------------------------------------------ postopek

/** Postopek VVO: (1) znani viri, (2) iskanje po katalogu, (3) posreden pokazatelj, (4) uradni viri. */
export async function findVvo(client: EprostorClient, catalog: ArsoCatalog, t: VvoTarget, o: VvoOptions = {}): Promise<VvoResult> {
  const target = await resolveTarget(client, t);
  const attempts: VvoAttempt[] = [];
  const timeoutMs = o.timeoutMs;
  const tryStep = async <T>(step: 1 | 2 | 3, service: string, layerId: number | null, what: string, fn: () => Promise<T>): Promise<T | null> => {
    const t0 = Date.now();
    try {
      const r = await fn();
      attempts.push({ step, service, layerId, what, ok: true, error: null, url: null, ms: Date.now() - t0 });
      return r;
    } catch (e) {
      attempts.push({ step, service, layerId, what, ok: false, error: (e as Error).message, url: (e as { url?: string }).url ?? null, ms: Date.now() - t0 });
      return null;
    }
  };

  // Korak 1: znani viri. Najprej poceni preizkus (returnCountOnly) prvega vira, brez ponovnega poskusa.
  // Če ne uspe, preostali preizkusi tečejo hkrati (~50 s namesto 3 × 50 s). Poizvedbe sledijo vrstnemu redu.
  let source: VvoSource | null = null;
  const zones: VvoZone[] = [];
  const geo = geometryOf(target);
  const sources = VVO_SOURCES.slice(0, o.maxSources ?? VVO_SOURCES.length);
  const probe = async (src: VvoSource) => {
    const t0 = Date.now();
    try {
      await catalog.query(src.service, src.layers[0]!.id, { envelope: padBbox(target.bbox), returnCountOnly: true, retries: 0, timeoutMs });
      return { ok: true, error: null as string | null, url: null as string | null, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: (e as Error).message, url: (e as { url?: string }).url ?? null, ms: Date.now() - t0 };
    }
  };
  const first = sources.length ? [await probe(sources[0]!)] : [];
  const probes = first[0]?.ok ? first : [...first, ...(await Promise.all(sources.slice(1).map(probe)))];
  probes.forEach((pr, i) => attempts.push({ step: 1, service: sources[i]!.service, layerId: sources[i]!.layers[0]!.id, what: "preizkus (returnCountOnly, obseg cilja)", ...pr }));
  for (const [i, src] of sources.entries()) {
    if (!probes[i]?.ok) continue;
    let ok = true;
    for (const l of src.layers) {
      const wantGeom = !!target.polygon;
      const r = await tryStep(1, src.service, l.id, `poizvedba VVO (${l.nivo})`, () =>
        catalog.query(src.service, l.id, { ...geo, outFields: ["*"], returnGeometry: wantGeom, maxOffsetM: 2, limit: 200, timeoutMs }),
      );
      if (!r) { ok = false; break; }
      r.features.forEach((f, i) => {
        const z = zoneOf(l.nivo, l.id, f);
        const g = r.geometries?.[i] as Json | null | undefined;
        if (target.polygon && g && Array.isArray(g.rings)) {
          const ov = overlapArea(target.polygon, g.rings as number[][][]);
          z.presekM2 = ov.m2;
          z.presekDelez = ov.share;
          // Obseg (envelope) vrne tudi cone, ki sekajo le pravokotnik. Brez preseka s poligonom jih izpustimo.
          if (ov.m2 === 0) return;
        }
        zones.push(z);
      });
    }
    if (ok) { source = src; break; }
    zones.length = 0;
  }

  // Korak 2: iskanje po katalogu (le na zahtevo).
  const candidates: { service: string; layerId: number; name: string }[] = [];
  if (!source && o.searchCatalog) {
    const known = new Set(VVO_SOURCES.map((s) => s.service.replace(/\/MapServer$/, "")));
    const list = await tryStep(2, "katalog", null, "seznam servisov", () => catalog.listServices());
    for (const s of (list ?? []).filter((x) => x.type === "MapServer" || x.type === "FeatureServer")) {
      if (known.has(s.name)) continue;
      const info = await catalog.describeService(`${s.name}/${s.type}`).catch(() => null);
      for (const l of info?.layers ?? []) if (VVO_NAME_RE.test(l.name) && !l.subLayerIds.length) candidates.push({ service: `${s.name}/${s.type}`, layerId: l.id, name: l.name });
    }
    for (const c of candidates.slice(0, 3)) {
      await tryStep(2, c.service, c.layerId, `preizkus kandidata »${c.name}«`, () => catalog.query(c.service, c.layerId, { envelope: padBbox(target.bbox), returnCountOnly: true, retries: 0, timeoutMs }));
    }
  }

  // Korak 3: posreden pokazatelj – aglomeracije (Atlas okolja, sloj 40) z oznako VVO.
  // Lahek query (2 polji) namesto identify: identify za celo KO zahteva sliko ~6000 × 9000 px in poteče.
  const hits = await tryStep(3, "Atlasokolja_javni_D96/MapServer", 40, "aglomeracije z oznako VVO (posredno)", () =>
    catalog.query("Atlasokolja_javni_D96/MapServer", 40, { ...geo, outFields: ["AGLO_IME", "VVO"], limit: 50, retries: 0, timeoutMs: 30_000 }),
  );
  const indicator = hits ? hits.features.map((f) => ({ aglomeracija: String(f.AGLO_IME ?? "?"), vvo: Number(f.VVO) === 1 })) : null;

  const status: VvoResult["status"] = source ? (zones.length ? "najdeno" : "ni_vvo") : "ni_dosegljivo";
  const failed = attempts.filter((a) => a.step === 1 && !a.ok).map((a) => `${a.service} sloj ${a.layerId}: ${a.error}`);
  const note =
    status === "najdeno"
      ? `VVO iz vira ${source!.label}. Pravni akt (uredba ali odlok) preveri v uradnih virih.`
      : status === "ni_vvo"
        ? `Vir ${source!.label} je odgovoril: cilj ne seka nobenega VVO.`
        : `VVO niso dosegljiva prek javnih servisov ARSO (${failed.length ? failed.join(" | ") : "vir ni bil preizkušen"}). Con ne ugibamo; uradni viri so spodaj.`;
  const { polygon: _p, ...targetOut } = target;
  return { target: targetOut, status, source, zones, attempts, candidates, indicator, legend: VVO_LEGEND, officialSources: VVO_OFFICIAL_SOURCES, note };
}

/** ArcGIS datum (ms od 1970) → YYYY-MM-DD po času v Sloveniji. */
export function epochDate(v: unknown): string | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  return new Date(n).toLocaleDateString("sv-SE", { timeZone: "Europe/Ljubljana" });
}

/** Točka nima površine. Obseg razširimo za 1 m, da je envelope veljaven. */
function padBbox(b: Bbox4): Bbox4 {
  return b[2] > b[0] && b[3] > b[1] ? b : [b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1];
}

// ------------------------------------------------------------------ slika

export interface VvoMapOptions {
  width?: number;
  invocation: string;
  title?: string;
  description?: string;
}

/** Slika: DOF + kataster + sloj VVO (le če vir deluje). Brez vira se slika izriše brez VVO z opombo v metapodatkih. */
export async function renderVvoMap(client: EprostorClient, r: VvoResult, o: VvoMapOptions): Promise<MapResult & { vvoLayer: boolean }> {
  const t = r.target;
  const bbox: Bbox = t.kind === "tocka" ? expandBbox(t.bbox, 300) : t.kind === "parcela" ? expandBbox(t.bbox, 150) : expandBbox(t.bbox, 100);
  const large = bbox[2] - bbox[0] > 1500 || bbox[3] - bbox[1] > 1500;
  const arsoServices: ArsoServiceLayer[] = r.source ? [{ service: r.source.service, layers: r.source.layers.map((l) => l.id), label: `VVO (${r.source.label})` }] : [];
  const zoneTxt = r.zones.map((z) => `${z.nivo}: ${z.ime ?? "?"} – ${z.rezim ?? z.kategorija ?? "?"}`).join("; ");
  const base = {
    extent: { bbox },
    width: o.width ?? (large ? 1600 : 1200),
    basemap: "dof" as const,
    labels: !large,
    buildings: !large,
    highlight: t.parcelEid ? [t.parcelEid] : [],
  };
  const prov = (withVvo: boolean) => ({
    invocation: o.invocation,
    title: o.title ?? `Vodovarstvena območja – ${t.label}`,
    description:
      o.description ??
      (withVvo
        ? `VVO (${r.source!.label}) na ortofoto DOF5 s katastrom za ${t.label}.`
        : `Ortofoto DOF5 s katastrom za ${t.label}. Sloj VVO NI prikazan: javni servisi ARSO ne odgovarjajo.`),
    extra: {
      "VVO status": r.status,
      "VVO cone": zoneTxt || "brez",
      "VVO vir": r.source?.label ?? "ni dosegljiv",
      "VVO opomba": r.note,
    },
  });
  if (arsoServices.length) {
    try {
      return { ...(await renderMap(client, { ...base, arsoServices, provenance: prov(true) })), vvoLayer: true };
    } catch {
      // Izvoz VVO ni uspel. Slika brez VVO sledi spodaj.
    }
  }
  return { ...(await renderMap(client, { ...base, provenance: prov(false) })), vvoLayer: false };
}

function r2(x: number): number {
  return Math.round(x * 100) / 100;
}
