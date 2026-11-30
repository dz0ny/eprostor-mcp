// LiDAR GURS (CLSS, ciklično lasersko skeniranje): izdelki po listih 1 × 1 km.
// Orodje bere le majhne izdelke: DMR (LAZ, mreža 0,5 m, ~4 MB) v celoti.
// NDMP (0,5 m) in POFI (0,16 m) bere po vrsticah s HTTP Range.
// Oblaka točk GKOT (200–350 MB na list) orodje ne prenaša.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import type { EprostorClient } from "./client";
import { EprostorError } from "./types";

export const CLSS_WMS = "https://ipi.eprostor.gov.si/wms-si-gurs/wfs/wms";
export const CLSS_LAYER = "SI.GURS.DTS:PS_LISTI_1000_CLSS_POTRJENO";
/** Osnova za prenos (env.local.json aplikacije Javni vpogled, ključ clssDownloadUrl). */
export const CLSS_DOWNLOAD = "https://ipi.eprostor.gov.si/javne-datoteke/DALJINSKO_ZAZNAVANJE/CLSS/";
/** Največja datoteka, ki jo orodje prenese v celoti (B). */
export const MAX_WHOLE_FILE_BYTES = 50e6;
/** Največ bajtov z Range v enem klicu orodja. */
export const MAX_RANGE_BYTES = 120e6;
const USER_AGENT = "eprostor-mcp/0.1 (+https://github.com/dz0ny/eprostor-mcp)";
const TIMEOUT_MS = 120_000;

export type ClssProduct = "dmr" | "ndmp" | "pofi" | "pof" | "pas" | "dmp" | "gkot";

export interface ClssSheet {
  /** Oznaka lista, npr. "465_56" (km E_N v D96/TM). */
  name: string;
  leto: number | null;
  files: Record<string, string>;
  bbox: [number, number, number, number];
  infoUrl: string;
}

/** Zapis enega prenosa za metapodatke: URL, obseg bajtov, velikost. */
export interface FetchLog {
  url: string;
  range: string | null;
  bytes: number;
  cached: boolean;
}

// ------------------------------------------------------------------ listi

/** Listi 1 × 1 km, ki jih seka obseg. */
export function sheetNamesForBbox(b: [number, number, number, number]): string[] {
  const out: string[] = [];
  for (let e = Math.floor(b[0] / 1000); e <= Math.floor((b[2] - 1e-6) / 1000); e++) {
    for (let n = Math.floor(b[1] / 1000); n <= Math.floor((b[3] - 1e-6) / 1000); n++) out.push(`${e}_${n}`);
  }
  return out;
}

export function productUrl(product: ClssProduct, sheet: string): string {
  if (!/^\d{3}_\d{2,3}$/.test(sheet)) throw new EprostorError(`Neveljavna oznaka lista: "${sheet}".`);
  const ext = product === "dmr" || product === "dmp" || product === "gkot" ? "laz" : "tif";
  return `${CLSS_DOWNLOAD}${product}/${product.toUpperCase()}_${sheet}.${ext}`;
}

/** GetFeatureInfo na sloju listov CLSS v sredini lista. */
export function clssInfoUrl(sheet: string): string {
  const [e, n] = sheet.split("_").map(Number) as [number, number];
  const u = new URL(CLSS_WMS);
  const s = u.searchParams;
  for (const [k, v] of Object.entries({
    SERVICE: "WMS", VERSION: "1.1.1", REQUEST: "GetFeatureInfo", LAYERS: CLSS_LAYER, QUERY_LAYERS: CLSS_LAYER, STYLES: "",
    SRS: "EPSG:3794", BBOX: [e * 1000 + 400, n * 1000 + 400, e * 1000 + 600, n * 1000 + 600].join(","), WIDTH: "50", HEIGHT: "50", X: "25", Y: "25",
    INFO_FORMAT: "application/json", FEATURE_COUNT: "1",
  })) s.set(k, v);
  return u.toString();
}

