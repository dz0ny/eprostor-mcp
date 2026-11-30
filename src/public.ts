/**
 * Javni lastniki in upravljavci parcel po KO. Vir je javni del katastra GURS (WFS).
 * Le pravne osebe in upravljavci. Fizičnih oseb ni.
 * Razredi lastnikov sledijo aplikaciji Gozdar (dz0ny/gozdar). Dodana sta javno dobro in družbena lastnina.
 */
import { DEFAULT_BASE_URL, type EprostorClient } from "./client";
import { expandBbox, imageSize, isoLocalTime, parcelStyleRequest, renderMap, type Annotation, type Bbox, type MapResult, type ParcelStyleGroup } from "./map";
import { EprostorError, type Feature, type Ko } from "./types";

export type OwnerClass = "drzava" | "obcina" | "javno_dobro" | "druzbena" | "podjetje";
export type ParcelClass = OwnerClass | "samo_upravljavec";

/** Prednost razreda pri solastnini različnih razredov (prvi zmaga). */
export const OWNER_CLASSES: OwnerClass[] = ["drzava", "javno_dobro", "obcina", "druzbena", "podjetje"];
export const PARCEL_CLASSES: ParcelClass[] = [...OWNER_CLASSES, "samo_upravljavec"];

export const CLASS_INFO: Record<ParcelClass, { label: string; legend: string; color: string }> = {
  drzava: { label: "Država (RS)", legend: "Država (RS)", color: "#1565C0" },
  obcina: { label: "Občina", legend: "Občina", color: "#2E7D32" },
  javno_dobro: { label: "Javno dobro", legend: "Javno dobro", color: "#8E24AA" },
  druzbena: { label: "Družbena lastnina", legend: "Družbena lastnina", color: "#6D4C41" },
  podjetje: { label: "Podjetje / druga pravna oseba", legend: "Druge pravne osebe", color: "#EF6C00" },
  samo_upravljavec: { label: "Samo upravljavec (lastnik ni med pravnimi osebami)", legend: "Samo upravljavec", color: "#757575" },
};

/** Barve obrob za upravljavce (črtkano, brez polnila). Ločene so od barv razredov lastnikov. */
export const MANAGER_COLORS = ["#FFD600", "#00E5FF", "#FF1744", "#F50057", "#76FF03", "#FFFFFF"];

export const WFS_URL = `${DEFAULT_BASE_URL}/wfs-si-gurs-kn/wfs`;
export const PUBLIC_NOTE =
  "Prikazane so le pravne osebe in upravljavci (javni del katastra); fizične osebe niso prikazane.";
const PAGE = 5000;
const MAX_BBOX_KOS = 4;
/** Rob okoli izreza v m: tam parcele še pobarvamo, da so robne parcele pobarvane do roba slike. */
const BBOX_MARGIN_M = 300;

export interface PublicOwner {
  naziv: string;
  maticna: string | null;
  naslov: string | null;
  cls: OwnerClass;
  status: string | null;
  opomba?: string;
}

export interface PublicManager {
  naziv: string;
  short: string;
  maticna: string | null;
  naslov: string | null;
  status: string | null;
  upravniAkt: string | null;
  datumVpisa: string | null;
}

export interface PublicParcel {
  eid: string;
  koId: number;
  stParcele: string;
  povrsina: number | null;
  centroid: { e: number; n: number } | null;
  owners: PublicOwner[];
  managers: PublicManager[];
  /** Razred parcele (pri solastnini po prednosti OWNER_CLASSES). */
  cls: ParcelClass;
  /** Vsi razredi lastnikov na parceli. */
  classes: OwnerClass[];
}

export interface BuildingPartOwner {
  naziv: string;
  maticna: string | null;
  cls: OwnerClass;
  stStavbe: number | null;
  stDelaStavbe: number | null;
  eidStavba: string | null;
  eidDelStavbe: string | null;
}

export interface Aggregates {
  parcels: number;
  areaM2: number;
  byClass: { cls: ParcelClass; label: string; parcels: number; areaM2: number }[];
  byOwner: { naziv: string; cls: OwnerClass; opomba?: string; parcels: number; areaM2: number }[];
  byManager: { short: string; naziv: string; parcels: number; areaM2: number; statuses: Record<string, number> }[];
}

export interface PublicListOptions {
  ko: string | number;
  ownerQuery?: string | string[];
  managerQuery?: string | string[];
  classes?: ParcelClass[];
  includeManagers?: boolean;
  /** Seznam parcel (privzeto true; summary() ga izpusti). */
  includeItems?: boolean;
  includeBuildingParts?: boolean;
  limit?: number;
  offset?: number;
}

export interface PublicResult extends Aggregates {
  koId: number;
  koNaziv: string;
  filters: { owner: string[]; manager: string[]; classes: ParcelClass[] | null; includeManagers: boolean };
  matchedOwners: string[];
  matchedManagers: string[];
  total: number;
  offset: number;
  count: number;
  hasMore: boolean;
  items?: PublicParcel[];
  buildingParts: { count: number; byOwner: { naziv: string; parts: number }[]; items?: BuildingPartOwner[] };
  sources: string[];
  queriedAt: string;
}

