/**
 * Slika karte iz javnih WMS slojev (GURS, ARSO).
 * Vsak sloj zahtevamo v EPSG:3794 kot PNG. Sloje zložimo v čistem JS-ju (pngjs).
 */
import { PNG } from "pngjs";
import type { EprostorClient } from "./client";
import { looksLikeWgs84, wgs84ToD96 } from "./crs";
import { EprostorError, type GeoJsonGeometry, type ParcelRef } from "./types";

export type Bbox = [number, number, number, number]; // minE, minN, maxE, maxN

export type MapExtent =
  | { bbox: Bbox }
  | { parcel: ParcelRef; paddingM?: number }
  | { point: { x: number; y: number }; radiusM?: number };

export type Basemap = "dof" | "dtk50" | "none";
export type Overlay = "dejanska_raba" | "namenska_raba";

export interface ExtraWms {
  url: string;
  layers: string;
  styles?: string;
  version?: string;
  /** GeoServer FORMAT_OPTIONS=dpi:N – sorazmerno poveča napise in simbole (tisk). */
  dpi?: number;
  /** Prosojnost sloja 0–1 (privzeto 1). */
  opacity?: number;
  /** Ime sloja v sporočilih in metapodatkih (privzeto »WMS <layers> (<host>)«). */
  name?: string;
}

export interface MapOptions {
  extent: MapExtent;
  /** Širina v px (privzeto 1200, največ 2000). Višina sledi razmerju bbox-a. */
  width?: number;
  basemap?: Basemap;
  cadastre?: boolean;
  labels?: boolean;
  buildings?: boolean;
  overlays?: Overlay[];
  /** ID-ji slojev ARSO Atlas okolja (MapServer export). */
  arsoLayers?: number[];
  /** Poljubni servisi ARSO (MapServer/ImageServer export), npr. DOF_D96TM_2024, Lidar_hillshade_D96TM, AO_UWWTD_D96:53,54. */
  arsoServices?: ArsoServiceLayer[];
  extraWms?: ExtraWms[];
  /** Vse javne ceste iz zbirnega katastra GJI (GURS, CESTE_L). */
  roads?: boolean;
  /** EID-ji parcel za poudarek. Pri obsegu iz parcele je ta parcela poudarjena samodejno. */
  highlight?: string[];
  /** Risbe (osi, točke, mnogokotniki) v EPSG:3794; en prosojen sloj na vrhu (GeoServer inline SLD). */
  annotations?: Annotation[];
  /** Izvor geometrij anotacij za metapodatke, npr. »GURS GJI CESTE_L (ID 9255525, …)«. */
  annotationSource?: string;
  /** Izvor za metapodatke PNG: natančen klic (CLI ukaz ali ime orodja + JSON argumenti) in izračunane vrednosti. */
  provenance?: Provenance;
  /** Dodatni sloji (npr. parcele, pobarvane po razredih) nad katastrom in pod anotacijami; dobijo končni bbox in velikost slike. */
  extraLayers?: (b: Bbox, w: number, h: number) => LayerRequest[];
}

export interface Provenance {
  invocation: string;
  /** Dodatne vrstice za Comment (npr. zamik križišča, stacionaža). */
  extra?: Record<string, string>;
  /** Nadomesti samodejni Title / Description. */
  title?: string;
  description?: string;
}

/** Ena risba na karti. Koordinate v EPSG:3794 (E, N). */
export interface Annotation {
  type: "line" | "point" | "polygon";
  coords: number[][];
  label?: string;
  /** Barva črte / obrobe / točke (#rrggbb). */
  color?: string;
  /** Debelina črte v px (privzeto 3; točke: obroba 2). */
  width?: number;
  /** Črtkanje v px, npr. [10, 6]. */
  dash?: number[];
  /** Polnilo mnogokotnika ali točke (#rrggbb). */
  fill?: string;
  /** Prosojnost polnila mnogokotnika 0–1 (privzeto 0.25). */
  fillOpacity?: number;
  /** Velikost točke v px (privzeto 12; 0 = brez oznake, le napis). */
  size?: number;
  labelSize?: number;
  /** Barva napisa (privzeto bela s črnim robom). */
  labelColor?: string;
  /** Zasuk napisa točke v stopinjah (v smeri urinega kazalca). */
  rotation?: number;
  /** Zamik napisa točke v px [dx, dy]; pri črti dy = pravokotni zamik. */
  labelOffset?: number[];
  /** Sidro napisa točke [x, y] 0–1 (privzeto [0.5, 0.5]; [0, 0.5] = levo poravnano). */
  labelAnchor?: number[];
  /** Prelom napisa v več vrstic pri tej širini v px (GeoServer autoWrap). */
  wrap?: number;
  /** Barva obrobe napisa (privzeto kontrastna barvi napisa). */
  haloColor?: string;
  /** Debelina obrobe napisa v px (privzeto 3). */
  haloRadius?: number;
  /** Oblika točke (GeoServer WellKnownName); privzeto circle. */
  shape?: "circle" | "triangle" | "square" | "star" | "cross" | "x";
}

export interface MapResult {
  png: Buffer;
  bbox: Bbox;
  width: number;
  height: number;
  scaleMPerPx: number;
  layers: string[];
  /** Vsi dejansko zahtevani URL-ji slojev (spodaj → zgoraj). */
  requests: { name: string; url: string; method?: string }[];
  /** Metapodatki, vpisani v PNG (iTXt). */
  metadata: Record<string, string>;
}

/** Ena zahteva za sloj: ime za sporočila, URL in faktor prosojnosti. */
export interface LayerRequest {
  name: string;
  url: string;
  opacity: number;
  /** Telo POST (application/x-www-form-urlencoded), ko bi bil GET URL predolg. */
  postBody?: string;
  /** Enakovreden GET URL (za metapodatke), če gre zahteva prek POST. */
  sourceUrl?: string;
  /** Časovna omejitev zahteve v ms (težki servisi ARSO). */
  timeoutMs?: number;
}

