/**
 * Odjemalec za javni vpogled GURS (ipi.eprostor.gov.si): WFS 2.0 (kataster nepremičnin)
 * in javni-service-api (lastniki parcel). Brez avtentikacije; vljuden razmik med zahtevami.
 */
import { d96ToWgs84, looksLikeWgs84, wgs84ToD96 } from "./crs";
import {
  EprostorError,
  type AddressHit,
  type ClientOptions,
  type Feature,
  type FeatureCollection,
  type Ko,
  type LandUseShare,
  type Manager,
  type OwnerRight,
  type Parcel,
  type ParcelLandUse,
  type ParcelList,
  type ParcelListItem,
  type ParcelOwners,
  type ParcelRef,
} from "./types";

export const DEFAULT_BASE_URL = "https://ipi.eprostor.gov.si";
const WFS_PATH = "/wfs-si-gurs-kn/wfs";
const OWNERS_PATH = "/javni-service-api/v1/external/std-service/features";
const NS = "SI.GURS.KN";
const USER_AGENT = "eprostor-mcp/0.1 (+https://github.com/dz0ny/eprostor-mcp)";
const TIMEOUT_MS = 30_000;

/** CQL niz: 'x' z ujemanjem enojnih narekovajev (podvojitev). */
export function cqlQuote(s: string): string {
  return `'${String(s).replace(/'/g, "''")}'`;
}

type Props = Record<string, unknown>;

/** Dodatne možnosti zahteve (POST telo, glave). */
export interface FetchInit {
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  /** Časovna omejitev zahteve v ms (privzeto 30 s); težki servisi ARSO potrebujejo več. */
  timeoutMs?: number;
}

interface WfsParams {
  cql?: string;
  propertyName?: string[];
  count?: number;
  startIndex?: number;
  srsName?: string;
}

const PARCEL_PROPS = [
  "EID",
  "KO_ID",
  "NAZIV",
  "ST_PARCELE",
  "POVRSINA",
  "UPRAVNI_STATUSI_NAZIV_SL",
  "BONITETA",
  "E_CEN",
  "N_CEN",
  "DATUM_SYS",
  "GEOM",
];

const ADDRESS_PROPS = [
  "EID_HISNA_STEVILKA",
  "OBCINA_NAZIV",
  "NASELJE_NAZIV",
  "ULICA_NAZIV",
  "POSTNI_OKOLIS_SIFRA",
  "POSTNI_OKOLIS_NAZIV",
  "HS_STEVILKA",
  "HS_DODATEK",
  "E",
  "N",
  "KO_ID",
  "ST_STAVBE",
  "EID_STAVBA",
];

export class EprostorClient {
  private readonly fetchFn: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly baseUrl: string;
  /** Vrata za razmik med zahtevami: vsaka zahteva počaka na prejšnjo + minIntervalMs. */
  private gate: Promise<void> = Promise.resolve();
  private lastStart = 0;

  constructor(opts: ClientOptions = {}) {
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.minIntervalMs = opts.minIntervalMs ?? 200;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  }

  // ---------------------------------------------------------------- HTTP plast

  /** Počaka, da je od začetka prejšnje zahteve minilo vsaj minIntervalMs. */
  private async throttle(): Promise<void> {
    const slot = this.gate.then(async () => {
      const wait = this.lastStart + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastStart = Date.now();
    });
    this.gate = slot.catch(() => undefined);
    await slot;
  }

  /** Vljudno zadržan fetch (razmik, User-Agent, časovna omejitev). init: po želji POST telo. */
  private async fetchThrottled(url: string, accept: string, init: FetchInit = {}): Promise<Response> {
    await this.throttle();
    try {
      return await this.fetchFn(url, {
        method: init.method ?? "GET",
        body: init.body,
        headers: { "User-Agent": USER_AGENT, Accept: accept, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
      });
    } catch (err) {
      throw new EprostorError(`Zahteva ni uspela: ${(err as Error).message}`, url);
    }
  }

  private async request(url: string): Promise<{ status: number; text: string }> {
    const res = await this.fetchThrottled(url, "application/json");
    return { status: res.status, text: await res.text() };
  }

  /** JSON zahteva (GET ali POST z obrazcem) na poljubnem absolutnem URL-ju; vrne status, besedilo in razčlenjen JSON (ali null). */
  async fetchJson(url: string, init: FetchInit = {}): Promise<{ status: number; text: string; body: unknown }> {
    const res = await this.fetchThrottled(url, "application/json", init);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, text, body };
  }