interface KoData {
  ko: Ko;
  bbox: Bbox | null;
  parcels: PublicParcel[];
  buildingParts: BuildingPartOwner[];
  sources: string[];
  queriedAt: string;
}

// ------------------------------------------------------------------ čiste pomožne (izvožene za teste)

const up = (s: string) => s.toLocaleUpperCase("sl");

/** Razred lastnika po nazivu. Pravila Gozdar: RS je država, OBČIN je občina, drugo je podjetje. Dodana sta javno dobro in družbena lastnina. */
export function classifyOwner(name: string): OwnerClass {
  const n = up(name.trim());
  if (n.startsWith("JAVNO DOBRO")) return "javno_dobro";
  if (n.startsWith("DRUŽBENA LASTNINA")) return "druzbena";
  if (n.includes("REPUBLIKA SLOVENIJA")) return "drzava";
  if (n.includes("OBČIN")) return "obcina";
  return "podjetje";
}

/** Opomba k lastniku, npr. »v lasti RS« pri »Javno dobro v lasti Republike Slovenije«. */
export function ownerNote(name: string): string | undefined {
  const n = up(name);
  if (n.startsWith("JAVNO DOBRO") && /REPUBLIK[AE] SLOVENIJ[AE]/.test(n)) return "v lasti RS";
  return undefined;
}

const MANAGER_SHORT: [RegExp, string][] = [
  [/DIREKCIJA (REPUBLIKE SLOVENIJE|RS) ZA INFRASTRUKTURO/, "DRSI"],
  [/SLOVENSKI DRŽAVNI GOZDOVI/, "SiDG"],
  [/SKLAD KMETIJSKIH ZEMLJIŠČ IN GOZDOV/, "Sklad KZG"],
  [/DIREKCIJA (REPUBLIKE SLOVENIJE|RS) ZA VODE/, "DRSV"],
  [/MINISTRSTVO ZA NOTRANJE ZADEVE|^MNZ\b/, "MNZ"],
  [/MINISTRSTVO ZA OBRAMBO/, "MO"],
  [/DRUŽBA ZA AVTOCESTE|^DARS\b/, "DARS"],
];

/** Kratka oznaka upravljavca (DRSI, SiDG, Sklad KZG, DRSV, MNZ, Občina …). Neznane vrne nespremenjene. */
export function shortManager(name: string): string {
  const n = up(name.trim());
  for (const [re, s] of MANAGER_SHORT) if (re.test(n)) return s;
  const m = /^(MESTNA )?OBČINA (.+)$/.exec(n);
  if (m) {
    const place = m[2]!.toLocaleLowerCase("sl").replace(/^\p{L}/u, (c) => c.toLocaleUpperCase("sl"));
    return `${m[1] ? "Mestna občina" : "Občina"} ${place}`;
  }
  return name.trim();
}