const GURS = "https://ipi.eprostor.gov.si";
const GURS_PUB = "https://storitve.eprostor.gov.si";
const ARSO = "https://gis.arso.gov.si";
export const WMS_CADASTRE = `${GURS}/wms-si-gurs-g/wms/wms`;
export const WMS_LAND_USE = `${GURS}/wms-si-gurs-kn/wms/wms`;
export const WMS_PUBLIC = `${GURS_PUB}/ows-pub-wms/wms`;
export const ARSO_MAPSERVER = `${ARSO}/arcgis/rest/services/Atlasokolja_javni_D96/MapServer`;
export const ARSO_EXPORT = `${ARSO_MAPSERVER}/export`;
export const ARSO_REST = `${ARSO}/arcgis/rest/services`;
/** DRSV GeoHub (ArcGIS Server), npr. DRSV/Varstvo_voda – vir VVO v pregledovalniku PIS. Predpona »geohub:«. */
export const GEOHUB_REST = "https://geohub.gov.si/ags/rest/services";
/** Težki servisi ARSO: prehod vrne 504 po ~50 s, zato čakamo 60 s. */
export const ARSO_HEAVY_TIMEOUT_MS = 60_000;

/** En servis ARSO za sliko: pot (npr. "DOF_D96TM_2024", "AO_UWWTD_D96/MapServer") in po želji ID-ji slojev. */
export interface ArsoServiceLayer {
  service: string;
  layers?: number[];
  /** Ime za sporočila in metapodatke. */
  label?: string;
}

/** Normalizira pot servisa ARSO: "Mapa/Ime[/MapServer]" ali poln URL → { path, type, url } (segmenti URL-kodirani). */
export function arsoServiceUrl(service: string): { path: string; type: string; url: string } {
  let s = service.trim();
  if (!s) throw new EprostorError("Ime servisa ARSO je prazno.");
  let base = ARSO_REST, prefix = "";
  if (/^geohub:/i.test(s) || /^https?:\/\/geohub\.gov\.si\/ags\/rest\/services/i.test(s)) {
    base = GEOHUB_REST;
    prefix = "geohub:";
    s = s.replace(/^geohub:/i, "").replace(/^https?:\/\/geohub\.gov\.si\/ags\/rest\/services\/?/i, "");
  }
  s = s.replace(/^https?:\/\/gis\.arso\.gov\.si\/arcgis\/rest\/services\/?/i, "").replace(/\?.*$/, "").replace(/^\/+|\/+$/g, "");
  if (/^https?:/i.test(s)) throw new EprostorError(`Servis mora biti na gis.arso.gov.si ali geohub.gov.si/ags (dobil: ${service}).`);
  const parts = s.split("/").map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  let type = "MapServer";
  const last = parts[parts.length - 1]!;
  if (/^(MapServer|FeatureServer|ImageServer|GPServer|GeocodeServer|GeometryServer)$/.test(last)) { type = last; parts.pop(); }
  if (!parts.length || parts.some((x) => !x || x === ".." || x === ".")) throw new EprostorError(`Neveljavna pot servisa ARSO: "${service}".`);
  const path = prefix + parts.join("/");
  return { path, type, url: `${base}/${parts.map(encodeURIComponent).join("/")}/${type}` };
}

/** Zahteva export (MapServer: export, ImageServer: exportImage) za poljuben servis ARSO v EPSG:3794. */
export function arsoServiceExportRequest(x: ArsoServiceLayer, b: Bbox, w: number, h: number): LayerRequest {
  const { path, type, url } = arsoServiceUrl(x.service);
  if (type !== "MapServer" && type !== "ImageServer") throw new EprostorError(`Servis ${path} (${type}) ne podpira izvoza slike.`);
  const u = new URL(`${url}/${type === "ImageServer" ? "exportImage" : "export"}`);
  const s = u.searchParams;
  s.set("bbox", b.join(","));
  s.set("bboxSR", "3794");
  s.set("imageSR", "3794");
  s.set("size", `${w},${h}`);
  const ids = (x.layers ?? []).filter((n) => Number.isInteger(n) && n >= 0);
  if (ids.length && type === "MapServer") s.set("layers", `show:${ids.join(",")}`);
  s.set("format", type === "ImageServer" ? "png" : "png32");
  s.set("transparent", "true");
  s.set("f", "image");
  const name = x.label ?? `ARSO ${path}${ids.length ? ` (sloji ${ids.join(",")})` : ""}`;
  return { name, opacity: 1, url: u.toString(), timeoutMs: ARSO_HEAVY_TIMEOUT_MS };
}

export const DEFAULT_WIDTH = 1200;
export const MAX_SIZE = 2000;
export const DEFAULT_PADDING_M = 60;
export const DEFAULT_RADIUS_M = 150;
export const MIN_EXTENT_M = 120;
/** Sloji rabe so na strežniku neprosojni. Zato jih zložimo prosojno. */
export const LAND_USE_OPACITY = 0.5;
export const MAX_HIGHLIGHT = 6;
export const MAX_ANNOTATIONS = 300;
/** Nad to dolžino GET URL-ja pošljemo SLD_BODY v telesu POST. */
export const MAX_GET_URL = 6000;

/** Znani ID-ji slojev ARSO Atlas okolja. VVO so v drugih servisih (gl. vvo.ts). */
export const ARSO_LAYERS: Record<number, string> = {
  165: "Natura 2000",
  168: "naravne vrednote",
  169: "ekološko pomembna območja",
  171: "območne enote ZRSVN (ne zavarovano območje)",
  457: "zavarovana območja (ZOS)",
  288: "vodotoki (kategorizacija)",
  114: "vodna telesa podzemne vode",
  157: "jame",
  236: "erozijska območja",
  237: "plazljiva območja",
  238: "plazovita območja",
  63: "državne ceste",
  447: "državne ceste – PLDP 2023",
};