/** Podatki o listu CLSS: leto snemanja in imena datotek. */
export async function clssSheet(client: EprostorClient, sheet: string): Promise<ClssSheet> {
  const infoUrl = clssInfoUrl(sheet);
  const { status, body, text } = await client.fetchJson(infoUrl);
  const f = (body as { features?: { properties?: Record<string, unknown> }[] } | null)?.features?.[0];
  if (!f?.properties) throw new EprostorError(`List CLSS ${sheet} ni najden (HTTP ${status}): ${text.slice(0, 160)}`, infoUrl);
  const p = f.properties;
  const files: Record<string, string> = {};
  for (const k of ["GKOT", "DMR", "DMP", "NDMP", "PAS", "POF", "POFI"]) if (typeof p[k] === "string" && p[k]) files[k] = String(p[k]);
  const [e, n] = sheet.split("_").map(Number) as [number, number];
  const leto = Number(p.LETO);
  return { name: sheet, leto: Number.isFinite(leto) && leto > 0 ? leto : null, files, bbox: [e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000], infoUrl };
}

// ------------------------------------------------------------------ HTTP z omejitvami in predpomnilnikom

/** Mapa za prenose: EPROSTOR_LIDAR_CACHE ali ~/.cache/eprostor-mcp/lidar. */
export function lidarCacheDir(): string {
  return process.env.EPROSTOR_LIDAR_CACHE || join(homedir(), ".cache", "eprostor-mcp", "lidar");
}

/** Bralnik z omejitvijo skupnih bajtov in dnevnikom prenosov. */
export class RangeFetcher {
  readonly log: FetchLog[] = [];
  private used = 0;

  constructor(
    private readonly fetchFn: typeof fetch = globalThis.fetch,
    readonly dir = lidarCacheDir(),
    private readonly maxBytes = MAX_RANGE_BYTES,
  ) {}

  private cachePath(url: string, range: string | null): string {
    const h = createHash("sha1").update(`${url}|${range ?? ""}`).digest("hex").slice(0, 20);
    return join(this.dir, `${url.split("/").pop()}.${range ? range.replace(/[^0-9-]/g, "") : "full"}.${h}.bin`);
  }