/** Primerjava brez razlik v velikosti črk in strešicah (č = c). */
export function normalizeName(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Ali se kateri od nizov ujema s katero od poizvedb (podniz, kot ILIKE '%q%'). */
export function matchesAny(queries: string[], ...names: (string | null | undefined)[]): boolean {
  const ns = names.filter((x): x is string => !!x).map(normalizeName);
  return queries.some((q) => {
    const nq = normalizeName(q);
    return nq !== "" && ns.some((n) => n.includes(nq));
  });
}

/** Razred parcele iz razredov lastnikov (prednost OWNER_CLASSES). Brez lastnika, a z upravljavcem: samo_upravljavec. */
export function parcelClass(owners: { cls: OwnerClass }[]): ParcelClass {
  for (const c of OWNER_CLASSES) if (owners.some((o) => o.cls === c)) return c;
  return "samo_upravljavec";
}

/** Zbirniki. Parcela šteje enkrat v razredu in enkrat pri vsakem (so)lastniku in upravljavcu; površina je cela parcela. */
export function aggregate(rows: PublicParcel[]): Aggregates {
  const area = (p: PublicParcel) => p.povrsina ?? 0;
  const byClass = new Map<ParcelClass, { parcels: number; areaM2: number }>();
  const byOwner = new Map<string, { naziv: string; cls: OwnerClass; opomba?: string; parcels: number; areaM2: number }>();
  const byManager = new Map<string, { short: string; naziv: string; parcels: number; areaM2: number; statuses: Record<string, number> }>();
  let total = 0;
  for (const p of rows) {
    total += area(p);
    const c = byClass.get(p.cls) ?? { parcels: 0, areaM2: 0 };
    c.parcels++; c.areaM2 += area(p);
    byClass.set(p.cls, c);
    for (const naziv of new Set(p.owners.map((o) => o.naziv))) {
      const o = p.owners.find((x) => x.naziv === naziv)!;
      const r = byOwner.get(naziv) ?? { naziv, cls: o.cls, ...(o.opomba ? { opomba: o.opomba } : {}), parcels: 0, areaM2: 0 };
      r.parcels++; r.areaM2 += area(p);
      byOwner.set(naziv, r);
    }
    const seen = new Set<string>();
    for (const m of p.managers) {
      const r = byManager.get(m.naziv) ?? { short: m.short, naziv: m.naziv, parcels: 0, areaM2: 0, statuses: {} };
      const st = m.status ?? "neznan";
      r.statuses[st] = (r.statuses[st] ?? 0) + 1;
      if (!seen.has(m.naziv)) { r.parcels++; r.areaM2 += area(p); seen.add(m.naziv); }
      byManager.set(m.naziv, r);
    }
  }
  const desc = <T extends { parcels: number; areaM2: number }>(a: T, b: T) => b.parcels - a.parcels || b.areaM2 - a.areaM2;
  return {
    parcels: rows.length,
    areaM2: total,
    byClass: PARCEL_CLASSES.filter((c) => byClass.has(c)).map((c) => ({ cls: c, label: CLASS_INFO[c].label, ...byClass.get(c)! })),
    byOwner: [...byOwner.values()].sort(desc),
    byManager: [...byManager.values()].sort(desc),
  };
}

/** Naravno razvrščanje številk parcel (»610/9« pred »610/10«). */
export function compareParcelNo(a: string, b: string): number {
  return a.localeCompare(b, "sl", { numeric: true });
}

type AreaRec = { stParcele: string; povrsina: number | null; centroid: { e: number; n: number } | null };
type ActRec = { upravniAkt: string | null; datumVpisa: string | null; status: string | null };

/** Združi vrstice WFS v parcele. Izvoženo za teste (brez omrežja). */
export function buildParcels(
  koId: number,
  ownerRows: Record<string, unknown>[],
  managerRows: Record<string, unknown>[],
  areas: Map<string, AreaRec>,
  acts: Map<string, ActRec[]> = new Map(),
): { parcels: PublicParcel[]; buildingParts: BuildingPartOwner[] } {
  const map = new Map<string, PublicParcel>();
  const buildingParts: BuildingPartOwner[] = [];
  const get = (eid: string, st: string | null, e: unknown, n: unknown) => {
    let p = map.get(eid);
    if (!p) {
      const a = areas.get(eid);
      const ce = num(e), cn = num(n);
      p = {
        eid,
        koId,
        stParcele: a?.stParcele ?? st ?? "",
        povrsina: a?.povrsina ?? null,
        centroid: a?.centroid ?? (ce != null && cn != null ? { e: ce, n: cn } : null),
        owners: [],
        managers: [],
        cls: "samo_upravljavec",
        classes: [],
      };
      map.set(eid, p);
    }
    return p;
  };
  for (const r of ownerRows) {
    const naziv = str(r.NAZIV) ?? "";
    const cls = classifyOwner(naziv);
    const eid = str(r.EID_PARCELA);
    if (!eid) {
      buildingParts.push({ naziv, maticna: str(r.MS_OSEBE), cls, stStavbe: num(r.ST_STAVBE), stDelaStavbe: num(r.ST_DELA_STAVBE), eidStavba: str(r.EID_STAVBA), eidDelStavbe: str(r.EID_DEL_STAVBE) });
      continue;
    }
    const p = get(eid, str(r.ST_PARCELE), r.E_CEN, r.N_CEN);
    if (p.owners.some((o) => o.naziv === naziv && o.maticna === str(r.MS_OSEBE))) continue;
    const opomba = ownerNote(naziv);
    p.owners.push({ naziv, maticna: str(r.MS_OSEBE), naslov: str(r.NASLOV), cls, status: str(r.STATUS_LASTNIKA), ...(opomba ? { opomba } : {}) });
  }
  for (const r of managerRows) {
    const eid = str(r.EID_PARCELA);
    if (!eid) continue;
    const p = get(eid, str(r.ST_PARCELE), null, null);
    const naziv = str(r.NAZIV) ?? "";
    const status = str(r.STATUS);
    const cands = acts.get(`${eid}|${str(r.OSEBA_ID) ?? ""}`) ?? [];
    const act = cands.find((a) => a.status === status) ?? cands[0];
    p.managers.push({
      naziv,
      short: shortManager(naziv),
      maticna: str(r.MS_OSEBE),
      naslov: str(r.NASLOV),
      status,
      upravniAkt: act?.upravniAkt ?? null,
      datumVpisa: act?.datumVpisa ?? null,
    });
  }
  for (const p of map.values()) {
    p.classes = OWNER_CLASSES.filter((c) => p.owners.some((o) => o.cls === c));
    p.cls = parcelClass(p.owners);
  }
  const parcels = [...map.values()].sort((a, b) => compareParcelNo(a.stParcele, b.stParcele));
  return { parcels, buildingParts };
}

/** Izbor parcel po filtrih (razredi, lastnik, upravljavec). */
export function filterParcels(
  rows: PublicParcel[],
  f: { owner?: string[]; manager?: string[]; classes?: ParcelClass[] | null; includeManagers?: boolean },
): PublicParcel[] {
  let out = rows;
  const owner = f.owner ?? [], manager = f.manager ?? [];
  if (f.includeManagers === false && manager.length === 0) {
    out = out.filter((p) => p.owners.length > 0).map((p) => ({ ...p, managers: [] }));
  }
  if (f.classes && f.classes.length) out = out.filter((p) => f.classes!.includes(p.cls) || p.classes.some((c) => f.classes!.includes(c)));
  if (owner.length) out = out.filter((p) => p.owners.some((o) => matchesAny(owner, o.naziv)));
  if (manager.length) out = out.filter((p) => p.managers.some((m) => matchesAny(manager, m.naziv, m.short)));
  return out;
}

// ------------------------------------------------------------------ odjemalec

export class PublicOwnersClient {
  private readonly cache = new Map<number, Promise<KoData>>();

  constructor(private readonly client: EprostorClient) {}

  /** Vse vrstice sloja za CQL. Pri več kot 5000 vrsticah stranimo s sortBy. */
  private async fetchAll(type: string, cql: string, sortBy: string, propertyName?: string[]): Promise<Feature<Record<string, unknown>>[]> {
    const first = await this.client.wfs(type, { cql, propertyName, count: PAGE });
    if (first.features.length < PAGE) return first.features;
    const out: Feature<Record<string, unknown>>[] = [];
    for (let start = 0; ; start += PAGE) {
      const fc = await this.client.wfs(type, { cql, propertyName, count: PAGE, startIndex: start, sortBy });
      out.push(...fc.features);
      if (fc.features.length < PAGE) return out;
    }
  }

  /** KO po KO_ID ali imenu, z obsegom (bbox iz KATASTRSKE_OBCINE). */
  async koWithBbox(ko: string | number): Promise<{ ko: Ko; bbox: Bbox | null }> {
    const q = String(ko).trim();
    const koId = /^\d+$/.test(q) ? Number(q) : (await this.client.resolveKo(q)).koId;
    const fc = await this.client.wfs("KATASTRSKE_OBCINE", { cql: `KO_ID=${koId}`, propertyName: ["KO_ID", "NAZIV"], count: 1 });
    const f = fc.features[0];
    if (!f) throw new EprostorError(`Katastrska občina ${koId} ni najdena.`);
    const b = f.bbox && f.bbox.length >= 4 ? (f.bbox.slice(0, 4) as Bbox) : null;
    return { ko: { koId, naziv: str(f.properties.NAZIV) ?? "" }, bbox: b };
  }

  /** KO, ki sekajo obseg (EPSG:3794). */
  async kosInBbox(b: Bbox): Promise<Ko[]> {
    const fc = await this.client.wfs("KATASTRSKE_OBCINE", { cql: `BBOX(GEOM, ${b.join(", ")})`, propertyName: ["KO_ID", "NAZIV"], count: 20 });
    return fc.features.map((f) => ({ koId: num(f.properties.KO_ID) ?? 0, naziv: str(f.properties.NAZIV) ?? "" })).filter((k) => k.koId > 0);
  }

  /** Naloži in predpomni javne lastnike, upravljavce in površine za KO. */
  async loadKo(ko: string | number): Promise<KoData> {
    const q = String(ko).trim();
    const koId = /^\d+$/.test(q) ? Number(q) : (await this.client.resolveKo(q)).koId;
    let p = this.cache.get(koId);
    if (!p) {
      p = this.loadKoUncached(koId);
      this.cache.set(koId, p);
      p.catch(() => this.cache.delete(koId));
    }
    return p;
  }

  private async loadKoUncached(koId: number): Promise<KoData> {
    const { ko: koRec, bbox } = await this.koWithBbox(koId);
    const cql = `KO_ID=${koRec.koId}`;
    const [owners, managers, links, parcels] = await Promise.all([
      this.fetchAll("LASTNISTVO_PRAVNIH_OSEB", cql, "FEATUREID"),
      this.fetchAll("PARCELE_UPRAVLJAVCI", cql, "FEATUREID"),
      this.fetchAll("UPRAVLJAVCI_X_PARCELE", cql, "FEATUREID", ["UPRAVLJAVEC_ID", "EID_PARCELA", "UPRAVNI_AKT", "DATUM_VPISA", "STATUS_UPRAVLJAVCA_NAZIV_SL"]),
      this.fetchAll("PARCELE", cql, "EID", ["EID", "ST_PARCELE", "POVRSINA", "E_CEN", "N_CEN"]),
    ]);
    // UPRAVLJAVCI_X_PARCELE ima UPRAVLJAVEC_ID, PARCELE_UPRAVLJAVCI pa OSEBA_ID. Povezavo da sloj UPRAVLJAVCI.
    const ids = [...new Set(links.map((f) => num(f.properties.UPRAVLJAVEC_ID)).filter((x): x is number => x != null))];
    const idToOseba = new Map<number, string>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const fc = await this.client.wfs("UPRAVLJAVCI", { cql: `UPRAVLJAVEC_ID IN (${chunk.join(",")})`, propertyName: ["UPRAVLJAVEC_ID", "OSEBA_ID"], count: chunk.length });
      for (const f of fc.features) {
        const id = num(f.properties.UPRAVLJAVEC_ID), os = str(f.properties.OSEBA_ID);
        if (id != null && os) idToOseba.set(id, os);
      }
    }
    const acts = new Map<string, ActRec[]>();
    for (const f of links) {
      const os = idToOseba.get(num(f.properties.UPRAVLJAVEC_ID) ?? -1);
      const eid = str(f.properties.EID_PARCELA);
      if (!os || !eid) continue;
      const k = `${eid}|${os}`;
      const list = acts.get(k) ?? [];
      list.push({ upravniAkt: str(f.properties.UPRAVNI_AKT), datumVpisa: str(f.properties.DATUM_VPISA)?.slice(0, 10) ?? null, status: str(f.properties.STATUS_UPRAVLJAVCA_NAZIV_SL) });
      acts.set(k, list);
    }
    const areas = new Map<string, AreaRec>();
    for (const f of parcels) {
      const eid = str(f.properties.EID);
      if (!eid) continue;
      const e = num(f.properties.E_CEN), n = num(f.properties.N_CEN);
      areas.set(eid, { stParcele: str(f.properties.ST_PARCELE) ?? "", povrsina: num(f.properties.POVRSINA), centroid: e != null && n != null ? { e, n } : null });
    }
    const built = buildParcels(koRec.koId, owners.map((f) => f.properties), managers.map((f) => f.properties), areas, acts);
    const src = (t: string) => `${WFS_URL}?request=GetFeature&version=2.0.0&outputFormat=application/json&typeName=SI.GURS.KN:${t}&cql_filter=${encodeURIComponent(cql)}`;
    return {
      ko: koRec,
      bbox,
      ...built,
      sources: [
        ...["LASTNISTVO_PRAVNIH_OSEB", "PARCELE_UPRAVLJAVCI", "UPRAVLJAVCI_X_PARCELE", "PARCELE"].map(src),
        `${WFS_URL}?request=GetFeature&version=2.0.0&outputFormat=application/json&typeName=SI.GURS.KN:UPRAVLJAVCI&cql_filter=UPRAVLJAVEC_ID IN (${ids.length} ID-jev)`,
      ],
      queriedAt: isoLocalTime(),
    };
  }

  /** Javne parcele v KO z zbirniki. Filtri: lastnik, upravljavec, razredi. */
  async listPublicParcels(o: PublicListOptions): Promise<PublicResult> {
    for (const c of o.classes ?? []) if (!PARCEL_CLASSES.includes(c)) throw new EprostorError(`Neznan razred »${c}« (dovoljeno: ${PARCEL_CLASSES.join(", ")}).`);
    const d = await this.loadKo(o.ko);
    const owner = asList(o.ownerQuery), manager = asList(o.managerQuery);
    const includeManagers = o.includeManagers ?? true;
    const rows = filterParcels(d.parcels, { owner, manager, classes: o.classes ?? null, includeManagers });
    const agg = aggregate(rows);
    const limit = Math.max(1, Math.min(o.limit ?? 1000, 5000));
    const offset = Math.max(0, o.offset ?? 0);
    const withItems = o.includeItems !== false;
    const items = withItems ? rows.slice(offset, offset + limit) : [];
    const matchedOwners = owner.length ? uniq(d.parcels.flatMap((p) => p.owners.map((x) => x.naziv)).filter((n) => matchesAny(owner, n))) : [];
    const matchedManagers = manager.length ? uniq(d.parcels.flatMap((p) => p.managers).filter((m) => matchesAny(manager, m.naziv, m.short)).map((m) => m.naziv)) : [];
    const bp = owner.length ? d.buildingParts.filter((b) => matchesAny(owner, b.naziv)) : d.buildingParts;
    const bpBy = new Map<string, number>();
    for (const b of bp) bpBy.set(b.naziv, (bpBy.get(b.naziv) ?? 0) + 1);
    return {
      koId: d.ko.koId,
      koNaziv: d.ko.naziv,
      filters: { owner, manager, classes: o.classes ?? null, includeManagers },
      matchedOwners,
      matchedManagers,
      ...agg,
      total: rows.length,
      offset,
      count: items.length,
      hasMore: withItems && offset + items.length < rows.length,
      ...(withItems ? { items } : {}),
      buildingParts: {
        count: bp.length,
        byOwner: [...bpBy.entries()].map(([naziv, parts]) => ({ naziv, parts })).sort((a, b) => b.parts - a.parts),
        ...(o.includeBuildingParts ? { items: bp } : {}),
      },
      sources: d.sources,
      queriedAt: d.queriedAt,
    };
  }

  /** Le zbirniki (brez seznama parcel). */
  summary(ko: string | number, o: Omit<PublicListOptions, "ko" | "includeItems"> = {}): Promise<PublicResult> {
    return this.listPublicParcels({ ...o, ko, includeItems: false });
  }

  ownerParcels(ko: string | number, nameQuery: string | string[], limit = 5000): Promise<PublicResult> {
    return this.listPublicParcels({ ko, ownerQuery: nameQuery, limit });
  }

  managerParcels(ko: string | number, nameQuery: string | string[], limit = 5000): Promise<PublicResult> {
    return this.listPublicParcels({ ko, managerQuery: nameQuery, limit });
  }
}