// ------------------------------------------------------------------ obseg

function bboxOfGeometry(g: GeoJsonGeometry): Bbox | null {
  if (!g) return null;
  let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) return;
    if (c.length >= 2 && typeof c[0] === "number" && typeof c[1] === "number") {
      minE = Math.min(minE, c[0]); maxE = Math.max(maxE, c[0]);
      minN = Math.min(minN, c[1]); maxN = Math.max(maxN, c[1]);
      return;
    }
    for (const x of c) walk(x);
  };
  walk(g.coordinates);
  return Number.isFinite(minE) ? [minE, minN, maxE, maxN] : null;
}

/** Razširi bbox za padM in zagotovi najmanjšo širino in višino minM (sredinsko). */
export function expandBbox(b: Bbox, padM: number, minM = MIN_EXTENT_M): Bbox {
  let [minE, minN, maxE, maxN] = b;
  minE -= padM; minN -= padM; maxE += padM; maxN += padM;
  const w = maxE - minE, h = maxN - minN;
  if (w < minM) { const c = (minE + maxE) / 2; minE = c - minM / 2; maxE = c + minM / 2; }
  if (h < minM) { const c = (minN + maxN) / 2; minN = c - minM / 2; maxN = c + minM / 2; }
  return [r2(minE), r2(minN), r2(maxE), r2(maxN)];
}

/** Velikost slike v px. Višina sledi razmerju bbox-a, obe sta omejeni na MAX_SIZE. */
export function imageSize(b: Bbox, width = DEFAULT_WIDTH): { width: number; height: number } {
  let w = Math.max(100, Math.min(Math.round(width), MAX_SIZE));
  const aspect = (b[3] - b[1]) / (b[2] - b[0]);
  let h = Math.round(w * aspect);
  if (h > MAX_SIZE) { h = MAX_SIZE; w = Math.round(h / aspect); }
  return { width: w, height: Math.max(1, h) };
}

function validBbox(b: number[]): Bbox {
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) throw new EprostorError("bbox mora imeti 4 števila: minE, minN, maxE, maxN.");
  const [a, c, d, e] = b as Bbox;
  if (d <= a || e <= c) throw new EprostorError("bbox: maxE mora biti > minE in maxN > minN (EPSG:3794).");
  if (looksLikeWgs84(a, c)) throw new EprostorError("bbox mora biti v EPSG:3794 (D96/TM, metri), ne v WGS84.");
  return [a, c, d, e];
}

/** Obseg karte iz možnosti. Pri parceli vrne še njen EID za samodejni poudarek. */
export async function resolveExtent(client: EprostorClient, ext: MapExtent): Promise<{ bbox: Bbox; parcelEid?: string; parcel?: { koId: number; stParcele: string } }> {
  if ("bbox" in ext) return { bbox: validBbox(ext.bbox) };
  if ("point" in ext) {
    let { x, y } = ext.point;
    if (looksLikeWgs84(x, y)) ({ e: x, n: y } = wgs84ToD96(x, y));
    const r = ext.radiusM ?? DEFAULT_RADIUS_M;
    if (!(r > 0)) throw new EprostorError("radius_m mora biti > 0.");
    return { bbox: [r2(x - r), r2(y - r), r2(x + r), r2(y + r)] };
  }
  const p = await client.getParcel(ext.parcel);
  const b = bboxOfGeometry(p.geometry) ?? (p.centroid ? ([p.centroid.e, p.centroid.n, p.centroid.e, p.centroid.n] as Bbox) : null);
  if (!b) throw new EprostorError(`Parcela ${p.stParcele} (k. o. ${p.koId}) nima geometrije.`);
  return { bbox: expandBbox(b, ext.paddingM ?? DEFAULT_PADDING_M), parcelEid: p.eid, parcel: { koId: p.koId, stParcele: p.stParcele } };
}

// ------------------------------------------------------------------ URL-ji