  private async get(url: string, headers: Record<string, string>, expect: number[]): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(url, { headers: { "User-Agent": USER_AGENT, ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new EprostorError(`Prenos ni uspel: ${(e as Error).message}`, url);
    }
    if (!expect.includes(res.status)) throw new EprostorError(`Prenos ni uspel (HTTP ${res.status}).`, url);
    return res;
  }

  /** Velikost datoteke (HEAD). */
  async size(url: string): Promise<number> {
    let res: Response;
    try {
      res = await this.fetchFn(url, { method: "HEAD", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new EprostorError(`HEAD ni uspel: ${(e as Error).message}`, url);
    }
    if (!res.ok) throw new EprostorError(`Datoteka ni na voljo (HTTP ${res.status}).`, url);
    const n = Number(res.headers.get("content-length"));
    if (!Number.isFinite(n)) throw new EprostorError("Strežnik ne vrne velikosti datoteke.", url);
    return n;
  }

  private account(url: string, n: number): void {
    this.used += n;
    if (this.used > this.maxBytes) {
      throw new EprostorError(`Preveč prenosa v enem klicu (${Math.round(this.used / 1e6)} MB, največ ${Math.round(this.maxBytes / 1e6)} MB).`, url);
    }
  }

  /** Celotna datoteka. Pred prenosom preveri velikost (HEAD) in zavrne velike datoteke. */
  async whole(url: string, maxBytes = MAX_WHOLE_FILE_BYTES): Promise<Uint8Array> {
    const p = this.cachePath(url, null);
    if (existsSync(p)) {
      const b = new Uint8Array(readFileSync(p));
      this.log.push({ url, range: null, bytes: b.length, cached: true });
      return b;
    }
    const size = await this.size(url);
    if (size > maxBytes) throw new EprostorError(`Datoteka ima ${Math.round(size / 1e6)} MB (največ ${Math.round(maxBytes / 1e6)} MB) – orodje je ne prenese.`, url);
    this.account(url, size);
    const b = new Uint8Array(await (await this.get(url, {}, [200])).arrayBuffer());
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(p, b);
    this.log.push({ url, range: null, bytes: b.length, cached: false });
    return b;
  }

  /** Obseg bajtov [start, end] (vključno). */
  async range(url: string, start: number, end: number): Promise<Uint8Array> {
    const range = `bytes=${start}-${end}`;
    const p = this.cachePath(url, range);
    if (existsSync(p)) {
      const b = new Uint8Array(readFileSync(p));
      this.log.push({ url, range, bytes: b.length, cached: true });
      return b;
    }
    this.account(url, end - start + 1);
    const res = await this.get(url, { Range: range }, [206]);
    const b = new Uint8Array(await res.arrayBuffer());
    if (b.length !== end - start + 1) throw new EprostorError(`Range ${range}: dobil ${b.length} B.`, url);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(p, b);
    this.log.push({ url, range, bytes: b.length, cached: false });
    return b;
  }
}

// ------------------------------------------------------------------ TIFF (pasovi po vrsticah)

export interface TiffInfo {
  width: number;
  height: number;
  bitsPerSample: number;
  samplesPerPixel: number;
  /** 1 = uint, 3 = float. */
  sampleFormat: number;
  /** 1 = brez, 8 = deflate. */
  compression: number;
  predictor: number;
  rowsPerStrip: number;
  stripOffsets: number[];
  stripByteCounts: number[];
  /** Zgornji levi vogal slike (rob piksla) v EPSG:3794. */
  originE: number;
  originN: number;
  pixelSize: number;
  /** GTRasterTypeGeoKey: 1 = PixelIsArea (vez je vogal), 2 = PixelIsPoint (vez je sredina). */
  rasterType: number;
  noData: string | null;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

/** Vrednosti enega vnosa IFD; vrednosti izven vnosa prebere bralnik read(offset, bytes). */
async function tagValues(le: boolean, entry: DataView, read: (off: number, n: number) => Promise<DataView>): Promise<{ tag: number; values: number[]; text: string | null }> {
  const tag = entry.getUint16(0, le), type = entry.getUint16(2, le), count = entry.getUint32(4, le);
  const size = (TYPE_SIZE[type] ?? 1) * count;
  const dv = size <= 4 ? new DataView(entry.buffer, entry.byteOffset + 8, 4) : await read(entry.getUint32(8, le), size);
  const values: number[] = [];
  let text: string | null = null;
  if (type === 2) {
    text = new TextDecoder("latin1").decode(new Uint8Array(dv.buffer, dv.byteOffset, count)).replace(/\0+$/, "");
  } else {
    for (let i = 0; i < count; i++) {
      if (type === 3) values.push(dv.getUint16(i * 2, le));
      else if (type === 4) values.push(dv.getUint32(i * 4, le));
      else if (type === 12) values.push(dv.getFloat64(i * 8, le));
      else if (type === 1) values.push(dv.getUint8(i));
      else if (type === 11) values.push(dv.getFloat32(i * 4, le));
    }
  }
  return { tag, values, text };
}

/** Razčleni glavo TIFF. read(offset, bytes) bere poljuben del datoteke (Range ali pomnilnik). */
export async function readTiffInfo(read: (off: number, n: number) => Promise<DataView>, fileSize: number): Promise<TiffInfo> {
  const h = await read(0, 8);
  const bo = String.fromCharCode(h.getUint8(0), h.getUint8(1));
  if (bo !== "II" && bo !== "MM") throw new EprostorError("Datoteka ni TIFF.");
  const le = bo === "II";
  if (h.getUint16(2, le) !== 42) throw new EprostorError("BigTIFF ni podprt.");
  const ifd = h.getUint32(4, le);
  const nEnt = (await read(ifd, 2)).getUint16(0, le);
  const block = await read(ifd + 2, Math.min(nEnt * 12, fileSize - ifd - 2));
  const t = new Map<number, { values: number[]; text: string | null }>();
  for (let i = 0; i < nEnt; i++) {
    const e = new DataView(block.buffer, block.byteOffset + i * 12, 12);
    const { tag, values, text } = await tagValues(le, e, read);
    t.set(tag, { values, text });
  }
  const v = (tag: number, d?: number) => t.get(tag)?.values[0] ?? d;
  const width = v(256)!, height = v(257)!;
  const scale = t.get(33550)?.values ?? [];
  const tie = t.get(33922)?.values ?? [];
  if (!width || !height || scale.length < 2 || tie.length < 6) throw new EprostorError("TIFF brez georeferenciranja (ModelPixelScale/Tiepoint).");
  if (Math.abs(scale[0]! - scale[1]!) > 1e-9) throw new EprostorError("TIFF z nekvadratnimi piksli ni podprt.");
  // GeoKeyDirectory: glava (4 vrednosti), nato četverke (ključ, lokacija, število, vrednost).
  const gk = t.get(34735)?.values ?? [];
  let rasterType = 1;
  for (let i = 4; i + 3 < gk.length; i += 4) if (gk[i] === 1025) rasterType = gk[i + 3]!;
  const px = scale[0]!;
  const [i0, j0, , te, tn] = [tie[0]!, tie[1]!, tie[2]!, tie[3]!, tie[4]!];
  // Vez je piksel (i0, j0). Pri PixelIsPoint je vez sredina piksla.
  const half = rasterType === 2 ? px / 2 : 0;
  const offsets = t.get(273)?.values ?? [], counts = t.get(279)?.values ?? [];
  if (!offsets.length || offsets.length !== counts.length) throw new EprostorError("TIFF brez pasov (StripOffsets); ploščice niso podprte.");
  return {
    width,
    height,
    bitsPerSample: v(258, 8)!,
    samplesPerPixel: v(277, 1)!,
    sampleFormat: v(339, 1)!,
    compression: v(259, 1)!,
    predictor: v(317, 1)!,
    rowsPerStrip: v(278, height)!,
    stripOffsets: offsets,
    stripByteCounts: counts,
    originE: te - i0 * px - half,
    originN: tn + j0 * px + half,
    pixelSize: px,
    rasterType,
    noData: t.get(42113)?.text ?? null,
  };
}

/** Dekodira en pas v Float32Array (vrstice × širina × vzorci). */
export function decodeStrip(info: TiffInfo, raw: Uint8Array, rows: number): Float32Array {
  let b = raw;
  if (info.compression === 8 || info.compression === 32946) b = new Uint8Array(inflateSync(raw));
  else if (info.compression !== 1) throw new EprostorError(`Stiskanje TIFF ${info.compression} ni podprto.`);
  const spp = info.samplesPerPixel, w = info.width, bytes = info.bitsPerSample / 8;
  const n = rows * w * spp;
  if (b.length < n * bytes) throw new EprostorError(`Pas TIFF je prekratek (${b.length} B, pričakovano ${n * bytes}).`);
  const out = new Float32Array(n);
  if (bytes === 1) {
    if (info.predictor === 2) {
      for (let r = 0; r < rows; r++) {
        const o = r * w * spp;
        for (let i = spp; i < w * spp; i++) b[o + i] = (b[o + i]! + b[o + i - spp]!) & 0xff;
      }
    }
    for (let i = 0; i < n; i++) out[i] = b[i]!;
  } else if (bytes === 4 && info.sampleFormat === 3) {
    if (info.predictor !== 1) throw new EprostorError("Napovednik pri float TIFF ni podprt.");
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, true);
  } else if (bytes === 2) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < n; i++) out[i] = dv.getUint16(i * 2, true);
  } else throw new EprostorError(`Vzorci TIFF ${info.bitsPerSample} bit / format ${info.sampleFormat} niso podprti.`);
  return out;
}

/** Del rastra: vrstice [row0, row1) cele širine. Vrednosti so Float32 (vrstica, stolpec, vzorec). */
export interface RasterWindow {
  info: TiffInfo;
  row0: number;
  row1: number;
  data: Float32Array;
  url: string;
}

/** Vrstica in stolpec piksla, ki vsebuje točko (E, N). */
export function pixelOf(info: Pick<TiffInfo, "originE" | "originN" | "pixelSize">, e: number, n: number): { col: number; row: number } {
  return { col: Math.floor((e - info.originE) / info.pixelSize), row: Math.floor((info.originN - n) / info.pixelSize) };
}

/** Vrednost vzorca s v oknu za točko (E, N) ali NaN izven okna. */
export function sampleAt(w: RasterWindow, e: number, n: number, s = 0): number {
  const { col, row } = pixelOf(w.info, e, n);
  if (col < 0 || col >= w.info.width || row < w.row0 || row >= w.row1) return NaN;
  return w.data[((row - w.row0) * w.info.width + col) * w.info.samplesPerPixel + s]!;
}

/** Bilinearna vrednost (sredine pikslov) za zvezne rastre (DMR). */
export function sampleBilinear(w: RasterWindow, e: number, n: number, s = 0): number {
  const px = w.info.pixelSize;
  const fx = (e - w.info.originE) / px - 0.5, fy = (w.info.originN - n) / px - 0.5;
  const c0 = Math.floor(fx), r0 = Math.floor(fy), tx = fx - c0, ty = fy - r0;
  const at = (r: number, c: number) => (c < 0 || c >= w.info.width || r < w.row0 || r >= w.row1 ? NaN : w.data[((r - w.row0) * w.info.width + c) * w.info.samplesPerPixel + s]!);
  const a = at(r0, c0), b = at(r0, c0 + 1), c = at(r0 + 1, c0), d = at(r0 + 1, c0 + 1);
  if ([a, b, c, d].some((x) => Number.isNaN(x))) return at(Math.round(fy), Math.round(fx));
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}

/** Bere vrstice, ki pokrivajo pas N [nMin, nMax], s HTTP Range (sosednji pasovi v eni zahtevi). */
export async function readTiffRows(f: RangeFetcher, url: string, nMin: number, nMax: number): Promise<RasterWindow> {
  const size = await f.size(url);
  const read = async (off: number, n: number) => {
    const b = await f.range(url, off, off + n - 1);
    return new DataView(b.buffer, b.byteOffset, b.byteLength);
  };
  const info = await readTiffInfo(read, size);
  const row0 = Math.max(0, Math.floor((info.originN - nMax) / info.pixelSize));
  const row1 = Math.min(info.height, Math.ceil((info.originN - nMin) / info.pixelSize) + 1);
  if (row1 <= row0) throw new EprostorError(`Pas N ${nMin}–${nMax} je izven rastra ${url}.`);
  const rps = info.rowsPerStrip;
  const s0 = Math.floor(row0 / rps), s1 = Math.floor((row1 - 1) / rps);
  const data = new Float32Array((s1 - s0 + 1) * rps * info.width * info.samplesPerPixel);
  // Sosednji pasovi v datoteki so zaporedni. Združi jih v bloke do 16 MB.
  let s = s0;
  while (s <= s1) {
    let e = s;
    while (e < s1 && info.stripOffsets[e + 1] === info.stripOffsets[e]! + info.stripByteCounts[e]! && info.stripOffsets[e + 1]! + info.stripByteCounts[e + 1]! - info.stripOffsets[s]! < 16e6) e++;
    const start = info.stripOffsets[s]!, end = info.stripOffsets[e]! + info.stripByteCounts[e]! - 1;
    const block = await f.range(url, start, end);
    for (let k = s; k <= e; k++) {
      const o = info.stripOffsets[k]! - start;
      const rows = Math.min(rps, info.height - k * rps);
      const dec = decodeStrip(info, block.subarray(o, o + info.stripByteCounts[k]!), rows);
      data.set(dec, (k - s0) * rps * info.width * info.samplesPerPixel);
    }
    s = e + 1;
  }
  return { info, row0: s0 * rps, row1: Math.min(info.height, (s1 + 1) * rps), data, url };
}

// ------------------------------------------------------------------ DMR (LAZ, mreža 0,5 m)

type LazModule = {
  HEAPU8: Uint8Array;
  _malloc(n: number): number;
  _free(p: number): void;
  LASZip: new () => { open(p: number, n: number): void; getPoint(p: number): void; getCount(): number; getPointLength(): number; getPointFormat(): number; delete(): void };
};

let lazModule: Promise<LazModule> | null = null;

/** Pot do laz-perf.wasm: ob svežnju (server/) ali v node_modules. */
function wasmPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, "laz-perf.wasm"), join(here, "..", "server", "laz-perf.wasm")]) if (existsSync(p)) return p;
  return createRequire(import.meta.url).resolve("laz-perf/lib/node/laz-perf.wasm");
}