  /** Binarni GET ali POST (npr. slika WMS) na poljubnem absolutnem URL-ju, z istim razmikom med zahtevami. */
  async fetchBinary(url: string, init: FetchInit = {}): Promise<{ status: number; bytes: Uint8Array; contentType: string }> {
    const res = await this.fetchThrottled(url, "image/png,*/*", init);
    return {
      status: res.status,
      bytes: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? "",
    };
  }

  private wfsUrl(typeName: string, p: WfsParams): string {
    const tn = typeName.includes(":") ? typeName : `${NS}:${typeName}`;
    const u = new URL(this.baseUrl + WFS_PATH);
    const q = u.searchParams;
    q.set("request", "GetFeature");
    q.set("version", "2.0.0");
    q.set("outputFormat", "application/json");
    q.set("typeName", tn);
    if (p.cql) q.set("cql_filter", p.cql);
    if (p.propertyName && p.propertyName.length) q.set("propertyName", p.propertyName.join(","));
    if (p.count != null) q.set("count", String(p.count));
    if (p.startIndex != null) q.set("startIndex", String(p.startIndex));
    if (p.srsName) q.set("srsName", p.srsName);
    return u.toString();
  }

  private describeUrl(typeName: string): string {
    const tn = typeName.includes(":") ? typeName : `${NS}:${typeName}`;
    return `${this.baseUrl}${WFS_PATH}?request=DescribeFeatureType&version=2.0.0&typeName=${encodeURIComponent(tn)}`;
  }

  /** Surov WFS GetFeature. typeName s predpono "SI.GURS.KN:" ali brez; sortBy za stabilno stranjenje. */
  async wfs<P extends Props = Props>(typeName: string, params: WfsParams & { sortBy?: string } = {}): Promise<FeatureCollection<P>> {
    return this.wfsRaw<P>(typeName, params);
  }

  /** Kot wfs(), a dovoli še sortBy (za stabilno stranjenje). */
  private async wfsRaw<P extends Props = Props>(
    typeName: string,
    params: WfsParams & { sortBy?: string } = {},
  ): Promise<FeatureCollection<P>> {
    let url = this.wfsUrl(typeName, params);
    if (params.sortBy) url += `&sortBy=${encodeURIComponent(params.sortBy)}`;
    const { status, text } = await this.request(url);
    const trimmed = text.trimStart();
    if (trimmed.startsWith("<?xml") || trimmed.startsWith("<ows:")) {
      const m = /<ows:ExceptionText>([\s\S]*?)<\/ows:ExceptionText>/.exec(trimmed);
      const msg = (m ? m[1] : "neznana napaka WFS").trim();
      throw new EprostorError(
        `WFS napaka (${typeName}): ${msg}`,
        `Preveri typeName in imena polj: ${this.describeUrl(typeName)}`,
      );
    }
    if (!trimmed.startsWith("{")) {
      throw new EprostorError(
        `WFS: nepričakovan odgovor (HTTP ${status}): ${trimmed.slice(0, 200)}`,
        url,
      );
    }
    let fc: FeatureCollection<P>;
    try {
      fc = JSON.parse(trimmed) as FeatureCollection<P>;
    } catch {
      throw new EprostorError(`WFS: odgovor ni veljaven JSON (HTTP ${status})`, url);
    }
    if (!Array.isArray(fc.features)) {
      throw new EprostorError(`WFS: odgovor brez "features" (HTTP ${status})`, url);
    }
    return fc;
  }

  // ---------------------------------------------------------------- KO

  async findKo(query: string | number): Promise<Ko[]> {
    const q = String(query).trim();
    const cql = /^\d+$/.test(q) ? `KO_ID=${q}` : `NAZIV ILIKE ${cqlQuote(`%${q}%`)}`;
    const fc = await this.wfs("KATASTRSKE_OBCINE", { cql, propertyName: ["KO_ID", "NAZIV"], count: 50 });
    return fc.features
      .map((f) => ({ koId: num(f.properties.KO_ID) ?? 0, naziv: str(f.properties.NAZIV) ?? "" }))
      .sort((a, b) => a.koId - b.koId);
  }