export function wmsUrl(base: string, b: Bbox, w: number, h: number, q: Record<string, string>): string {
  const u = new URL(base);
  const s = u.searchParams;
  s.set("SERVICE", "WMS");
  s.set("VERSION", q.VERSION ?? "1.1.1");
  s.set("REQUEST", "GetMap");
  s.set("LAYERS", q.LAYERS ?? "");
  s.set("STYLES", q.STYLES ?? "");
  s.set("SRS", "EPSG:3794");
  s.set("BBOX", b.join(","));
  s.set("WIDTH", String(w));
  s.set("HEIGHT", String(h));
  s.set("FORMAT", "image/png");
  s.set("TRANSPARENT", q.TRANSPARENT ?? "true");
  if (q.SLD_BODY) s.set("SLD_BODY", q.SLD_BODY);
  if (q.FORMAT_OPTIONS) s.set("FORMAT_OPTIONS", q.FORMAT_OPTIONS);
  return u.toString();
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** SLD, ki pobarva parcele z danimi EID-ji (en Rule, več EID-jev z ogc:Or). */
export function highlightSld(eids: string[]): string {
  const eq = (e: string) =>
    `<ogc:PropertyIsEqualTo><ogc:PropertyName>EID_PARCELA</ogc:PropertyName><ogc:Literal>${xmlEsc(e)}</ogc:Literal></ogc:PropertyIsEqualTo>`;
  const filter = eids.length === 1 ? eq(eids[0]!) : `<ogc:Or>${eids.map(eq).join("")}</ogc:Or>`;
  return (
    `<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld" xmlns:ogc="http://www.opengis.net/ogc">` +
    `<NamedLayer><Name>SI.GURS.KN:OSNOVNI_PARCELE</Name><UserStyle><FeatureTypeStyle><Rule><ogc:Filter>${filter}</ogc:Filter>` +
    `<PolygonSymbolizer><Fill><CssParameter name="fill">#ff0000</CssParameter><CssParameter name="fill-opacity">0.35</CssParameter></Fill>` +
    `<Stroke><CssParameter name="stroke">#ff0000</CssParameter><CssParameter name="stroke-width">3</CssParameter></Stroke></PolygonSymbolizer>` +
    `</Rule></FeatureTypeStyle></UserStyle></NamedLayer></StyledLayerDescriptor>`
  );
}

/** Ena skupina parcel v slogu: EID-ji, barva obrobe, po želji polnilo in črtkanje. */
export interface ParcelStyleGroup {
  eids: string[];
  stroke: string;
  fill?: string;
  fillOpacity?: number;
  width?: number;
  dash?: number[];
}

/** SLD za OSNOVNI_PARCELE z enim FeatureTypeStyle na skupino (ogc:Or po EID_PARCELA). Prazne skupine izpusti. */
export function parcelStyleSld(groups: ParcelStyleGroup[]): string {
  const eq = (e: string) =>
    `<ogc:PropertyIsEqualTo><ogc:PropertyName>EID_PARCELA</ogc:PropertyName><ogc:Literal>${xmlEsc(e)}</ogc:Literal></ogc:PropertyIsEqualTo>`;
  const fts = groups
    .filter((g) => g.eids.length > 0)
    .map((g) => {
      for (const e of g.eids) if (!/^\d{10,25}$/.test(e)) throw new EprostorError(`Neveljaven EID v slogu parcel: "${e}".`);
      for (const c of [g.stroke, g.fill]) if (c !== undefined && !HEX.test(c)) throw new EprostorError(`Barva mora biti #rrggbb (dobil: ${c}).`);
      const filter = g.eids.length === 1 ? eq(g.eids[0]!) : `<ogc:Or>${g.eids.map(eq).join("")}</ogc:Or>`;
      const fill = g.fill ? `<Fill>${cssParams({ fill: g.fill, "fill-opacity": g.fillOpacity ?? 0.3 })}</Fill>` : "";
      const stroke = `<Stroke>${cssParams({ stroke: g.stroke, "stroke-width": g.width ?? 2, "stroke-dasharray": g.dash?.length ? g.dash.join(" ") : undefined })}</Stroke>`;
      return `<FeatureTypeStyle><Rule><ogc:Filter>${filter}</ogc:Filter><PolygonSymbolizer>${fill}${stroke}</PolygonSymbolizer></Rule></FeatureTypeStyle>`;
    });
  if (fts.length === 0) throw new EprostorError("Slog parcel: vse skupine so prazne.");
  return (
    `<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld" xmlns:ogc="http://www.opengis.net/ogc">` +
    `<NamedLayer><Name>SI.GURS.KN:OSNOVNI_PARCELE</Name><UserStyle>${fts.join("")}</UserStyle></NamedLayer></StyledLayerDescriptor>`
  );
}

/** Zahteva za sloj pobarvanih parcel (OSNOVNI_PARCELE + SLD_BODY); predolg URL → POST. */
export function parcelStyleRequest(name: string, groups: ParcelStyleGroup[], b: Bbox, w: number, h: number): LayerRequest {
  const sld = parcelStyleSld(groups);
  const base = wmsUrl(WMS_CADASTRE, b, w, h, { LAYERS: "SI.GURS.KN:OSNOVNI_PARCELE" });
  const full = wmsUrl(WMS_CADASTRE, b, w, h, { LAYERS: "SI.GURS.KN:OSNOVNI_PARCELE", SLD_BODY: sld });
  if (full.length <= MAX_GET_URL) return { name, url: full, opacity: 1 };
  return { name, url: base, opacity: 1, postBody: new URLSearchParams({ SLD_BODY: sld }).toString(), sourceUrl: full };
}

// ------------------------------------------------------------------ anotacije (inline SLD)

const HEX = /^#[0-9a-fA-F]{6}$/;

function checkAnnotation(a: Annotation, i: number): void {
  const where = `anotacija ${i + 1}`;
  if (!["line", "point", "polygon"].includes(a.type)) throw new EprostorError(`${where}: type mora biti line, point ali polygon.`);
  if (!Array.isArray(a.coords) || a.coords.some((c) => !Array.isArray(c) || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1]))) {
    throw new EprostorError(`${where}: coords mora biti seznam [E, N] (EPSG:3794).`);
  }
  const min = a.type === "point" ? 1 : a.type === "line" ? 2 : 3;
  if (a.coords.length < min || (a.type === "point" && a.coords.length !== 1)) throw new EprostorError(`${where}: ${a.type} zahteva ${a.type === "point" ? "natanko 1 točko" : `vsaj ${min} točke`}.`);
  if (looksLikeWgs84(a.coords[0]![0]!, a.coords[0]![1]!)) throw new EprostorError(`${where}: koordinate morajo biti v EPSG:3794 (D96/TM), ne WGS84.`);
  if (a.shape !== undefined && !["circle", "triangle", "square", "star", "cross", "x"].includes(a.shape)) throw new EprostorError(`${where}: shape mora biti circle, triangle, square, star, cross ali x.`);
  for (const k of ["color", "fill", "labelColor", "haloColor"] as const) if (a[k] !== undefined && !HEX.test(a[k]!)) throw new EprostorError(`${where}: ${k} mora biti #rrggbb.`);
}

function cssParams(p: Record<string, string | number | undefined>): string {
  return Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `<CssParameter name="${k}">${xmlEsc(String(v))}</CssParameter>`).join("");
}

function gml(a: Annotation): string {
  const c = (pts: number[][]) => `<gml:coordinates>${pts.map((p) => `${p[0]},${p[1]}`).join(" ")}</gml:coordinates>`;
  if (a.type === "point") return `<gml:Point>${c(a.coords)}</gml:Point>`;
  if (a.type === "line") return `<gml:LineString>${c(a.coords)}</gml:LineString>`;
  const ring = [...a.coords];
  const f = ring[0]!, l = ring[ring.length - 1]!;
  if (f[0] !== l[0] || f[1] !== l[1]) ring.push(f);
  return `<gml:Polygon><gml:outerBoundaryIs><gml:LinearRing>${c(ring)}</gml:LinearRing></gml:outerBoundaryIs></gml:Polygon>`;
}