/** Naloži laz-perf enkrat. Odstrani poslušalce napak, ki jih doda Emscripten. */
export function loadLaz(): Promise<LazModule> {
  if (!lazModule) {
    lazModule = (async () => {
      const before = { u: new Set(process.listeners("uncaughtException")), r: new Set(process.listeners("unhandledRejection")) };
      const mod = await import("laz-perf/lib/node/laz-perf.js");
      const create = ((mod as { default?: unknown }).default ?? mod) as (o: object) => Promise<LazModule>;
      const m = await create({ wasmBinary: readFileSync(wasmPath()) });
      for (const l of process.listeners("uncaughtException")) if (!before.u.has(l)) process.removeListener("uncaughtException", l);
      for (const l of process.listeners("unhandledRejection")) if (!before.r.has(l)) process.removeListener("unhandledRejection", l);
      return m;
    })();
    lazModule.catch(() => (lazModule = null));
  }
  return lazModule;
}

export interface LasHeader {
  pointFormat: number;
  pointCount: number;
  scale: [number, number, number];
  offset: [number, number, number];
  created: string | null;
  software: string;
}

export function parseLasHeader(b: Uint8Array): LasHeader {
  if (b.length < 227 || String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) !== "LASF") throw new EprostorError("Datoteka ni LAS/LAZ (manjka »LASF«).");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const legacy = v.getUint32(107, true);
  const count = b[25]! >= 4 && b.length >= 255 ? Number(v.getBigUint64(247, true)) : legacy;
  const doy = v.getUint16(90, true), yr = v.getUint16(92, true);
  const f = (o: number) => v.getFloat64(o, true);
  const created = yr ? new Date(Date.UTC(yr, 0, doy)).toISOString().slice(0, 10) : null;
  return {
    pointFormat: b[104]! & 0x3f,
    pointCount: count || legacy,
    scale: [f(131), f(139), f(147)],
    offset: [f(155), f(163), f(171)],
    created,
    software: new TextDecoder("latin1").decode(b.subarray(58, 90)).replace(/\0+$/, "").trim(),
  };
}