// ------------------------------------------------------------------ karta

export interface PublicMapOptions {
  ko?: string | number;
  bbox?: Bbox;
  ownerQuery?: string | string[];
  /** Upravljavci kot črtkane obrobe, ena barva na poizvedbo. */
  managerQuery?: string | string[];
  /** Razredi lastnikov za polnila (privzeto vseh pet). Prazen seznam pomeni brez polnil. */
  classes?: OwnerClass[];
  width?: number;
  /** Številke parcel (privzeto le pri merilu pod 1 m/px). Stavb ne rišemo: oranžni obrisi bi se mešali z razredom podjetje. */
  labels?: boolean;
  invocation: string;
  title?: string;
  description?: string;
}

export interface LegendEntry {
  label: string;
  color: string;
  kind: "fill" | "outline";
}

/** »1 parcela«, »2 parceli«, »3 parcele«, »5 parcel«. */
export function parcelWord(n: number): string {
  const m = n % 100;
  return `${n} ${m === 1 ? "parcela" : m === 2 ? "parceli" : m === 3 || m === 4 ? "parcele" : "parcel"}`;
}

/** Vrstice legende: razredi s številom parcel, nato upravljavci (črtkano). */
export function legendEntries(fill: { cls: OwnerClass; parcels: number }[], managers: { label: string; parcels: number; color: string }[]): LegendEntry[] {
  return [
    ...fill.map((f) => ({ label: `${CLASS_INFO[f.cls].legend}: ${parcelWord(f.parcels)}`, color: CLASS_INFO[f.cls].color, kind: "fill" as const })),
    ...managers.map((m) => ({ label: `Upravljavec ${m.label}: ${parcelWord(m.parcels)}`, color: m.color, kind: "outline" as const })),
  ];
}