/** Svetla barva → temen rob napisa in obratno. */
function haloFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.5 ? "#000000" : "#ffffff";
}

function styleKey(a: Annotation): string {
  const { coords: _c, label: _l, ...style } = a;
  return JSON.stringify(style, Object.keys(style).sort());
}

function annotationRule(sid: string, a: Annotation, labelled: boolean): string {
  const filter = `<ogc:Filter><ogc:PropertyIsEqualTo><ogc:PropertyName>sid</ogc:PropertyName><ogc:Literal>${sid}</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>`;
  const color = a.color ?? (a.type === "point" ? "#ff0000" : "#ffdd00");
  const stroke = (w: number) => `<Stroke>${cssParams({ stroke: color, "stroke-width": w, "stroke-dasharray": a.dash?.length ? a.dash.join(" ") : undefined })}</Stroke>`;
  let sym = "";
  if (a.type === "line") sym = `<LineSymbolizer>${stroke(a.width ?? 3)}</LineSymbolizer>`;
  else if (a.type === "polygon") {
    const fill = a.fill ? `<Fill>${cssParams({ fill: a.fill, "fill-opacity": a.fillOpacity ?? 0.25 })}</Fill>` : "";
    sym = `<PolygonSymbolizer>${fill}${stroke(a.width ?? 3)}</PolygonSymbolizer>`;
  } else if ((a.size ?? 12) > 0) {
    sym =
      `<PointSymbolizer><Graphic><Mark><WellKnownName>${a.shape ?? "circle"}</WellKnownName><Fill>${cssParams({ fill: a.fill ?? color })}</Fill>` +
      `<Stroke>${cssParams({ stroke: "#ffffff", "stroke-width": a.width ?? 2 })}</Stroke></Mark><Size>${a.size ?? 12}</Size></Graphic></PointSymbolizer>`;
  }
  let text = "";
  if (labelled) {
    const lc = a.labelColor ?? "#ffffff";
    const [dx, dy] = [a.labelOffset?.[0] ?? 0, a.labelOffset?.[1] ?? 0];
    const placement =
      a.type === "line"
        ? `<LinePlacement><PerpendicularOffset>${dy}</PerpendicularOffset></LinePlacement>`
        : `<PointPlacement><AnchorPoint><AnchorPointX>${a.labelAnchor?.[0] ?? 0.5}</AnchorPointX><AnchorPointY>${a.labelAnchor?.[1] ?? 0.5}</AnchorPointY></AnchorPoint>` +
          `<Displacement><DisplacementX>${dx}</DisplacementX><DisplacementY>${dy}</DisplacementY></Displacement><Rotation>${a.rotation ?? 0}</Rotation></PointPlacement>`;
    text =
      `<TextSymbolizer><Label><ogc:PropertyName>lbl</ogc:PropertyName></Label>` +
      `<Font>${cssParams({ "font-family": "SansSerif", "font-size": a.labelSize ?? 20, "font-weight": "bold" })}</Font>` +
      `<LabelPlacement>${placement}</LabelPlacement><Halo><Radius>${a.haloRadius ?? 3}</Radius><Fill>${cssParams({ fill: a.haloColor ?? haloFor(lc) })}</Fill></Halo>` +
      `<Fill>${cssParams({ fill: lc })}</Fill>` +
      (a.wrap ? `<VendorOption name="autoWrap">${Math.round(a.wrap)}</VendorOption>` : "") +
      `<VendorOption name="conflictResolution">false</VendorOption><VendorOption name="goodnessOfFit">0</VendorOption><VendorOption name="partials">true</VendorOption>` +
      `</TextSymbolizer>`;
  }
  return `<FeatureTypeStyle><Rule>${filter}${sym}${text}</Rule></FeatureTypeStyle>`;
}

/**
 * SLD z enim UserLayer (inline GML, brez srsName – GeoServer ga ne razčleni) in enim pravilom na slog (filter po sid).
 * Pravila se rišejo po vrsti prve pojavitve sloga; napisi vedno na vrhu.
 */
export function annotationSld(anns: Annotation[]): string {
  if (anns.length > MAX_ANNOTATIONS) throw new EprostorError(`Največ ${MAX_ANNOTATIONS} anotacij.`);
  anns.forEach(checkAnnotation);
  const sids = new Map<string, { sid: string; first: Annotation; labelled: boolean }>();
  const feats: string[] = [];
  for (const a of anns) {
    const k = styleKey(a);
    let g = sids.get(k);
    if (!g) sids.set(k, (g = { sid: `s${sids.size}`, first: a, labelled: false }));
    if (a.label) g.labelled = true;
    feats.push(`<featureMember><Anot><geom>${gml(a)}</geom><sid>${g.sid}</sid><lbl>${xmlEsc(a.label ?? "")}</lbl></Anot></featureMember>`);
  }
  const rules = [...sids.values()].map((g) => annotationRule(g.sid, g.first, g.labelled)).join("");
  return (
    `<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld" xmlns:ogc="http://www.opengis.net/ogc" xmlns:gml="http://www.opengis.net/gml">` +
    `<UserLayer><Name>anot</Name><InlineFeature><FeatureCollection>${feats.join("")}</FeatureCollection></InlineFeature>` +
    `<UserStyle>${rules}</UserStyle></UserLayer></StyledLayerDescriptor>`
  );
}