/**
 * Pretvori točke DMR (sredine celic mreže) v okno rastra s celico cell.
 * Celice brez točke dobijo NaN.
 */
export function gridFromPoints(xs: Float64Array, ys: Float64Array, zs: Float64Array, n: number, bbox: [number, number, number, number], cell: number, url: string): RasterWindow {
  const originE = Math.floor(bbox[0] / cell) * cell, originN = Math.ceil(bbox[3] / cell) * cell;
  const width = Math.ceil((bbox[2] - originE) / cell), height = Math.ceil((originN - bbox[1]) / cell);
  const data = new Float32Array(width * height).fill(NaN);
  for (let i = 0; i < n; i++) {
    const c = Math.floor((xs[i]! - originE) / cell), r = Math.floor((originN - ys[i]!) / cell);
    if (c >= 0 && c < width && r >= 0 && r < height) data[r * width + c] = zs[i]!;
  }
  const info: TiffInfo = {
    width, height, bitsPerSample: 32, samplesPerPixel: 1, sampleFormat: 3, compression: 1, predictor: 1, rowsPerStrip: height,
    stripOffsets: [], stripByteCounts: [], originE, originN, pixelSize: cell, rasterType: 1, noData: null,
  };
  return { info, row0: 0, row1: height, data, url };
}