  async resolveKo(ko: string | number): Promise<Ko> {
    const q = String(ko).trim();
    const hits = await this.findKo(q);
    if (hits.length === 1) return hits[0]!;
    if (hits.length === 0) throw new EprostorError(`Katastrska občina "${q}" ni najdena.`);
    const exact = hits.filter((h) => h.naziv.toLowerCase() === q.toLowerCase());
    if (exact.length === 1) return exact[0]!;
    throw new EprostorError(
      `Katastrska občina "${q}" ni enolična (${hits.length} zadetkov).`,
      `Kandidati: ${hits.map((h) => `${h.koId} ${h.naziv}`).join("; ")}. Uporabi KO_ID.`,
    );
  }

  // ---------------------------------------------------------------- parcele

  private async parcelCql(ref: ParcelRef): Promise<string> {
    if (ref.eid) return `EID=${validEid(ref.eid)}`;
    if (ref.ko != null && ref.stParcele) {
      const koId = /^\d+$/.test(String(ref.ko).trim())
        ? Number(String(ref.ko).trim())
        : (await this.resolveKo(ref.ko)).koId;
      return `KO_ID=${koId} AND ST_PARCELE=${cqlQuote(ref.stParcele.trim())}`;
    }
    throw new EprostorError("Parcelo navedi z EID ali s KO (id/ime) in številko parcele.");
  }

  async resolveParcelEid(ref: ParcelRef): Promise<string> {
    if (ref.eid) return validEid(ref.eid);
    const cql = await this.parcelCql(ref);
    const fc = await this.wfs("PARCELE", { cql, propertyName: ["EID"], count: 2 });
    if (fc.features.length === 0) throw new EprostorError(`Parcela ${describeRef(ref)} ni najdena.`);
    return str(fc.features[0]!.properties.EID) ?? eidFromId(fc.features[0]!.id);
  }

  async getParcel(ref: ParcelRef, opts: { wgs84?: boolean } = {}): Promise<Parcel> {
    const cql = await this.parcelCql(ref);
    const fc = await this.wfs("PARCELE", {
      cql,
      propertyName: PARCEL_PROPS,
      count: 1,
      srsName: opts.wgs84 ? "EPSG:4326" : undefined,
    });
    const f = fc.features[0];
    if (!f) throw new EprostorError(`Parcela ${describeRef(ref)} ni najdena.`);
    const parcel = toParcel(f, !!opts.wgs84);
    const rpe = await this.wfs("PARCELE_X_RPE_OBCINE", {
      cql: `EID_PARCELA=${parcel.eid}`,
      propertyName: ["RPE_OBCINE_NAZIV"],
      count: 1,
    });
    parcel.obcina = str(rpe.features[0]?.properties.RPE_OBCINE_NAZIV) ?? null;
    return parcel;
  }

  async getParcelLandUse(ref: ParcelRef): Promise<ParcelLandUse> {
    const eid = await this.resolveParcelEid(ref);
    const cql = `EID_PARCELA=${eid}`;
    const [dr, nr, pr, gg, bon] = await Promise.all([
      this.wfs("PARCELE_X_DEJANSKE_RABE", { cql, count: 100 }),
      this.wfs("PARCELE_X_NAMENSKE_RABE", { cql, count: 100 }),
      this.wfs("PARCELE_X_POSEBNI_REZIMI", { cql, count: 100 }),
      this.wfs("PARCELE_X_GOZDNO_GOSP_OBM", { cql, count: 100 }),
      this.wfs("PARCELE_X_BONITETE", { cql, count: 100 }),
    ]);
    return {
      eid,
      dejanskaRaba: dr.features.map((f) => dejanskaRaba(f.properties)),
      namenskaRaba: nr.features.map((f) => ({
        naziv: str(f.properties.VRSTA_NAMENSKE_RABE_NAZIV_SL) ?? "",
        sifra: code(f.properties.VRSTA_NAMENSKE_RABE_SIFRA),
        delez: num(f.properties.DELEZ),
      })),
      posebniRezimi: pr.features.map((f) => ({
        naziv: str(f.properties.VRSTE_DEJANSKE_RABE_NAZIV_SL) ?? "",
        sifra: code(f.properties.VRSTE_DEJANSKE_RABE_SIFRA),
        delez: num(f.properties.DELEZ),
      })),
      gozdnoGospodarsko: gg.features.map((f) => ({
        odprtost: f.properties.ODPRTOST ?? null,
        rastiscniKoeficient: f.properties.RASTISCNI_KOEFICIENT ?? null,
      })),
      bonitete: bon.features.map((f) => ({
        boniteta: num(f.properties.BONITETA),
        povrsina: num(f.properties.POVRSINA),
      })),
    };
  }