export type Corner = "sw" | "se" | "nw" | "ne";

/** Legenda kot anotacije v kotu (privzeto spodaj levo): bela podlaga, kvadratki (polnilo ali črtkana obroba) in napisi. */
export function legendAnnotations(title: string, entries: LegendEntry[], b: Bbox, w: number, note?: string, corner: Corner = "sw"): Annotation[] {
  const m = (b[2] - b[0]) / w;
  const fs = w >= 1500 ? 24 : w >= 1000 ? 20 : 16;
  const row = Math.round(fs * 1.6), sw = Math.round(fs * 0.95), pad = Math.round(fs * 0.7), margin = 18;
  const noteFs = Math.round(fs * 0.8);
  const cw = 0.56; // povprečna širina znaka glede na velikost pisave (krepko, SansSerif)
  const textW = Math.max(title.length * fs * cw, ...entries.map((e) => e.label.length * fs * cw + sw + 10), (note?.length ?? 0) * noteFs * cw);
  const boxW = pad * 2 + textW;
  const rows = 1 + entries.length + (note ? 1 : 0);
  const boxH = pad * 2 + row * rows;
  const x0 = corner.endsWith("w") ? b[0] + margin * m : b[2] - (margin + boxW) * m;
  const y0 = corner.startsWith("s") ? b[1] + margin * m : b[3] - (margin + boxH) * m;
  const px = (x: number, y: number) => [round2(x0 + x * m), round2(y0 + y * m)];
  const out: Annotation[] = [
    { type: "polygon", coords: [px(0, 0), px(boxW, 0), px(boxW, boxH), px(0, boxH)], color: "#ffffff", width: 1, fill: "#ffffff", fillOpacity: 0.85 },
  ];
  const yOf = (i: number) => boxH - pad - row * i - row / 2;
  out.push({ type: "point", coords: [px(pad, yOf(0))], size: 0, label: title, labelSize: fs, labelColor: "#111111", labelAnchor: [0, 0.5] });
  entries.forEach((e, i) => {
    const yc = yOf(i + 1);
    const sq = [px(pad, yc - sw / 2), px(pad + sw, yc - sw / 2), px(pad + sw, yc + sw / 2), px(pad, yc + sw / 2)];
    out.push(
      e.kind === "fill"
        ? { type: "polygon", coords: sq, color: e.color, width: 2, fill: e.color, fillOpacity: 0.55 }
        : { type: "polygon", coords: sq, color: e.color, width: 3, dash: [5, 3], fill: "#555555", fillOpacity: 0.6 },
    );
    out.push({ type: "point", coords: [px(pad + sw + 10, yc)], size: 0, label: e.label, labelSize: fs, labelColor: "#111111", labelAnchor: [0, 0.5] });
  });
  if (note) out.push({ type: "point", coords: [px(pad, yOf(entries.length + 1))], size: 0, label: note, labelSize: noteFs, labelColor: "#333333", labelAnchor: [0, 0.5] });
  return out;
}