/** Zahteva za sloj anotacij: GetMap samo s SLD_BODY (brez LAYERS/STYLES); predolg URL → POST. */
export function annotationRequest(anns: Annotation[], b: Bbox, w: number, h: number, source?: string): LayerRequest {
  const sld = annotationSld(anns);
  const u = new URL(WMS_CADASTRE);
  const s = u.searchParams;
  for (const [k, v] of Object.entries({ SERVICE: "WMS", VERSION: "1.1.1", REQUEST: "GetMap", SRS: "EPSG:3794", BBOX: b.join(","), WIDTH: String(w), HEIGHT: String(h), FORMAT: "image/png", TRANSPARENT: "true" })) s.set(k, v);
  const base = u.toString();
  s.set("SLD_BODY", sld);
  const full = u.toString();
  const name = `anotacije VO (inline SLD), geometrije iz ${source ?? "podanih koordinat (EPSG:3794)"}`;
  if (full.length <= MAX_GET_URL) return { name, url: full, opacity: 1 };
  return { name, url: base, opacity: 1, postBody: new URLSearchParams({ SLD_BODY: sld }).toString(), sourceUrl: full };
}

/** Zahteve za sloje v vrstnem redu zlaganja (spodaj → zgoraj). */
export function buildLayerRequests(opts: MapOptions, b: Bbox, w: number, h: number, highlight: string[]): LayerRequest[] {
  const out: LayerRequest[] = [];
  const basemap = opts.basemap ?? "dof";
  if (basemap === "dof") out.push({ name: "DOF5 (ortofoto, GURS)", opacity: 1, url: wmsUrl(WMS_PUBLIC, b, w, h, { LAYERS: "SI.GURS.ZPDZ:DOF5", TRANSPARENT: "false" }) });
  if (basemap === "dtk50") out.push({ name: "DTK50 (topografska karta, GURS)", opacity: 1, url: wmsUrl(WMS_PUBLIC, b, w, h, { LAYERS: "SI.GURS.DK:DTK50", TRANSPARENT: "false" }) });
  for (const o of opts.overlays ?? []) {
    if (o === "dejanska_raba") out.push({ name: "dejanska raba (GURS)", opacity: LAND_USE_OPACITY, url: wmsUrl(WMS_LAND_USE, b, w, h, { LAYERS: "SI.GURS.KN:DEJANSKE_RABE", STYLES: "nep_skup_draba" }) });
    else if (o === "namenska_raba") out.push({ name: "namenska raba (GURS)", opacity: LAND_USE_OPACITY, url: wmsUrl(WMS_LAND_USE, b, w, h, { LAYERS: "SI.GURS.KN:NAMENSKE_RABE", STYLES: "nep_ost_namenska_raba" }) });
    else throw new EprostorError(`Neznan sloj rabe: "${o}" (dovoljeno: dejanska_raba, namenska_raba).`);
  }
  const arso = (opts.arsoLayers ?? []).filter((n) => Number.isInteger(n) && n >= 0);
  if (arso.length) {
    const u = new URL(ARSO_EXPORT);
    const s = u.searchParams;
    s.set("bbox", b.join(","));
    s.set("bboxSR", "3794");
    s.set("imageSR", "3794");
    s.set("size", `${w},${h}`);
    s.set("layers", `show:${arso.join(",")}`);
    s.set("format", "png32");
    s.set("transparent", "true");
    s.set("f", "image");
    const names = arso.map((n) => ARSO_LAYERS[n] ?? `sloj ${n}`).join(", ");
    out.push({ name: `ARSO Atlas okolja: ${names}`, opacity: 1, url: u.toString() });
  }
  for (const x of opts.arsoServices ?? []) out.push(arsoServiceExportRequest(x, b, w, h));
  for (const x of opts.extraWms ?? []) {
    if (!/^https?:\/\//.test(x.url)) throw new EprostorError(`extra_wms: neveljaven URL "${x.url}".`);
    const q: Record<string, string> = { LAYERS: x.layers, STYLES: x.styles ?? "", VERSION: x.version ?? "1.1.1" };
    if (x.dpi) q.FORMAT_OPTIONS = `dpi:${Math.round(x.dpi)}`;
    out.push({ name: x.name ?? `WMS ${x.layers} (${new URL(x.url).host})`, opacity: x.opacity ?? 1, url: wmsUrl(x.url, b, w, h, q) });
  }
  if (opts.roads) out.push({ name: "ceste GJI (GURS, CESTE_L)", opacity: 1, url: wmsUrl(WMS_PUBLIC, b, w, h, { LAYERS: "SI.GURS.KGI:CESTE_L" }) });
  if (highlight.length) {
    if (highlight.length > MAX_HIGHLIGHT) throw new EprostorError(`Poudariš lahko največ ${MAX_HIGHLIGHT} parcel (dolžina URL-ja).`);
    for (const e of highlight) if (!/^\d{10,25}$/.test(e)) throw new EprostorError(`Neveljaven EID za poudarek: "${e}".`);
    out.push({ name: `poudarek parcel (${highlight.join(", ")})`, opacity: 1, url: wmsUrl(WMS_CADASTRE, b, w, h, { LAYERS: "SI.GURS.KN:OSNOVNI_PARCELE", SLD_BODY: highlightSld(highlight) }) });
  }
  if (opts.cadastre ?? true) {
    const layers = ["SI.GURS.KN:OSNOVNI_PARCELE"], styles = ["nep_kn_parcele"], what = ["parcele"];
    if (opts.labels ?? true) { layers.push("SI.GURS.KN:OSNOVNI_PARCELE"); styles.push("nep_kn_parcele_lbl"); what.push("številke parcel"); }
    if (opts.buildings ?? true) { layers.push("SI.GURS.KN:STAVBE_OBRIS"); styles.push("nep_kn_stavbe"); what.push("stavbe"); }
    out.push({ name: `kataster: ${what.join(", ")} (GURS)`, opacity: 1, url: wmsUrl(WMS_CADASTRE, b, w, h, { LAYERS: layers.join(","), STYLES: styles.join(",") }) });
  }
  for (const x of opts.extraLayers?.(b, w, h) ?? []) out.push(x);
  if (opts.annotations?.length) out.push(annotationRequest(opts.annotations, b, w, h, opts.annotationSource));
  return out;
}

// ------------------------------------------------------------------ zlaganje

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PNG_SIG.every((v, i) => bytes[i] === v);
}