  async getParcelOwners(ref: ParcelRef): Promise<ParcelOwners> {
    const eid = await this.resolveParcelEid(ref);
    const u = new URL(this.baseUrl + OWNERS_PATH);
    u.searchParams.set("featureType", "JAVNI_SERVIS_LASTNIKI_PARCELE.JSON");
    u.searchParams.set("filter", eid);
    const url = u.toString();
    const { status, text } = await this.request(url);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new EprostorError(`Lastniki: nepričakovan odgovor (HTTP ${status}): ${text.slice(0, 200)}`, url);
    }
    if (status >= 400) {
      const msg = (body as { message?: string })?.message ?? `HTTP ${status}`;
      throw new EprostorError(`Lastniki (EID ${eid}): ${msg}`, url);
    }
    const rows = ((body as { pravice?: unknown[] })?.pravice ?? []) as Props[];
    const first = rows[0];
    const pravice: OwnerRight[] = rows.map((r) => ({
      delez: str(r.delez) ?? "",
      status: str(r.status_lastnika) ?? "",
      imetniki: ((r.imetniki as Props[] | undefined) ?? []).map((i) => ({
        naziv: str(i.ime_naziv) ?? "",
        naslov: nullish(str(i.naslov), ["ni_podatka", "/"]),
        maticna: nullish(str(i.ms_osebe_nep), ["/", "ni_podatka"]),
      })),
    }));
    return {
      eid,
      koId: first ? num(first.ko_id) : null,
      stParcele: first ? str(first.st_parcele) : null,
      pravice,
    };
  }

  async getParcelManagers(ref: ParcelRef): Promise<Manager[]> {
    const eid = await this.resolveParcelEid(ref);
    const fc = await this.wfs("PARCELE_UPRAVLJAVCI", {
      cql: `EID_PARCELA=${eid}`,
      propertyName: ["NAZIV", "NASLOV", "MS_OSEBE", "STATUS"],
      count: 100,
    });
    return fc.features.map((f) => ({
      naziv: str(f.properties.NAZIV) ?? "",
      naslov: nullish(str(f.properties.NASLOV), ["ni_podatka", "/"]),
      maticna: nullish(str(f.properties.MS_OSEBE), ["/", "ni_podatka"]),
      status: str(f.properties.STATUS),
    }));
  }

  async getParcelAtPoint(x: number, y: number, opts: { wgs84?: boolean } = {}): Promise<Parcel[]> {
    let e = x, n = y;
    if (looksLikeWgs84(x, y)) ({ e, n } = wgs84ToD96(x, y));
    const fc = await this.wfs("PARCELE", {
      cql: `INTERSECTS(GEOM, POINT(${fmt(e)} ${fmt(n)}))`,
      propertyName: PARCEL_PROPS,
      count: 20,
      srsName: opts.wgs84 ? "EPSG:4326" : undefined,
    });
    const parcels = fc.features.map((f) => toParcel(f, !!opts.wgs84));
    for (const p of parcels) {
      const rpe = await this.wfs("PARCELE_X_RPE_OBCINE", {
        cql: `EID_PARCELA=${p.eid}`,
        propertyName: ["RPE_OBCINE_NAZIV"],
        count: 1,
      });
      p.obcina = str(rpe.features[0]?.properties.RPE_OBCINE_NAZIV) ?? null;
    }
    return parcels;
  }

  // ---------------------------------------------------------------- naslovi

  async findAddress(q: {
    naselje: string;
    hisnaStevilka: string | number;
    ulica?: string;
    limit?: number;
  }): Promise<AddressHit[]> {
    const limit = Math.max(1, Math.min(q.limit ?? 5, 100));
    const hs = parseHisnaStevilka(q.hisnaStevilka);
    const parts = [`NASELJE_NAZIV ILIKE ${cqlQuote(q.naselje.trim())}`, `HS_STEVILKA=${hs.stevilka}`];
    if (hs.dodatek) parts.push(`HS_DODATEK=${cqlQuote(hs.dodatek)}`);
    if (q.ulica && q.ulica.trim()) parts.push(`ULICA_NAZIV ILIKE ${cqlQuote(`%${q.ulica.trim()}%`)}`);
    const fc = await this.wfs("NASLOVI_HS", { cql: parts.join(" AND "), propertyName: ADDRESS_PROPS, count: limit });
    const hits: AddressHit[] = [];
    for (const f of fc.features) {
      const p = f.properties;
      const e = num(p.E), n = num(p.N);
      const point = e != null && n != null ? { e, n } : null;
      const eidStavba = str(p.EID_STAVBA);
      const hit: AddressHit = {
        eidHisnaStevilka: str(p.EID_HISNA_STEVILKA) ?? eidFromId(f.id),
        naselje: str(p.NASELJE_NAZIV) ?? "",
        ulica: str(p.ULICA_NAZIV),
        hisnaStevilka: `${str(p.HS_STEVILKA) ?? ""}${str(p.HS_DODATEK) ?? ""}`,
        obcina: str(p.OBCINA_NAZIV),
        posta: [str(p.POSTNI_OKOLIS_SIFRA), str(p.POSTNI_OKOLIS_NAZIV)].filter(Boolean).join(" ") || null,
        koId: num(p.KO_ID),
        stStavbe: num(p.ST_STAVBE),
        eidStavba,
        point,
        pointWgs84: point ? d96ToWgs84(point.e, point.n) : null,
        parcele: [],
      };
      if (eidStavba) {
        const sp = await this.wfs("STAVBE_PARCELE", {
          cql: `EID_STAVBA=${eidStavba}`,
          propertyName: ["EID_PARCELA", "KO_ID", "ST_PARCELE"],
          count: 100,
        });
        hit.parcele = sp.features
          .map((s) => ({
            eid: str(s.properties.EID_PARCELA) ?? "",
            koId: num(s.properties.KO_ID) ?? 0,
            stParcele: str(s.properties.ST_PARCELE) ?? "",
          }))
          .filter((x) => x.eid);
      }
      hits.push(hit);
    }
    return hits;
  }

  // ---------------------------------------------------------------- seznam

  async listParcels(ko: string | number, opts: { limit?: number; offset?: number } = {}): Promise<ParcelList> {
    const koRec = await this.resolveKo(ko);
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 5000));
    const offset = Math.max(0, opts.offset ?? 0);
    const fc = await this.wfsRaw("PARCELE", {
      cql: `KO_ID=${koRec.koId}`,
      propertyName: ["EID", "ST_PARCELE", "POVRSINA", "E_CEN", "N_CEN"],
      count: limit,
      startIndex: offset,
      sortBy: "ST_PARCELE",
    });
    const items: ParcelListItem[] = fc.features.map((f) => {
      const e = num(f.properties.E_CEN), n = num(f.properties.N_CEN);
      return {
        eid: str(f.properties.EID) ?? eidFromId(f.id),
        stParcele: str(f.properties.ST_PARCELE) ?? "",
        povrsina: num(f.properties.POVRSINA) ?? 0,
        centroid: e != null && n != null ? { e, n } : null,
      };
    });
    const total =
      num(fc.numberMatched) ?? (typeof fc.totalFeatures === "number" ? fc.totalFeatures : offset + items.length);
    return {
      koId: koRec.koId,
      koNaziv: koRec.naziv,
      total,
      offset,
      count: items.length,
      hasMore: offset + items.length < total,
      items,
    };
  }
}