/** Kot z najmanj pobarvanimi parcelami pod legendo (ob enakem številu spodaj levo). box: podlaga legende v kotu sw. */
export function legendCorner(pts: { e: number; n: number }[], box: number[][], b: Bbox): Corner {
  const bw = box[1]![0]! - box[0]![0]!, bh = box[2]![1]! - box[1]![1]!, mx = box[0]![0]! - b[0], my = box[0]![1]! - b[1];
  const rect = (c: Corner): Bbox => {
    const x0 = c.endsWith("w") ? b[0] + mx : b[2] - mx - bw;
    const y0 = c.startsWith("s") ? b[1] + my : b[3] - my - bh;
    return [x0, y0, x0 + bw, y0 + bh];
  };
  let best: Corner = "sw", bestN = Infinity;
  for (const c of ["sw", "se", "nw", "ne"] as Corner[]) {
    const r = rect(c);
    const n = pts.filter((p) => inBbox(p, r)).length;
    if (n < bestN) { best = c; bestN = n; }
  }
  return best;
}

function inBbox(c: { e: number; n: number } | null, b: Bbox, margin = 0): boolean {
  return !!c && c.e >= b[0] - margin && c.e <= b[2] + margin && c.n >= b[1] - margin && c.n <= b[3] + margin;
}