/** Dekodira PNG sloj. Ob XML/JSON/HTML namesto slike vrže EprostorError z imenom sloja. */
export function decodeLayer(name: string, bytes: Uint8Array, w: number, h: number, status?: number): PNG {
  if (!isPng(bytes)) {
    const head = new TextDecoder().decode(bytes.subarray(0, 200)).replace(/\s+/g, " ").trim();
    throw new EprostorError(`Sloj »${name}« ni vrnil PNG${status ? ` (HTTP ${status})` : ""}: ${head}`);
  }
  const png = PNG.sync.read(Buffer.from(bytes));
  if (png.width !== w || png.height !== h) {
    throw new EprostorError(`Sloj »${name}« je vrnil sliko ${png.width}×${png.height} px, pričakovano ${w}×${h}.`);
  }
  return png;
}

/** Zloži sloje (RGBA, ravna alfa) z operacijo "over" po vrsti. opacity pomnoži alfo sloja. */
export function composite(layers: { png: PNG; opacity?: number }[], w: number, h: number): PNG {
  const out = new PNG({ width: w, height: h });
  const d = out.data;
  for (const { png, opacity = 1 } of layers) {
    const s = png.data;
    for (let i = 0; i < w * h * 4; i += 4) {
      const sa = (s[i + 3]! / 255) * opacity;
      if (sa <= 0) continue;
      const da = d[i + 3]! / 255;
      const oa = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        d[i + c] = Math.round((s[i + c]! * sa + d[i + c]! * da * (1 - sa)) / oa);
      }
      d[i + 3] = Math.round(oa * 255);
    }
  }
  return out;
}

// ------------------------------------------------------------------ metapodatki PNG (iTXt)

export const SOFTWARE = "eprostor-mcp 0.1.0 (tools/eprostor-mcp)";
export const COPYRIGHT = "Podatki: GURS (CC BY 4.0), DRSI/ARSO; informativni prikaz";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** En iTXt kosec: keyword\0, stiskanje 0, metoda 0, jezik "sl"\0, prevedena ključna beseda \0, besedilo UTF-8. */
export function itxtChunk(keyword: string, text: string, lang = "sl"): Buffer {
  const data = Buffer.concat([Buffer.from(keyword, "latin1"), Buffer.from([0, 0, 0]), Buffer.from(lang, "latin1"), Buffer.from([0]), Buffer.from(keyword, "utf8"), Buffer.from([0]), Buffer.from(text, "utf8")]);
  const type = Buffer.from("iTXt", "latin1");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([len, type, data, crc]);
}

/** Vstavi iTXt kosce pred IEND. */
export function writePngText(png: Buffer, entries: Record<string, string>): Buffer {
  if (!isPng(png)) throw new EprostorError("writePngText: ni PNG.");
  const iend = png.length - 12; // dolžina(4) + "IEND"(4) + CRC(4)
  if (png.toString("latin1", iend + 4, iend + 8) !== "IEND") throw new EprostorError("writePngText: PNG brez IEND na koncu.");
  const chunks = Object.entries(entries).map(([k, v]) => itxtChunk(k, v));
  return Buffer.concat([png.subarray(0, iend), ...chunks, png.subarray(iend)]);
}

/** Prebere tEXt in nestisnjene iTXt kosce. */
export function readPngText(png: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPng(png)) return out;
  const b = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  while (pos + 8 <= b.length) {
    const len = b.readUInt32BE(pos);
    const type = b.toString("latin1", pos + 4, pos + 8);
    const data = b.subarray(pos + 8, pos + 8 + len);
    if (type === "tEXt") {
      const z = data.indexOf(0);
      if (z > 0) out[data.toString("latin1", 0, z)] = data.toString("latin1", z + 1);
    } else if (type === "iTXt") {
      const z = data.indexOf(0);
      if (z > 0 && data[z + 1] === 0) {
        let p = z + 3;
        p = data.indexOf(0, p) + 1; // jezik
        p = data.indexOf(0, p) + 1; // prevedena ključna beseda
        out[data.toString("latin1", 0, z)] = data.toString("utf8", p);
      }
    } else if (type === "IEND") break;
    pos += 12 + len;
  }
  return out;
}

const INSTITUTION: Record<string, string> = {
  "ipi.eprostor.gov.si": "GURS (Geodetska uprava RS)",
  "storitve.eprostor.gov.si": "GURS (Geodetska uprava RS)",
  "gis.arso.gov.si": "ARSO Atlas okolja (DRSI za sloje cest)",
  "geohub.gov.si": "DRSV GeoHub (Varstvo voda)",
};

/** Vrstica vira za en sloj: institucija, servis, sloj, slog in natančen URL. */
export function describeSource(r: LayerRequest): string {
  const full = r.sourceUrl ?? r.url;
  const u = new URL(full);
  const inst = INSTITUTION[u.host] ?? u.host;
  const service = `${u.origin}${u.pathname}`;
  const q = u.searchParams;
  const anot = q.get("SLD_BODY") && !q.has("LAYERS");
  const layers = anot ? "UserLayer anot (inline GML)" : (q.get("LAYERS") ?? q.get("layers") ?? "");
  const styles = anot ? "inline SLD (anotacije)" : q.get("SLD_BODY") ? (r.name.startsWith("javni lastniki") ? "SLD_BODY (parcele po razredih lastnikov/upravljavcev)" : "SLD_BODY (poudarek)") : q.get("STYLES") || "privzeti";
  const how = r.postBody ? "poslano kot POST (SLD_BODY v telesu); enakovreden GET: " : "";
  return `${r.name} | ${inst} | ${service} | sloj: ${layers} | slog: ${styles} | ${how}${full}`;
}

/** Lokalni čas v ISO 8601 z zamikom, npr. 2026-10-08T14:03:12+02:00. */
export function isoLocalTime(d = new Date()): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
}