// ------------------------------------------------------------------ pomožne

function str(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function code(v: unknown): string | number | null {
  if (v == null || v === "") return null;
  return typeof v === "number" ? v : String(v);
}

function nullish(v: string | null, sentinels: string[]): string | null {
  if (v == null) return null;
  return sentinels.includes(v.toLowerCase()) ? null : v;
}

function fmt(x: number): string {
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}

function validEid(eid: string): string {
  const s = String(eid).trim();
  if (!/^\d{10,25}$/.test(s)) throw new EprostorError(`Neveljaven EID: "${eid}" (pričakovano samo števke).`);
  return s;
}

/** "PARCELE.100100000273784428" → "100100000273784428" */
function eidFromId(id: string | undefined): string {
  if (!id) return "";
  const i = id.lastIndexOf(".");
  return i >= 0 ? id.slice(i + 1) : id;
}

function describeRef(ref: ParcelRef): string {
  return ref.eid ? `EID ${ref.eid}` : `KO ${ref.ko} št. ${ref.stParcele}`;
}

/** "55A" → { stevilka: 55, dodatek: "A" }; "55" → { stevilka: 55, dodatek: null } */
export function parseHisnaStevilka(v: string | number): { stevilka: number; dodatek: string | null } {
  const s = String(v).trim();
  const m = /^(\d+)\s*([A-Za-zČŠŽčšž])?$/.exec(s);
  if (!m) throw new EprostorError(`Neveljavna hišna številka: "${s}" (pričakovano npr. 55 ali 55A).`);
  return { stevilka: Number(m[1]), dodatek: m[2] ? m[2].toUpperCase() : null };
}

function dejanskaRaba(p: Props): LandUseShare {
  // Polja so predponirana: KG_/PO_/ST_/IN_/IN1_/IN2_..._VRSTA_DEJANSKE_RABE_{SIFRA,NAZIV}; vzamemo prvo ne-null šifro.
  for (const k of Object.keys(p)) {
    const m = /^(\w+?)_VRSTA_DEJANSKE_RABE_SIFRA$/.exec(k);
    if (m && p[k] != null) {
      const naziv = p[`${m[1]}_VRSTA_DEJANSKE_RABE_NAZIV`] ?? p[`${m[1]}_VRSTA_DEJANSKE_RABE_NAZIV_SL`];
      return { naziv: str(naziv) ?? "", sifra: code(p[k]), delez: num(p.DELEZ) };
    }
  }
  return {
    naziv: str(p.DEJANSKE_RABE_NAZIV) ?? str(p.DEJANSKE_RABE_NAZIV_SL) ?? "",
    sifra: code(p.DEJANSKE_RABE_SIFRA),
    delez: num(p.DELEZ),
  };
}

function toParcel(f: Feature<Props>, wgs84: boolean): Parcel {
  const p = f.properties;
  const eid = str(p.EID) ?? str(p.EID_PARCELA) ?? eidFromId(f.id);
  let centroid: { e: number; n: number } | null = null;
  const ec = num(p.E_CEN), nc = num(p.N_CEN);
  if (ec != null && nc != null) centroid = { e: ec, n: nc };
  else if (f.bbox && f.bbox.length >= 4) {
    const mx = (f.bbox[0]! + f.bbox[2]!) / 2, my = (f.bbox[1]! + f.bbox[3]!) / 2;
    // Pri srsName=EPSG:4326 je bbox [minLon, minLat, maxLon, maxLat].
    centroid = wgs84 ? wgs84ToD96(my, mx) : { e: round2(mx), n: round2(my) };
  }
  return {
    eid,
    koId: num(p.KO_ID) ?? 0,
    koNaziv: (str(p.NAZIV) ?? "").replace(/^\d+\s+/, ""),
    stParcele: str(p.ST_PARCELE) ?? "",
    povrsina: num(p.POVRSINA) ?? 0,
    upravniStatus: str(p.UPRAVNI_STATUSI_NAZIV_SL),
    boniteta: num(p.BONITETA),
    obcina: null,
    centroid,
    centroidWgs84: centroid ? d96ToWgs84(centroid.e, centroid.n) : null,
    geometry: f.geometry ?? null,
    datumSys: str(p.DATUM_SYS),
  };
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