export interface PublicMapResult extends MapResult {
  counts: { cls: OwnerClass; parcels: number; areaM2: number }[];
  managerCounts: { query: string; label: string; parcels: number; color: string }[];
  kos: Ko[];
}

/** Karta za KO ali obseg: polnila po razredih lastnikov in črtkane obrobe upravljavcev. */
export async function renderPublicMap(client: EprostorClient, pub: PublicOwnersClient, o: PublicMapOptions): Promise<PublicMapResult> {
  const classes = o.classes ?? OWNER_CLASSES;
  for (const c of classes) if (!OWNER_CLASSES.includes(c)) throw new EprostorError(`Neznan razred »${c}« (dovoljeno: ${OWNER_CLASSES.join(", ")}).`);
  let bbox: Bbox;
  let kos: Ko[];
  if (o.bbox) {
    bbox = o.bbox;
    kos = o.ko !== undefined ? [(await pub.koWithBbox(o.ko)).ko] : await pub.kosInBbox(bbox);
    if (kos.length === 0) throw new EprostorError("V obsegu ni katastrske občine.");
    if (kos.length > MAX_BBOX_KOS) throw new EprostorError(`Obseg seka ${kos.length} KO (največ ${MAX_BBOX_KOS}); zmanjšaj obseg ali podaj ko.`);
  } else if (o.ko !== undefined) {
    const k = await pub.koWithBbox(o.ko);
    if (!k.bbox) throw new EprostorError(`K. o. ${k.ko.koId} nima obsega.`);
    bbox = expandBbox(k.bbox, 50);
    kos = [k.ko];
  } else throw new EprostorError("Podaj ko ali bbox.");
  const { width } = imageSize(bbox, o.width ?? 1200);
  const scale = (bbox[2] - bbox[0]) / width;
  const parcels: PublicParcel[] = [];
  for (const k of kos) parcels.push(...(await pub.loadKo(k.koId)).parcels);
  const owner = asList(o.ownerQuery), manager = asList(o.managerQuery);
  const drawn = o.bbox ? parcels.filter((p) => inBbox(p.centroid, bbox, BBOX_MARGIN_M)) : parcels;
  const counted = (p: PublicParcel) => !o.bbox || inBbox(p.centroid, bbox);
  const owned = owner.length ? drawn.filter((p) => p.owners.some((x) => matchesAny(owner, x.naziv))) : drawn;
  const thin = scale > 1.5;
  const groups: ParcelStyleGroup[] = [];
  const counts: PublicMapResult["counts"] = [];
  for (const c of OWNER_CLASSES.filter((x) => classes.includes(x))) {
    const ps = owned.filter((p) => p.cls === c);
    const inView = ps.filter(counted);
    counts.push({ cls: c, parcels: inView.length, areaM2: inView.reduce((s, p) => s + (p.povrsina ?? 0), 0) });
    if (ps.length) groups.push({ eids: ps.map((p) => p.eid), stroke: CLASS_INFO[c].color, fill: CLASS_INFO[c].color, fillOpacity: thin ? 0.5 : 0.35, width: thin ? 1.5 : 2.5 });
  }
  const managerCounts: PublicMapResult["managerCounts"] = [];
  manager.forEach((q, i) => {
    const hit = (p: PublicParcel) => p.managers.filter((m) => matchesAny([q], m.naziv, m.short));
    const ps = drawn.filter((p) => hit(p).length > 0);
    const labels = uniq(ps.flatMap((p) => hit(p).map((m) => m.short)));
    const color = MANAGER_COLORS[i % MANAGER_COLORS.length]!;
    managerCounts.push({ query: q, label: labels.join(", ") || q, parcels: ps.filter(counted).length, color });
    if (ps.length) groups.push({ eids: ps.map((p) => p.eid), stroke: color, width: thin ? 2 : 3.5, dash: thin ? [6, 4] : [10, 6] });
  });
  if (groups.length === 0) throw new EprostorError("Ni parcel za prikaz. Preveri ko/bbox, razrede, lastnika in upravljavca.");
  const koLabel = kos.map((k) => `${k.koId} ${k.naziv}`).join(", ");
  const what = `Javni lastniki${manager.length ? " in upravljavci" : ""}`;
  const entries = legendEntries(counts.filter((c) => c.parcels > 0), managerCounts);
  const note = o.bbox ? "Štetje: parcele s centroidom v izrezu. Fizične osebe niso prikazane." : "Le pravne osebe in upravljavci; fizične osebe niso prikazane.";
  const legendTitle = `${what} – k. o. ${koLabel}`;
  const pts = groups.length ? drawn.filter((p) => groups.some((g) => g.eids.includes(p.eid))).map((p) => p.centroid).filter((c): c is { e: number; n: number } => !!c) : [];
  const legend = legendAnnotations(legendTitle, entries, bbox, width, note, legendCorner(pts, legendAnnotations(legendTitle, entries, bbox, width, note)[0]!.coords, bbox));
  const labels = o.labels ?? scale < 1;
  const ha = (m2: number) => `${(m2 / 10_000).toLocaleString("sl-SI", { maximumFractionDigits: 2 })} ha`;
  const extra: Record<string, string> = {
    "k. o.": koLabel,
    filtri: `razredi: ${classes.join(", ") || "brez polnil"}; lastnik: ${owner.join(" | ") || "vsi"}; upravljavci: ${manager.join(" | ") || "brez"}`,
    ...Object.fromEntries(counts.map((c) => [`razred ${c.cls} (${CLASS_INFO[c.cls].label})`, `${parcelWord(c.parcels)}, ${ha(c.areaM2)}`])),
    ...Object.fromEntries(managerCounts.map((m) => [`upravljavec »${m.query}« (${m.label})`, `${parcelWord(m.parcels)}, obroba ${m.color} črtkano`])),
    ...(o.bbox ? { štetje: `parcele s centroidom v izrezu; pobarvane so tudi parcele s centroidom do ${BBOX_MARGIN_M} m izven izreza` } : {}),
    "vir lastnikov": `GURS WFS ${WFS_URL}, sloja LASTNISTVO_PRAVNIH_OSEB in PARCELE_UPRAVLJAVCI (KO_ID ${kos.map((k) => k.koId).join(", ")})`,
    zasebnost: PUBLIC_NOTE,
  };
  const n = groups.reduce((s, g) => s + g.eids.length, 0);
  const res = await renderMap(client, {
    extent: { bbox },
    width,
    basemap: "dof",
    cadastre: true,
    labels,
    buildings: false,
    highlight: [],
    extraLayers: (b, w, h) => [parcelStyleRequest(`javni lastniki in upravljavci (SLD po razredih, ${n} EID)`, groups, b, w, h)],
    annotations: legend,
    annotationSource: "legende (števila iz WFS LASTNISTVO_PRAVNIH_OSEB in PARCELE_UPRAVLJAVCI)",
    provenance: {
      invocation: o.invocation,
      title: o.title ?? `${what}, k. o. ${koLabel}`,
      description:
        o.description ??
        `Ortofoto DOF5 s katastrom (GURS); parcele v lasti pravnih oseb, pobarvane po razredu lastnika (država, občina, javno dobro, družbena lastnina, druge pravne osebe)` +
          `${manager.length ? `; upravljavci (${managerCounts.map((m) => m.label).join("; ")}) kot črtkane obrobe` : ""}; k. o. ${koLabel}. Fizične osebe niso prikazane.`,
      extra,
    },
  });
  if (res.width !== width) throw new EprostorError("Notranja napaka: širina slike se ne ujema z legendo.");
  return { ...res, counts, managerCounts, kos };
}

// ------------------------------------------------------------------ pomožne

function asList(q: string | string[] | undefined): string[] {
  if (q === undefined) return [];
  return (Array.isArray(q) ? q : [q]).map((s) => s.trim()).filter(Boolean);
}

function uniq<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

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

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