function extentTitle(ext: MapExtent, parcel?: { koId: number; stParcele: string }): { title: string; what: string } {
  if ("bbox" in ext) return { title: `Kataster, obseg E ${ext.bbox[0]}–${ext.bbox[2]}, N ${ext.bbox[1]}–${ext.bbox[3]}`, what: `obseg [${ext.bbox.join(", ")}] (EPSG:3794)` };
  if ("point" in ext) return { title: `Kataster okoli točke ${ext.point.x}, ${ext.point.y}`, what: `okolica točke ${ext.point.x}, ${ext.point.y} (polmer ${ext.radiusM ?? DEFAULT_RADIUS_M} m)` };
  const ko = parcel?.koId ?? ext.parcel.ko ?? "?";
  const st = parcel?.stParcele ?? ext.parcel.stParcele ?? ext.parcel.eid ?? "?";
  return { title: `Kataster k. o. ${ko}, parcela ${st}`, what: `parcela ${st} v k. o. ${ko}` };
}

/** Sestavi metapodatke za PNG. Izvoženo za teste. */
export function buildMetadata(opts: MapOptions, reqs: LayerRequest[], bbox: Bbox, w: number, h: number, highlight: string[], parcel?: { koId: number; stParcele: string }, now = new Date()): Record<string, string> {
  const { title, what } = extentTitle(opts.extent, parcel);
  const names = reqs.map((r) => r.name);
  const overlays = opts.overlays?.length ? opts.overlays.join(", ") : "brez";
  const anns = opts.annotations ?? [];
  const labels = anns.map((a) => a.label).filter(Boolean);
  const extra = Object.entries(opts.provenance?.extra ?? {}).map(([k, v]) => `${k}: ${v}`);
  return {
    Title: opts.provenance?.title ?? title,
    Description: opts.provenance?.description ?? `Informativna slika karte za ${what}: ${names.join("; ")}; EPSG:3794, ${w}×${h} px.`,
    Source: reqs.map(describeSource).join("\n"),
    Software: SOFTWARE,
    Comment: [
      `klic: ${opts.provenance?.invocation ?? "(ni podan)"}`,
      `bbox EPSG:3794: ${bbox.join(", ")}`,
      `slika: ${w}×${h} px, ${r2((bbox[2] - bbox[0]) / w)} m/px`,
      `poudarjene parcele (EID): ${highlight.length ? highlight.join(", ") : "brez"}`,
      `sloji rabe: ${overlays}`,
      `ARSO sloji: ${opts.arsoLayers?.length ? opts.arsoLayers.join(", ") : "brez"}; ceste GJI: ${opts.roads ? "da" : "ne"}`,
      ...(opts.arsoServices?.length ? [`ARSO servisi: ${opts.arsoServices.map((x) => `${x.service}${x.layers?.length ? `:${x.layers.join(",")}` : ""}`).join("; ")}`] : []),
      `anotacije: ${anns.length ? `${anns.length} (${labels.length ? `napisi: ${labels.join(" | ")}` : "brez napisov"})` : "brez"}`,
      ...extra,
    ].join("\n"),
    "Creation Time": isoLocalTime(now),
    Copyright: COPYRIGHT,
  };
}

/**
 * Razvojni predpomnilnik slojev: EPROSTOR_LAYER_CACHE=<mapa>.
 * Shrani podlago in kataster. Anotacij ne shrani.
 */
async function cachedLayer(r: LayerRequest, get: () => Promise<{ status: number; bytes: Uint8Array }>): Promise<{ status: number; bytes: Uint8Array }> {
  const dir = typeof process !== "undefined" ? process.env.EPROSTOR_LAYER_CACHE : undefined;
  if (!dir || r.postBody || r.name.startsWith("anotacije")) return get();
  const { createHash } = await import("node:crypto");
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const file = `${dir}/${createHash("sha1").update(r.url).digest("hex")}.png`;
  if (existsSync(file)) return { status: 200, bytes: new Uint8Array(readFileSync(file)) };
  const res = await get();
  if (isPng(res.bytes)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, res.bytes); }
  return res;
}

/** Sestavi sliko karte. */
export async function renderMap(client: EprostorClient, opts: MapOptions): Promise<MapResult> {
  const { bbox, parcelEid, parcel } = await resolveExtent(client, opts.extent);
  const { width, height } = imageSize(bbox, opts.width ?? DEFAULT_WIDTH);
  const highlight = opts.highlight ?? (parcelEid ? [parcelEid] : []);
  const reqs = buildLayerRequests(opts, bbox, width, height, highlight);
  if (reqs.length === 0) throw new EprostorError("Noben sloj ni izbran (basemap: none, cadastre: false, brez slojev).");
  const fetched = await Promise.all(
    reqs.map((r) =>
      cachedLayer(r, () =>
        client.fetchBinary(r.url, r.postBody ? { method: "POST", body: r.postBody, headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeoutMs: r.timeoutMs } : { timeoutMs: r.timeoutMs }),
      ).catch((e) => {
        throw new EprostorError(`Sloj »${r.name}«: ${(e as Error).message}`, r.sourceUrl ?? r.url);
      }),
    ),
  );
  const decoded = reqs.map((r, i) => ({ png: decodeLayer(r.name, fetched[i]!.bytes, width, height, fetched[i]!.status), opacity: r.opacity }));
  const png = composite(decoded, width, height);
  const metadata = buildMetadata(opts, reqs, bbox, width, height, highlight, parcel);
  return {
    png: writePngText(PNG.sync.write(png), metadata),
    bbox,
    width,
    height,
    scaleMPerPx: r2((bbox[2] - bbox[0]) / width),
    layers: reqs.map((r) => r.name),
    requests: reqs.map((r) => ({ name: r.name, url: r.sourceUrl ?? r.url, ...(r.postBody ? { method: "POST" } : {}) })),
    metadata,
  };
}

function r2(x: number): number {
  return Math.round(x * 100) / 100;
}