/** DMR lista (LAZ, ~4 MB): prenos v celoti, dekodiranje in izrez obsega v mrežo 0,5 m. */
export async function readDmr(f: RangeFetcher, url: string, bbox: [number, number, number, number]): Promise<{ window: RasterWindow; header: LasHeader }> {
  const bytes = await f.whole(url);
  const header = parseLasHeader(bytes);
  const M = await loadLaz();
  const ptr = M._malloc(bytes.length);
  M.HEAPU8.set(bytes, ptr);
  const zip = new M.LASZip();
  let pp = 0;
  try {
    zip.open(ptr, bytes.length);
    const count = zip.getCount(), len = zip.getPointLength();
    pp = M._malloc(len);
    let dv = new DataView(M.HEAPU8.buffer);
    const [sx, sy, sz] = header.scale, [ox, oy, oz] = header.offset;
    const cap = Math.max(16, Math.ceil(((bbox[2] - bbox[0]) / 0.5 + 2) * ((bbox[3] - bbox[1]) / 0.5 + 2)));
    const xs = new Float64Array(cap), ys = new Float64Array(cap), zs = new Float64Array(cap);
    let n = 0;
    for (let i = 0; i < count; i++) {
      zip.getPoint(pp);
      // Kopica WASM lahko med dekodiranjem zraste. Takrat je stari ArrayBuffer neveljaven.
      if (dv.buffer !== M.HEAPU8.buffer) dv = new DataView(M.HEAPU8.buffer);
      const x = dv.getInt32(pp, true) * sx + ox;
      if (x < bbox[0] || x > bbox[2]) continue;
      const y = dv.getInt32(pp + 4, true) * sy + oy;
      if (y < bbox[1] || y > bbox[3] || n >= cap) continue;
      xs[n] = x; ys[n] = y; zs[n] = dv.getInt32(pp + 8, true) * sz + oz;
      n++;
    }
    const cell = 0.5;
    return { window: gridFromPoints(xs, ys, zs, n, bbox, cell, url), header };
  } finally {
    zip.delete();
    if (pp) M._free(pp);
    M._free(ptr);
  }
}
