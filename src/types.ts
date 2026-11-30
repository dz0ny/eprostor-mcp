/** Skupni tipi za odjemalec, MCP strežnik in CLI. Vse koordinate so EPSG:3794 (D96/TM), razen kjer je navedeno. */

export type GeoJsonGeometry = { type: string; coordinates: unknown } | null;

export interface Feature<P = Record<string, unknown>> {
  id: string;
  geometry: GeoJsonGeometry;
  properties: P;
  bbox?: number[];
}

export interface FeatureCollection<P = Record<string, unknown>> {
  type: "FeatureCollection";
  features: Feature<P>[];
  totalFeatures?: number | "unknown";
  numberMatched?: number;
  numberReturned?: number;
}

export interface Ko {
  koId: number;
  naziv: string; // npr. "BABNO POLJE"
}

/** Kako naslovimo parcelo: z EID ali s KO (id ali ime) + številko parcele. */
export interface ParcelRef {
  eid?: string;
  ko?: string | number;
  stParcele?: string;
}

export interface Parcel {
  eid: string;
  koId: number;
  koNaziv: string;
  stParcele: string;
  povrsina: number; // m²
  upravniStatus: string | null; // npr. "ni urejena"
  boniteta: number | null;
  obcina: string | null; // RPE občina, npr. "Loška dolina"
  centroid: { e: number; n: number } | null;
  centroidWgs84: { lat: number; lon: number } | null;
  geometry: GeoJsonGeometry; // EPSG:3794, ali EPSG:4326 če zahtevano
  datumSys: string | null;
}

export interface LandUseShare {
  naziv: string;
  sifra: string | number | null;
  delez: number | null; // %
}

export interface ParcelLandUse {
  eid: string;
  dejanskaRaba: LandUseShare[];
  namenskaRaba: LandUseShare[];
  posebniRezimi: LandUseShare[];
  gozdnoGospodarsko: { odprtost: unknown; rastiscniKoeficient: unknown }[];
  bonitete: { boniteta: number | null; povrsina: number | null }[];
}

export interface OwnerRight {
  delez: string; // npr. "1/1"
  status: string; // npr. "P - pravi lastnik"
  imetniki: { naziv: string; naslov: string | null; maticna: string | null }[];
}

export interface ParcelOwners {
  eid: string;
  koId: number | null;
  stParcele: string | null;
  pravice: OwnerRight[];
}

export interface Manager {
  naziv: string;
  naslov: string | null;
  maticna: string | null;
  status: string | null; // npr. "Začasen"
}

export interface AddressHit {
  eidHisnaStevilka: string;
  naselje: string;
  ulica: string | null;
  hisnaStevilka: string; // "55" ali "55A"
  obcina: string | null;
  posta: string | null;
  koId: number | null;
  stStavbe: number | null;
  eidStavba: string | null;
  point: { e: number; n: number } | null;
  pointWgs84: { lat: number; lon: number } | null;
  parcele: { eid: string; koId: number; stParcele: string }[]; // parcele pod stavbo
}

export interface ParcelListItem {
  eid: string;
  stParcele: string;
  povrsina: number;
  centroid: { e: number; n: number } | null;
}

export interface ParcelList {
  koId: number;
  koNaziv: string;
  total: number;
  offset: number;
  count: number;
  hasMore: boolean;
  items: ParcelListItem[];
}

export interface ClientOptions {
  /** Za teste: nadomestni fetch. */
  fetch?: typeof fetch;
  /** Najmanjši razmik med zahtevami v ms (privzeto 200). */
  minIntervalMs?: number;
  /** Nadomestna osnova URL-ja (privzeto https://ipi.eprostor.gov.si). */
  baseUrl?: string;
}

export class EprostorError extends Error {
  constructor(message: string, public readonly hint?: string) {
    super(message);
    this.name = "EprostorError";
  }
}
