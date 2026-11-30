#!/usr/bin/env node
/**
 * eprostor-mcp-server – MCP strežnik (stdio) za javni vpogled v kataster nepremičnin GURS.
 * Vsa orodja so read-only. Nikoli ne pišemo na stdout (transport!), le na stderr.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ARSO_LAYER_INFO, ARSO_SETS, ArsoClient, DEFAULT_TOLERANCE_M, DEFAULT_WATER_RADIUS_M, ringsOfGeoJson, toD96, waterCheck, type ArsoGeometry } from "./arso";
import { ArsoCatalog } from "./arsoCatalog";
import { EprostorClient } from "./client";
import { findVvo, renderVvoMap, VVO_SOURCES, type VvoTarget } from "./vvo";
import {
  formatAddresses,
  formatArsoIdentify,
  formatArsoLayers,
  formatArsoQuery,
  formatArsoAnyIdentify,
  formatArsoAnyQuery,
  formatArsoLayerDetails,
  formatArsoServiceInfo,
  formatArsoServices,
  formatVvo,
  formatFeatureCollection,
  formatJunction,
  formatWaterCheck,
  formatKoList,
  formatLandUse,
  formatManagers,
  formatMap,
  formatOwners,
  formatParcel,
  formatParcelList,
  formatParcelListing,
  formatPublic,
  formatPublicMap,
  formatRoadPoint,
  formatRoadSections,
  formatRoadsNear,
  formatStation,
  formatTraffic,
} from "./format";
import { DEFAULT_JUNCTION_RADIUS_M, renderJunctionMap } from "./junction";
import { formatRoadProfile } from "./format";
import { renderProfileChart, renderProfileMap, roadProfile } from "./profile";
import { ARSO_LAYERS, renderMap, type Annotation } from "./map";
import { OWNER_CLASSES, PARCEL_CLASSES, PublicOwnersClient, renderPublicMap, type OwnerClass, type ParcelClass } from "./public";
import { DEFAULT_ROADS_RADIUS_M, DEFAULT_STATION_DISTANCE_M, RoadsClient, TRAFFIC_LAYERS, VERIFIED_CATEGORY_CODES, type LocationInput } from "./roads";
import type { ParcelRef } from "./types";

const MAX_TEXT = 25_000;
const SRC = "javni vpogled GURS / public cadastre of Slovenia (ipi.eprostor.gov.si)";

const client = new EprostorClient();
const arso = new ArsoClient(client);
const catalog = new ArsoCatalog(client);
const roads = new RoadsClient(client, arso);
const pub = new PublicOwnersClient(client);
const keyFields = (id: number) => ARSO_LAYER_INFO[id]?.polja;
const descr = (id: number) => ARSO_LAYER_INFO[id]?.opis ?? null;
const SRC_ARSO = "ARSO Atlas okolja (gis.arso.gov.si, ArcGIS REST, EPSG:3794)";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type ToolResult = {
  content: Content[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(markdown: string, structured: Record<string, unknown>): ToolResult {
  let text = markdown;
  if (text.length > MAX_TEXT) {
    text = text.slice(0, MAX_TEXT) + `\n\n_[… besedilo skrajšano na ${MAX_TEXT} znakov; celoten rezultat je v structuredContent.]_`;
  }
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  const hint = (err as { hint?: unknown })?.hint;
  const text = "Napaka: " + message + (typeof hint === "string" && hint ? "\nNamig: " + hint : "");
  return { content: [{ type: "text" as const, text }], isError: true };
}

async function run(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    return fail(e);
  }
}

const refShape = {
  eid: z.string().optional().describe("EID parcele (npr. 'XXXXXXXX…'); če je podan, ko/st_parcele nista potrebna"),
  ko: z
    .union([z.string(), z.number()])
    .optional()
    .describe("Katastrska občina: KO_ID (npr. 1651) ali ime (npr. 'Babno Polje')"),
  st_parcele: z.string().optional().describe("Številka parcele, npr. '610/9' ali '1322'"),
};

function toRef(a: { eid?: string; ko?: string | number; st_parcele?: string }): ParcelRef {
  if (!a.eid && !(a.ko !== undefined && a.st_parcele)) {
    throw new Error("Podaj eid ali ko + st_parcele.");
  }
  return { eid: a.eid, ko: a.ko, stParcele: a.st_parcele };
}

const server = new McpServer({ name: "eprostor-mcp-server", version: "0.1.0" });
const ann = { readOnlyHint: true, openWorldHint: true };

server.registerTool(
  "eprostor_find_ko",
  {
    title: "Išči katastrsko občino",
    description: `Poišče katastrske občine (KO) po delu imena ali KO_ID – ${SRC}. / Find cadastral municipalities by partial name or numeric id.`,
    inputSchema: { query: z.union([z.string(), z.number()]).describe("Del imena KO (npr. 'babno') ali KO_ID (npr. 1651)") },
    annotations: ann,
  },
  async ({ query }) =>
    run(async () => {
      const list = await client.findKo(query);
      return ok(formatKoList(list, query), { query, count: list.length, items: list });
    }),
);

server.registerTool(
  "eprostor_parcel",
  {
    title: "Podatki o parceli",
    description: `Osnovni podatki o parceli (površina, upravni status, boniteta, občina, centroid, geometrija) po EID ali KO + št. parcele – ${SRC}. / Parcel details by EID or cadastral municipality + parcel number.`,
    inputSchema: {
      ...refShape,
      wgs84: z.boolean().default(false).describe("Če true, je geometrija v EPSG:4326 (WGS84) namesto EPSG:3794 (D96/TM)"),
      include_geometry: z.boolean().default(false).describe("Če true, je GeoJSON geometrija vključena v structuredContent"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const p = await client.getParcel(toRef(a), { wgs84: a.wgs84 });
      const { geometry, ...rest } = p;
      const structured: Record<string, unknown> = a.include_geometry ? { ...rest, geometry } : rest;
      return ok(formatParcel(p), structured);
    }),
);

server.registerTool(
  "eprostor_parcel_land_use",
  {
    title: "Raba parcele",
    description: `Dejanska raba, namenska raba (OPN), posebni režimi, gozdnogospodarsko območje in bonitete parcele – ${SRC}. / Actual and planned land use, special regimes, forest management area and soil ratings of a parcel.`,
    inputSchema: refShape,
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const u = await client.getParcelLandUse(toRef(a));
      return ok(formatLandUse(u), { ...u });
    }),
);

server.registerTool(
  "eprostor_parcel_owners",
  {
    title: "Lastniki parcele",
    description: `Lastniki parcele iz javnega servisa GURS (javni del zemljiškoknjižnih podatkov) – ${SRC}. Fizične osebe lahko strežnik GURS maskira; orodje vrne točno to, kar vrne javni servis, in maskiranja ne obide. / Parcel owners as returned by the public service; natural persons may be masked by GURS.`,
    inputSchema: refShape,
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const o = await client.getParcelOwners(toRef(a));
      return ok(formatOwners(o), { ...o });
    }),
);

server.registerTool(
  "eprostor_parcel_managers",
  {
    title: "Upravljavci parcele",
    description: `Upravljavci parcele (npr. DRSI, DRSV, občina, Sklad kmetijskih zemljišč) iz sloja PARCELE_UPRAVLJAVCI – ${SRC}. / Public managers (administrators) registered on a parcel.`,
    inputSchema: refShape,
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const ref = toRef(a);
      const eid = ref.eid ?? (await client.resolveParcelEid(ref));
      const list = await client.getParcelManagers({ eid });
      return ok(formatManagers(list, eid), { eid, ko: a.ko ?? null, stParcele: a.st_parcele ?? null, count: list.length, items: list });
    }),
);

server.registerTool(
  "eprostor_parcel_at_point",
  {
    title: "Parcela na točki",
    description: `Vrne parcelo (parcele), ki vsebuje(jo) podano točko – ${SRC}. Koordinati x,y sta bodisi E,N v EPSG:3794 (D96/TM, npr. 465052 56600) bodisi lat,lon v WGS84 (npr. 45.648 14.552); sistem se zazna samodejno. / Parcel(s) containing a point given as D96/TM E,N or WGS84 lat,lon (auto-detected).`,
    inputSchema: {
      x: z.number().describe("E (D96/TM, metri) ali lat (WGS84, stopinje)"),
      y: z.number().describe("N (D96/TM, metri) ali lon (WGS84, stopinje)"),
      wgs84: z.boolean().default(false).describe("Če true, je vrnjena geometrija v EPSG:4326 (vhod se zazna samodejno ne glede na to)"),
    },
    annotations: ann,
  },
  async ({ x, y, wgs84 }) =>
    run(async () => {
      const list = await client.getParcelAtPoint(x, y, { wgs84 });
      const items = list.map(({ geometry: _g, ...rest }) => rest);
      return ok(formatParcelList(list, `## Parcele na točki (${x}, ${y})`), { x, y, count: list.length, items });
    }),
);

server.registerTool(
  "eprostor_address",
  {
    title: "Išči naslov",
    description: `Poišče hišno številko po naselju (in ulici) ter vrne stavbo, parcele pod stavbo in koordinate – ${SRC}. / Find an address (settlement + house number [+ street]) with its building, parcels and coordinates.`,
    inputSchema: {
      naselje: z.string().describe("Ime naselja, npr. 'Babno Polje'"),
      hisna_stevilka: z.union([z.string(), z.number()]).describe("Hišna številka, npr. 55 ali '55A'"),
      ulica: z.string().optional().describe("Ime ulice (v naseljih z uličnim sistemom)"),
      limit: z.number().int().min(1).max(50).default(5).describe("Največ zadetkov (privzeto 5)"),
    },
    annotations: ann,
  },
  async ({ naselje, hisna_stevilka, ulica, limit }) =>
    run(async () => {
      const list = await client.findAddress({ naselje, hisnaStevilka: hisna_stevilka, ulica, limit });
      return ok(formatAddresses(list), { naselje, hisnaStevilka: String(hisna_stevilka), ulica: ulica ?? null, count: list.length, items: list });
    }),
);

server.registerTool(
  "eprostor_list_parcels",
  {
    title: "Seznam parcel v KO",
    description: `Seznam parcel v katastrski občini (brez geometrije), s stranjenjem – ${SRC}. / Paged list of parcels in a cadastral municipality.`,
    inputSchema: {
      ko: z.union([z.string(), z.number()]).describe("KO_ID (npr. 1651) ali ime KO"),
      limit: z.number().int().min(1).max(1000).default(100).describe("Število zapisov (privzeto 100, največ 1000)"),
      offset: z.number().int().min(0).default(0).describe("Zamik (privzeto 0)"),
    },
    annotations: ann,
  },
  async ({ ko, limit, offset }) =>
    run(async () => {
      const l = await client.listParcels(ko, { limit, offset });
      return ok(formatParcelListing(l), { ...l });
    }),
);

const annotationsSchema = z
  .array(
    z.object({
      type: z.enum(["line", "point", "polygon"]).describe("line (≥2 točki), point (1 točka) ali polygon (≥3 točke, zapre se samodejno)"),
      coords: z.array(z.array(z.number()).min(2).max(3)).min(1).describe("Točke [E, N] v EPSG:3794"),
      label: z.string().max(200).optional().describe("Napis"),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Barva črte/obrobe/točke #rrggbb (privzeto rumena, točke rdeče)"),
      width: z.number().min(0).max(30).optional().describe("Debelina črte v px (privzeto 3)"),
      dash: z.array(z.number().positive()).max(6).optional().describe("Črtkanje v px, npr. [10, 6]"),
      fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Polnilo mnogokotnika ali točke"),
      fillOpacity: z.number().min(0).max(1).optional().describe("Prosojnost polnila (privzeto 0.25)"),
      size: z.number().min(0).max(80).optional().describe("Velikost točke v px (privzeto 12; 0 = le napis)"),
      labelSize: z.number().min(6).max(80).optional().describe("Velikost pisave v px (privzeto 20)"),
      labelColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Barva napisa (privzeto bela)"),
      rotation: z.number().optional().describe("Zasuk napisa točke v stopinjah (v smeri urinega kazalca)"),
      labelOffset: z.array(z.number()).max(2).optional().describe("Zamik napisa v px [dx, dy]; pri črti dy = pravokotni zamik"),
      labelAnchor: z.array(z.number().min(0).max(1)).length(2).optional().describe("Sidro napisa točke [x, y] (privzeto [0.5, 0.5]; [0, 0.5] = levo poravnano)"),
    }),
  )
  .max(300);

server.registerTool(
  "eprostor_map",
  {
    title: "Slika karte",
    description:
      `Sestavi PNG sliko karte: ortofoto DOF5 ali DTK50 (GURS), katastrske meje s številkami parcel in stavbami, ` +
      `po želji dejanska/namenska raba, sloji ARSO Atlas okolja in poljuben dodaten WMS; parcele se lahko poudarijo (rdeče). ` +
      `Obseg podaš natanko na en način: parcela (eid ali ko + st_parcele; ta se poudari samodejno), točka x/y (D96/TM ali WGS84, samodejno) ali bbox v EPSG:3794. ` +
      `Poljuben servis ARSO kot sloj: arso_services (npr. DOF po letih, Lidar_hillshade_D96TM, Slovenija_DMR_D96TM, VVO AO_UWWTD_D96 53/54). / Render a composite PNG map (orthophoto/topo base, cadastre, land use, ARSO overlays) for a parcel, point or bbox.`,
    inputSchema: {
      ...refShape,
      x: z.number().optional().describe("E (D96/TM) ali lat (WGS84) – obseg okoli točke"),
      y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
      bbox: z.array(z.number()).length(4).optional().describe("Obseg [minE, minN, maxE, maxN] v EPSG:3794"),
      radius_m: z.number().positive().optional().describe("Polmer okoli točke v m (privzeto 150)"),
      padding_m: z.number().min(0).optional().describe("Rob okoli parcele v m (privzeto 60; obseg je vsaj 120 m)"),
      width: z.number().int().min(100).max(2000).optional().describe("Širina slike v px (privzeto 1200, največ 2000); višina sledi razmerju"),
      basemap: z.enum(["dof", "dtk50", "none"]).optional().describe("Podlaga: dof (ortofoto, privzeto), dtk50 (topografska karta; izriše se le pri obsegu nad ~1 km) ali none"),
      labels: z.boolean().optional().describe("Številke parcel (privzeto true)"),
      buildings: z.boolean().optional().describe("Obrisi stavb (privzeto true)"),
      overlays: z.array(z.enum(["dejanska_raba", "namenska_raba"])).optional().describe("Sloji rabe (prosojno čez podlago)"),
      arso_layers: z
        .array(z.number().int().min(0))
        .optional()
        .describe(`ID-ji slojev ARSO Atlas okolja, npr. ${Object.entries(ARSO_LAYERS).map(([k, v]) => `${k}=${v}`).join(", ")}`),
      arso_services: z
        .array(z.object({ service: z.string().describe("Pot servisa ARSO, npr. 'DOF_D96TM_1997_2000', 'Lidar_hillshade_D96TM', 'AO_UWWTD_D96/MapServer'"), layers: z.array(z.number().int().min(0)).optional().describe("ID-ji slojev (privzeto vsi vidni)") }))
        .max(6)
        .optional()
        .describe("Sloji iz poljubnih servisov ARSO (export, EPSG:3794); gl. eprostor_arso_services"),
      extra_wms: z
        .array(z.object({ url: z.string().url(), layers: z.string(), styles: z.string().optional() }))
        .optional()
        .describe("Dodatni WMS sloji (GetMap 1.1.1, EPSG:3794, PNG)"),
      roads: z.boolean().optional().describe("Vse javne ceste iz zbirnega katastra GJI (GURS, CESTE_L) kot prosojen sloj"),
      highlight_eids: z.array(z.string()).max(6).optional().describe("EID-ji parcel za rdeč poudarek (privzeto: parcela iz obsega; [] = brez poudarka)"),
      no_highlight: z.boolean().optional().describe("Brez rdečega poudarka parcele (enako kot highlight_eids: [])"),
      annotations: annotationsSchema.optional().describe(
        "Risbe na vrhu karte (en prosojen sloj, GeoServer inline SLD): črte, točke, mnogokotniki v EPSG:3794 z napisi (č/š/ž so OK)",
      ),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const hasRef = !!a.eid || (a.ko !== undefined && !!a.st_parcele);
      const hasPt = a.x !== undefined || a.y !== undefined;
      const n = [hasRef, hasPt, !!a.bbox].filter(Boolean).length;
      if (n !== 1) {
        throw new Error("Obseg podaj natanko na en način: (eid ali ko + st_parcele) ALI (x in y) ALI bbox [minE, minN, maxE, maxN].");
      }
      if (hasPt && (a.x === undefined || a.y === undefined)) throw new Error("Za točko podaj oba, x in y.");
      const extent = a.bbox
        ? { bbox: a.bbox as [number, number, number, number] }
        : hasPt
          ? { point: { x: a.x!, y: a.y! }, radiusM: a.radius_m }
          : { parcel: toRef(a), paddingM: a.padding_m };
      const m = await renderMap(client, {
        extent,
        width: a.width,
        basemap: a.basemap,
        labels: a.labels,
        buildings: a.buildings,
        overlays: a.overlays,
        arsoLayers: a.arso_layers,
        arsoServices: a.arso_services?.length
          ? await Promise.all(a.arso_services.map(async (x) => { const r = await catalog.resolveService(x.service); return { service: `${r.path}/${r.type}`, layers: x.layers }; }))
          : undefined,
        extraWms: a.extra_wms,
        roads: a.roads,
        highlight: a.no_highlight ? [] : a.highlight_eids,
        annotations: a.annotations as Annotation[] | undefined,
        annotationSource: a.annotations?.length ? "argumenta annotations (EPSG:3794)" : undefined,
        provenance: { invocation: `eprostor_map ${JSON.stringify(a)}` },
      });
      const { png, ...meta } = m;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: formatMap(meta) },
        ],
        structuredContent: { ...meta },
      };
    }),
);

const queryList = z.union([z.string(), z.array(z.string()).max(6)]);
const PUBLIC_NOTE_DESC = "Le pravne osebe (sloj LASTNISTVO_PRAVNIH_OSEB) in upravljavci (PARCELE_UPRAVLJAVCI); fizične osebe niso nikoli prikazane.";

server.registerTool(
  "eprostor_public_parcels",
  {
    title: "Javni lastniki in upravljavci (KO)",
    description:
      `Parcele v lasti pravnih oseb in parcele z upravljavcem v katastrski občini, razvrščene kot v aplikaciji Gozdar: ` +
      `drzava (Republika Slovenija), obcina (OBČIN…), javno_dobro (Javno dobro…), druzbena (Družbena lastnina…), podjetje (druge pravne osebe), samo_upravljavec. ` +
      `Zbirniki po razredu, lastniku in upravljavcu (DRSI, SiDG, Sklad KZG, DRSV, MNZ, občina; status, upravni akt, datum vpisa) s površino. ` +
      `${PUBLIC_NOTE_DESC} – ${SRC}. / Publicly owned (legal entities only) and managed parcels per cadastral municipality, with class/owner/manager totals.`,
    inputSchema: {
      ko: z.union([z.string(), z.number()]).describe("Katastrska občina: KO_ID (npr. 1651) ali ime"),
      owner: queryList.optional().describe("Del naziva lastnika (brez razlik v velikosti črk in strešicah), npr. 'občina loška dolina'"),
      manager: queryList.optional().describe("Del naziva ali kratka oznaka upravljavca, npr. 'DRSI', 'SiDG', 'Sklad KZG'"),
      classes: z.array(z.enum(PARCEL_CLASSES as [ParcelClass, ...ParcelClass[]])).optional().describe("Le parcele teh razredov"),
      include_managers: z.boolean().optional().describe("Vključi upravljavce in parcele le z upravljavcem (privzeto true)"),
      limit: z.number().int().min(1).max(5000).optional().describe("Največ parcel v seznamu (privzeto 1000)"),
      offset: z.number().int().min(0).optional(),
      response: z.enum(["summary", "list"]).optional().describe("summary (privzeto): le zbirniki; list: še seznam parcel"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const list = a.response === "list";
      const r = await pub.listPublicParcels({
        ko: a.ko,
        ownerQuery: a.owner,
        managerQuery: a.manager,
        classes: a.classes,
        includeManagers: a.include_managers,
        includeItems: list,
        limit: a.limit,
        offset: a.offset,
      });
      return ok(formatPublic(r, { list }), { ...r });
    }),
);

server.registerTool(
  "eprostor_public_map",
  {
    title: "Karta javnih lastnikov in upravljavcev",
    description:
      `PNG karta: ortofoto DOF5 s katastrom (GURS), parcele v lasti pravnih oseb pobarvane po razredu (država #1565C0, občina #2E7D32, javno dobro #8E24AA, ` +
      `družbena lastnina #6D4C41, druge pravne osebe #EF6C00), upravljavci kot črtkane obrobe, legenda s števili parcel. ` +
      `Obseg: ko (cela KO) ali bbox v EPSG:3794 (KO se poiščejo same). Metapodatki (klic, števila, viri) so v PNG. ${PUBLIC_NOTE_DESC} / Map of publicly owned and managed parcels.`,
    inputSchema: {
      ko: z.union([z.string(), z.number()]).optional().describe("Katastrska občina (KO_ID ali ime); brez bbox = cela KO"),
      bbox: z.array(z.number()).length(4).optional().describe("Obseg [minE, minN, maxE, maxN] v EPSG:3794"),
      owner: queryList.optional().describe("Le parcele lastnikov, ki se ujemajo (del naziva)"),
      manager: queryList.optional().describe("Upravljavci za črtkane obrobe, npr. ['DRSI', 'občina']; ena barva na poizvedbo"),
      classes: z.array(z.enum(OWNER_CLASSES as [OwnerClass, ...OwnerClass[]])).optional().describe("Razredi za polnila (privzeto vsi; [] = brez polnil)"),
      width: z.number().int().min(100).max(2000).optional().describe("Širina v px (privzeto 1200; višina je največ 2000)"),
      labels: z.boolean().optional().describe("Številke parcel (privzeto le pri merilu pod 1 m/px); stavbe se ne rišejo"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      if (a.ko === undefined && !a.bbox) throw new Error("Podaj ko ali bbox.");
      const m = await renderPublicMap(client, pub, {
        ko: a.ko,
        bbox: a.bbox as [number, number, number, number] | undefined,
        ownerQuery: a.owner,
        managerQuery: a.manager,
        classes: a.classes,
        width: a.width,
        labels: a.labels,
        invocation: `eprostor_public_map ${JSON.stringify(a)}`,
      });
      const { png, ...meta } = m;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: formatPublicMap(meta) },
        ],
        structuredContent: { ...meta },
      };
    }),
);

const FEATURE_TYPES = [
  "KATASTRSKE_OBCINE", "PARCELE", "ISCI_PARCELE", "STAVBE", "STAVBE_PARCELE", "NASLOVI_HS", "HISNE_STEVILKE", "DELI_STAVB",
  "PARCELE_X_DEJANSKE_RABE", "PARCELE_X_NAMENSKE_RABE", "PARCELE_X_POSEBNI_REZIMI", "PARCELE_X_GOZDNO_GOSP_OBM", "PARCELE_X_BONITETE",
  "PARCELE_UPRAVLJAVCI", "PARCELE_X_RPE_OBCINE", "OBMOCJA_SPP", "UREJENE_MEJE", "TOCKE", "DALJICE",
];

server.registerTool(
  "eprostor_wfs_query",
  {
    title: "Surova WFS poizvedba",
    description:
      `Surova poizvedba GetFeature na WFS 2.0 strežnik GURS (${SRC}) – izhod v sili za napredne poizvedbe. / Raw WFS GetFeature escape hatch. ` +
      `Znani sloji (feature types): ${FEATURE_TYPES.join(", ")} (+ zgodovinske različice s pripono _H). ` +
      `Primeri CQL: KO_ID=1651 AND ST_PARCELE='610/9'; NAZIV ILIKE '%babno%'; INTERSECTS(GEOM, POINT(465052 56600)). ` +
      `Seznam polj je v viru eprostor://feature-types.`,
    inputSchema: {
      type_name: z.string().describe("Ime sloja, npr. 'PARCELE' (predpona SI.GURS.KN: ni potrebna)"),
      cql_filter: z.string().optional().describe("CQL filter (ECQL), npr. \"KO_ID=1651 AND ST_PARCELE='610/9'\""),
      property_name: z.array(z.string()).optional().describe("Seznam lastnosti, ki naj jih vrne (brez GEOM, če geometrije ne potrebuješ)"),
      count: z.number().int().min(1).max(1000).default(50).describe("Največ zapisov (privzeto 50, največ 1000)"),
      start_index: z.number().int().min(0).optional().describe("Zamik (startIndex)"),
      srs_name: z.string().optional().describe("Izhodni CRS, npr. 'EPSG:4326' (privzeto EPSG:3794)"),
    },
    annotations: ann,
  },
  async ({ type_name, cql_filter, property_name, count, start_index, srs_name }) =>
    run(async () => {
      const fc = await client.wfs(type_name, {
        cql: cql_filter,
        propertyName: property_name,
        count,
        startIndex: start_index,
        srsName: srs_name,
      });
      return ok(formatFeatureCollection(fc, type_name), { typeName: type_name, ...fc });
    }),
);

server.registerTool(
  "eprostor_arso_layers",
  {
    title: "Sloji ARSO Atlas okolja",
    description: `Seznam slojev ${SRC_ARSO} z ID-ji, skupino (vode, narava, tla, okolje, nevarnosti, infrastruktura, rpe, podnebje, hrup, drugo) in opisom kuriranih slojev. / List ARSO Atlas okolja layers (id, name, group, description).`,
    inputSchema: {
      group: z.enum(["vode", "narava", "tla", "okolje", "nevarnosti", "infrastruktura", "rpe", "podnebje", "hrup", "drugo"]).optional().describe("Omeji na skupino"),
      query: z.string().optional().describe("Del imena ali opisa sloja (brez razlikovanja velikosti črk)"),
    },
    annotations: ann,
  },
  async ({ group, query }) =>
    run(async () => {
      let list = await arso.listLayers();
      if (group) list = list.filter((l) => l.group === group);
      if (query) {
        const q = query.toLowerCase();
        list = list.filter((l) => l.name.toLowerCase().includes(q) || (l.description ?? "").toLowerCase().includes(q) || String(l.id) === q);
      }
      return ok(formatArsoLayers(list, group, query), { group: group ?? null, query: query ?? null, count: list.length, sets: ARSO_SETS, items: list });
    }),
);

const SET_NAMES = ["vode", "narava", "nevarnosti", "okolje", "tla", "infrastruktura"] as const;

server.registerTool(
  "eprostor_arso_identify",
  {
    title: "ARSO identify (sloji na lokaciji)",
    description:
      `Kateri sloji ${SRC_ARSO} vsebujejo parcelo (poligon) ali točko: vodna telesa, vodotoki, Natura 2000, zavarovana območja, erozijska/plazljiva območja, aglomeracije … ` +
      `Lokacijo podaš kot parcelo (eid ali ko + st_parcele; privzeto se uporabi njen poligon) ali točko x,y (D96/TM ali WGS84, samodejno). ` +
      `Sloje izbereš z nabori (sets) in/ali ID-ji (layer_ids). Vodovarstvena območja (VVO) niso v servisu. / Identify ARSO layers at a parcel polygon or point.`,
    inputSchema: {
      ...refShape,
      x: z.number().optional().describe("E (D96/TM) ali lat (WGS84)"),
      y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
      use_polygon: z.boolean().default(true).describe("Pri parceli uporabi poligon (true) ali le centroid (false)"),
      sets: z.array(z.enum(SET_NAMES)).optional().describe(`Nabori slojev (privzeto vode, narava, nevarnosti): ${SET_NAMES.join(", ")}`),
      layer_ids: z.array(z.number().int().min(0)).optional().describe("Dodatni ID-ji slojev (gl. eprostor_arso_layers); sets: [] brez layer_ids = vsi sloji"),
      tolerance_m: z.number().min(0).max(500).default(DEFAULT_TOLERANCE_M).describe(`Toleranca v metrih (privzeto ${DEFAULT_TOLERANCE_M})`),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const hasRef = !!a.eid || (a.ko !== undefined && !!a.st_parcele);
      const hasPt = a.x !== undefined && a.y !== undefined;
      if (hasRef === hasPt) throw new Error("Lokacijo podaj natanko na en način: (eid ali ko + st_parcele) ALI (x in y).");
      let geometry: ArsoGeometry;
      let label: string;
      if (hasRef) {
        const p = await client.getParcel(toRef(a));
        label = `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}`;
        geometry = a.use_polygon && p.geometry ? { polygon: ringsOfGeoJson(p.geometry) } : { point: p.centroid ?? toD96(a.x ?? 0, a.y ?? 0) };
        if (!a.use_polygon && !p.centroid) throw new Error("Parcela nima centroida.");
      } else {
        const pt = toD96(a.x!, a.y!);
        label = `točka E ${pt.e}, N ${pt.n}`;
        geometry = { point: pt };
      }
      const sets = a.sets ?? (a.layer_ids?.length ? [] : ["vode", "narava", "nevarnosti"]);
      const ids = [...new Set([...sets.flatMap((s) => ARSO_SETS[s] ?? []), ...(a.layer_ids ?? [])])];
      const layerIds = ids.length ? ids : "all";
      const hits = await arso.identify({ geometry, layerIds, toleranceM: a.tolerance_m });
      const title = `## ARSO sloji na lokaciji: ${label}${"polygon" in geometry ? " (poligon)" : ""}`;
      return ok(formatArsoIdentify(hits, title, keyFields, descr), { location: label, geometryType: "polygon" in geometry ? "polygon" : "point", sets, layerIds, toleranceM: a.tolerance_m, count: hits.length, items: hits });
    }),
);

server.registerTool(
  "eprostor_arso_query",
  {
    title: "ARSO query sloja",
    description: `Atributna/prostorska poizvedba na enem sloju ${SRC_ARSO}: where (SQL), po želji točka x,y (D96/TM ali WGS84) s polmerom distance_m. Npr. sloj 288 (kategorizirani vodotoki) v polmeru 300 m ali sloj 308 (izviri ZRC SAZU). / Query one ARSO layer by SQL where and/or point + distance.`,
    inputSchema: {
      layer_id: z.number().int().min(0).describe("ID sloja (gl. eprostor_arso_layers), npr. 288"),
      where: z.string().optional().describe("SQL pogoj, npr. \"IME_VODOTO LIKE '%Obrh%'\" (privzeto 1=1)"),
      x: z.number().optional().describe("E (D96/TM) ali lat (WGS84)"),
      y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
      distance_m: z.number().positive().optional().describe("Polmer okoli točke v m (brez = točka seka sloj)"),
      out_fields: z.array(z.string()).optional().describe("Polja (privzeto vsa)"),
      limit: z.number().int().min(1).max(500).default(50).describe("Največ zapisov (privzeto 50, največ 500)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      if ((a.x === undefined) !== (a.y === undefined)) throw new Error("Za točko podaj oba, x in y.");
      const point = a.x !== undefined ? toD96(a.x, a.y!) : undefined;
      const r = await arso.query(a.layer_id, { where: a.where, point, distanceM: a.distance_m, outFields: a.out_fields, limit: a.limit });
      return ok(formatArsoQuery(r), { ...r, where: a.where ?? "1=1", point: point ?? null, distanceM: a.distance_m ?? null });
    }),
);

server.registerTool(
  "eprostor_water_check",
  {
    title: "Preverjanje vode za parcelo",
    description:
      `Delovni postopek za vprašanje »ali je parcela vodno zemljišče / vodno javno dobro in kateri vodotok oz. vodno telo je evidentiran«: ` +
      `kataster GURS (parcela, lastniki, upravljavci, raba) + ${SRC_ARSO} (vodna telesa podzemne in površinske vode, kategorizirani vodotoki v polmeru, izviri ZRC SAZU, Natura 2000, zavarovana območja) ` +
      `+ seznam, česa javni podatki NE povedo (ZK lastnik → eZK, vodni kataster DRSV, VVO) + predlagano besedilo za dopis. / Water-status workflow for a parcel (cadastre + ARSO + checklist + draft wording).`,
    inputSchema: {
      ...refShape,
      radius_m: z.number().positive().max(5000).default(DEFAULT_WATER_RADIUS_M).describe(`Polmer za iskanje vodotokov in izvirov v m (privzeto ${DEFAULT_WATER_RADIUS_M})`),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const w = await waterCheck(client, arso, toRef(a), a.radius_m);
      return ok(formatWaterCheck(w, keyFields, descr), { ...w });
    }),
);

// ------------------------------------------------------------------ vsi servisi ARSO

const SRC_ARSO_ALL = "vsi servisi ARSO (gis.arso.gov.si/arcgis/rest/services, ArcGIS REST; koordinate EPSG:3794, tudi pri servisih v D48/GK)";

server.registerTool(
  "eprostor_arso_services",
  {
    title: "Vsi servisi ARSO",
    description: `Seznam ${SRC_ARSO_ALL}: koren in vse mape (KakovostPodzemnihVoda, KakovostPovrsinskihVoda, Narcis, Portal, …) z imenom, mapo, tipom (MapServer, FeatureServer, ImageServer, GPServer) in URL-jem. Npr. DOF po letih (DOF_D96TM_*), Lidar_hillshade_D96TM, Slovenija_DMR_D96TM. / List all ARSO ArcGIS services (root + folders).`,
    inputSchema: {
      folder: z.string().optional().describe("Mapa, npr. 'KakovostPodzemnihVoda'; '' = le koren"),
      query: z.string().optional().describe("Del imena servisa (brez razlik v črkah in strešicah), npr. 'DOF' ali 'VVO'"),
    },
    annotations: ann,
  },
  async ({ folder, query }) =>
    run(async () => {
      const list = await catalog.listServices({ folder, query });
      return ok(formatArsoServices(list, { folder, query }), { folder: folder ?? null, query: query ?? null, count: list.length, items: list });
    }),
);

server.registerTool(
  "eprostor_arso_describe",
  {
    title: "Opis servisa ali sloja ARSO",
    description: `Opis servisa iz ${SRC_ARSO_ALL}: sloji (tudi skupinski in podsloji), SR (wkid), obseg, zmožnosti, merila in opozorila (npr. testni dokument, podsloji brez opisa); z layer_id pa polja sloja. legend: true doda razrede iz legende. Napake ArcGIS (500 »json«, 504) vrne kot jasno sporočilo. / Describe an ARSO service or one layer.`,
    inputSchema: {
      service: z.string().describe("Pot servisa, npr. 'AO_UWWTD_D96', 'KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer' ali 'geohub:DRSV/Varstvo_voda' (DRSV GeoHub)"),
      layer_id: z.number().int().min(0).optional().describe("ID sloja za seznam polj"),
      legend: z.boolean().default(false).describe("Dodaj legendo (razrede)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      if (a.layer_id !== undefined) {
        const d = await catalog.describeLayer(a.service, a.layer_id);
        return ok(formatArsoLayerDetails(d), { ...d });
      }
      const info = await catalog.describeService(a.service);
      const legend = a.legend ? await catalog.legend(a.service).catch(() => null) : null;
      return ok(formatArsoServiceInfo(info, legend), { ...info, legend });
    }),
);

server.registerTool(
  "eprostor_arso_any_identify",
  {
    title: "Identify na poljubnem servisu ARSO",
    description: `Identify na poljubnem servisu (${SRC_ARSO_ALL}) za parcelo (poligon; eid ali ko + st_parcele) ali točko x,y (D96/TM ali WGS84). / Identify on any ARSO MapServer at a parcel polygon or point.`,
    inputSchema: {
      service: z.string().describe("Pot servisa, npr. 'AO_UWWTD_D96'"),
      ...locShapeAny(),
      layers: z.array(z.number().int().min(0)).optional().describe("ID-ji slojev (privzeto vsi)"),
      tolerance_m: z.number().min(0).max(500).default(5).describe("Toleranca v m (privzeto 5)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const hasRef = !!a.eid || (a.ko !== undefined && !!a.st_parcele);
      const hasPt = a.x !== undefined && a.y !== undefined;
      if (hasRef === hasPt) throw new Error("Lokacijo podaj natanko na en način: (eid ali ko + st_parcele) ALI (x in y).");
      let geometry: ArsoGeometry;
      let label: string;
      if (hasRef) {
        const p = await client.getParcel(toRef(a));
        geometry = { polygon: ringsOfGeoJson(p.geometry) };
        label = `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}`;
      } else {
        const pt = toD96(a.x!, a.y!);
        geometry = { point: pt };
        label = `točka E ${pt.e}, N ${pt.n}`;
      }
      const hits = await catalog.identify(a.service, geometry, { layers: a.layers, toleranceM: a.tolerance_m });
      return ok(formatArsoAnyIdentify(hits, `## ${a.service}: sloji na lokaciji ${label}`), { service: a.service, location: label, count: hits.length, items: hits });
    }),
);

server.registerTool(
  "eprostor_arso_any_query",
  {
    title: "Query na poljubnem sloju ARSO",
    description: `Atributna/prostorska poizvedba na poljubnem sloju poljubnega servisa (${SRC_ARSO_ALL}): where (SQL), točka x,y s polmerom distance_m ali obseg bbox; count_only vrne le število. / Query any layer of any ARSO service.`,
    inputSchema: {
      service: z.string().describe("Pot servisa, npr. 'AO_UWWTD_D96'"),
      layer_id: z.number().int().min(0).describe("ID sloja (gl. eprostor_arso_describe)"),
      where: z.string().optional().describe("SQL pogoj (privzeto 1=1)"),
      x: z.number().optional().describe("E (D96/TM) ali lat (WGS84)"),
      y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
      distance_m: z.number().positive().optional().describe("Polmer okoli točke v m"),
      bbox: z.array(z.number()).length(4).optional().describe("Obseg [minE, minN, maxE, maxN] v EPSG:3794"),
      out_fields: z.array(z.string()).optional().describe("Polja (privzeto vsa)"),
      limit: z.number().int().min(1).max(1000).default(50).describe("Največ zapisov (privzeto 50)"),
      count_only: z.boolean().default(false).describe("Vrni le število zapisov"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      if ((a.x === undefined) !== (a.y === undefined)) throw new Error("Za točko podaj oba, x in y.");
      const point = a.x !== undefined ? toD96(a.x, a.y!) : undefined;
      const r = await catalog.query(a.service, a.layer_id, { where: a.where, point, envelope: a.bbox as [number, number, number, number] | undefined, distanceM: a.distance_m, outFields: a.out_fields, limit: a.limit, returnCountOnly: a.count_only });
      return ok(formatArsoAnyQuery(r, a.count_only), { ...r, where: a.where ?? "1=1" });
    }),
);

server.registerTool(
  "eprostor_vvo",
  {
    title: "Vodovarstvena območja (VVO)",
    description:
      `Vodovarstvena območja (državni in občinski nivo; I.–IV. varstveni režim, območje zajetja) za parcelo, KO, točko ali obseg. ` +
      `Strategija: (1) javni sloji VVO po vrsti (DRSV GeoHub, nato ARSO): ${VVO_SOURCES.map((s) => `${s.service} ${s.layers.map((l) => l.id).join("/")}`).join("; ")}; ` +
      `(2) po želji iskanje po celotnem katalogu ARSO; (3) posreden pokazatelj – aglomeracija z oznako VVO (Atlas okolja, sloj 40); ` +
      `(4) če noben vir ne odgovori: jasno sporočilo in uradni viri (uredbe/odloki, DRSV) – con nikoli ne izmisli. ` +
      `Prvi vir (DRSV GeoHub) običajno odgovori v < 1 s; če ne, preizkusi virov ARSO tečejo hkrati (ti pogosto vrnejo 504 po ~50 s). render: true vrne še sliko (DOF + kataster + VVO, če vir deluje). / Water protection zones for a parcel, cadastral municipality, point or bbox.`,
    inputSchema: {
      ...refShape,
      x: z.number().optional().describe("E (D96/TM) ali lat (WGS84)"),
      y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
      bbox: z.array(z.number()).length(4).optional().describe("Obseg [minE, minN, maxE, maxN] v EPSG:3794"),
      render: z.boolean().default(false).describe("Vrni še sliko PNG z metapodatki"),
      search_catalog: z.boolean().default(false).describe("Korak 2: preišči celoten katalog ARSO (počasno, ~140 opisov)"),
      max_sources: z.number().int().min(1).max(VVO_SOURCES.length).optional().describe(`Največ znanih virov v koraku 1 (privzeto ${VVO_SOURCES.length})`),
      width: z.number().int().min(100).max(2000).optional().describe("Širina slike v px"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const hasPt = a.x !== undefined || a.y !== undefined;
      const n = [!!a.eid || a.ko !== undefined, hasPt, !!a.bbox].filter(Boolean).length;
      if (n !== 1) throw new Error("Cilj podaj natanko na en način: eid, ko (+ st_parcele), x in y ALI bbox.");
      if (hasPt && (a.x === undefined || a.y === undefined)) throw new Error("Za točko podaj oba, x in y.");
      const target: VvoTarget = a.bbox
        ? { bbox: a.bbox as [number, number, number, number] }
        : hasPt
          ? { point: { x: a.x!, y: a.y! } }
          : a.eid || a.st_parcele
            ? { parcel: toRef(a) }
            : { ko: a.ko! };
      const r = await findVvo(client, catalog, target, { searchCatalog: a.search_catalog, maxSources: a.max_sources });
      if (!a.render) return ok(formatVvo(r), { ...r });
      const m = await renderVvoMap(client, r, { width: a.width, invocation: `eprostor_vvo ${JSON.stringify(a)}` });
      const { png, ...meta } = m;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: formatVvo(r, { vvoLayer: m.vvoLayer }) },
        ],
        structuredContent: { ...r, image: meta },
      };
    }),
);

function locShapeAny() {
  return {
    ...refShape,
    x: z.number().optional().describe("E (D96/TM) ali lat (WGS84) – namesto parcele"),
    y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
  };
}

// ------------------------------------------------------------------ ceste in stacionaža

const SRC_ROADS = "DRSI (državne ceste in PLDP prek ARSO Atlas okolja) + GURS zbirni kataster GJI";

/** Lokacija: parcela (eid ali ko + st_parcele) ALI točka x,y. */
function toLocation(a: { eid?: string; ko?: string | number; st_parcele?: string; x?: number; y?: number }): LocationInput {
  const hasRef = !!a.eid || (a.ko !== undefined && !!a.st_parcele);
  const hasPt = a.x !== undefined || a.y !== undefined;
  if (hasRef === hasPt) throw new Error("Lokacijo podaj natanko na en način: (eid ali ko + st_parcele) ALI (x in y).");
  if (hasPt) {
    if (a.x === undefined || a.y === undefined) throw new Error("Za točko podaj oba, x in y.");
    return { x: a.x, y: a.y };
  }
  return toRef(a);
}

const locShape = {
  ...refShape,
  x: z.number().optional().describe("E (D96/TM) ali lat (WGS84) – namesto parcele"),
  y: z.number().optional().describe("N (D96/TM) ali lon (WGS84)"),
};

server.registerTool(
  "eprostor_roads_near",
  {
    title: "Ceste v polmeru (GJI)",
    description:
      `Vse javne ceste (državne, lokalne LC, javne poti JP, gozdne) v polmeru okoli parcele (centroid) ali točke – zbirni kataster GJI GURS (sloj SI.GURS.KGI:CESTE_L, GetFeatureInfo). ` +
      `Vrne kategorijo (šifra ATR1; v živo preverjene le 5=R1, 10=JP, 17=gozdna), številko ceste/odseka (ATR4), ime, upravljavca (MAT_ST: 5854814 RS/DRSI, 5880165 Občina Loška dolina, 5786380 SiDG), začetek stacionaže (ATR3, državne) in dolžino v oknu. ` +
      `/ Public roads (incl. municipal) near a parcel or point from the GURS GJI utility cadastre.`,
    inputSchema: {
      ...locShape,
      radius_m: z.number().positive().max(2000).default(DEFAULT_ROADS_RADIUS_M).describe(`Polmer v m (privzeto ${DEFAULT_ROADS_RADIUS_M}, največ 2000)`),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const r = await roads.roadsNear(toLocation(a), a.radius_m);
      return ok(formatRoadsNear(r, VERIFIED_CATEGORY_CODES), { ...r, count: r.items.length });
    }),
);

server.registerTool(
  "eprostor_road_station",
  {
    title: "Stacionaža na državni cesti",
    description:
      `Najbližja državna cesta (DRSI, sloj 63 ARSO) in stacionaža (km od začetka odseka) za parcelo (centroid) ali točko: kategorija, cesta, odsek, ime odseka, km, oddaljenost od osi, točka na osi. ` +
      `Stacionaža = STAC_ZAC pododseka + delež vzdolž geometrije × (STAC_KON − STAC_ZAC). Za dopise DRSI (»cesta R1 213, odsek 1366, km 9,517«). ` +
      `/ Nearest state road and chainage (km) for a parcel or point.`,
    inputSchema: {
      ...locShape,
      max_distance_m: z.number().positive().max(5000).default(DEFAULT_STATION_DISTANCE_M).describe(`Največja oddaljenost od ceste v m (privzeto ${DEFAULT_STATION_DISTANCE_M})`),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const s = await roads.stationAtPoint(toLocation(a), a.max_distance_m);
      return ok(formatStation(s), { ...s });
    }),
);

server.registerTool(
  "eprostor_road_point",
  {
    title: "Točka pri stacionaži",
    description: `Koordinate točke na državni cesti pri dani stacionaži (km ali m) odseka – ${SRC_ROADS}. Ob stacionaži izven odseka vrne veljavni obseg. / Point on a state road at a given chainage.`,
    inputSchema: {
      cesta: z.union([z.string(), z.number()]).describe("Številka ceste, npr. '213'"),
      odsek: z.union([z.string(), z.number()]).describe("Številka odseka, npr. '1366'"),
      km: z.number().min(0).optional().describe("Stacionaža v km (npr. 9.517)"),
      m: z.number().min(0).optional().describe("Stacionaža v m (namesto km)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const p = await roads.pointAtStation({ cesta: String(a.cesta), odsek: String(a.odsek), km: a.km, m: a.m });
      return ok(formatRoadPoint(p), { ...p });
    }),
);

server.registerTool(
  "eprostor_road_sections",
  {
    title: "Odseki državne ceste",
    description: `Odseki in pododseki državne ceste (DRSI, sloj 63 ARSO): ime odseka, uradna dolžina DOLZ_ODS, grafična dolžina, stacionaža pododsekov (ZAPST, STAC_ZAC, STAC_KON). Brez odseka vrne vse odseke ceste. / Sections and sub-segments of a state road with chainage.`,
    inputSchema: {
      cesta: z.union([z.string(), z.number()]).describe("Številka ceste, npr. '213'"),
      odsek: z.union([z.string(), z.number()]).optional().describe("Številka odseka, npr. '1366' (brez = vsi odseki ceste)"),
      include_geometry: z.boolean().default(false).describe("Če true, so lomljenke pododsekov (EPSG:3794) v structuredContent"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const list = await roads.stateRoadSections({ cesta: String(a.cesta), odsek: a.odsek !== undefined ? String(a.odsek) : undefined });
      const items = a.include_geometry ? list : list.map((s) => ({ ...s, subsegments: s.subsegments.map(({ path, ...rest }) => ({ ...rest, points: path.length })) }));
      return ok(formatRoadSections(list, `## Državna cesta ${a.cesta}${a.odsek !== undefined ? `, odsek ${a.odsek}` : ""}`), { cesta: String(a.cesta), odsek: a.odsek !== undefined ? String(a.odsek) : null, count: list.length, items });
    }),
);

server.registerTool(
  "eprostor_road_traffic",
  {
    title: "Štetje prometa (PLDP)",
    description:
      `Povprečni letni dnevni promet (PLDP) po letih za odsek državne ceste – DRSI štetje prometa prek ARSO Atlas okolja (sloji ${TRAFFIC_LAYERS.map((l) => `${l.label}=${l.layerId}`).join(", ")}; leta 2017 ni). ` +
      `Vrne PLDP in strukturo (MO, OA, BUS, LT, ST, TT, TP, TPP), števno mesto in povzetek trenda. / Annual average daily traffic per year for a state road section.`,
    inputSchema: {
      cesta: z.union([z.string(), z.number()]).describe("Številka ceste, npr. '213'"),
      odsek: z.union([z.string(), z.number()]).describe("Številka odseka, npr. '1366'"),
      years: z.array(z.number().int()).optional().describe("Omeji na leta, npr. [2019, 2023] (privzeto vsa)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const t = await roads.trafficCounts({ cesta: String(a.cesta), odsek: String(a.odsek), years: a.years });
      return ok(formatTraffic(t), { ...t, count: t.rows.length });
    }),
);

server.registerTool(
  "eprostor_junction_offset",
  {
    title: "Zamaknjeno križišče",
    description:
      `Analiza zamaknjenega križišča iz osi GJI (GURS, SI.GURS.KGI:CESTE_L): poišče glavno cesto (prednostno državno) in stranski cesti, priključeni nanjo; ` +
      `za vsako stransko os prilagodi premico (PCA) delu osi 12–45 m od vozlišča, jo preseče z glavno osjo in vrne zamik med presečiščema vzdolž osi ` +
      `(občutljivost: pasova 8–30 m in 20–60 m → min/max), kot in stran (levo/desno glede na smer stacionaže), stacionažo vozlišča in presečišč (ARSO 63, DRSI) ter ATR3 iz GJI. ` +
      `GJI pogosto generalizira zamaknjeno križišče v eno vozlišče – vrednost je informativna; dejanski zamik robov izmeri projektant/geodet. ` +
      `render: true vrne še sliko (DOF, kataster z mejami in številkami, brez stavb in poudarka; osi, podaljški premic, presečišči, kotirna črta »zamik ≈ …«, km vozlišča) z metapodatki v PNG. ` +
      `/ Staggered junction offset along the main road axis from GURS road centrelines, with optional annotated map.`,
    inputSchema: {
      ...locShape,
      radius_m: z.number().positive().max(500).default(DEFAULT_JUNCTION_RADIUS_M).describe(`Polmer iskanja osi GJI v m (privzeto ${DEFAULT_JUNCTION_RADIUS_M})`),
      render: z.boolean().default(false).describe("Vrni še sliko križišča (PNG)"),
      width: z.number().int().min(100).max(2000).optional().describe("Širina slike v px (privzeto 1200)"),
      bbox: z.array(z.number()).length(4).optional().describe("Obseg slike [minE, minN, maxE, maxN] v EPSG:3794 (privzeto 200 × 120 m okoli vozlišča)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const j = await roads.junctionOffset(toLocation(a), { radiusM: a.radius_m });
      const { main, sides, ...rest } = j;
      const structured: Record<string, unknown> = { ...rest, main: { ...main, path: undefined, pathPoints: main.path.length }, sides: sides.map(({ path, ...s }) => ({ ...s, pathPoints: path.length })) };
      const md = formatJunction(j);
      if (!a.render) return ok(md, structured);
      const m = await renderJunctionMap(client, j, {
        bbox: a.bbox as [number, number, number, number] | undefined,
        width: a.width,
        invocation: `eprostor_junction_offset ${JSON.stringify(a)}`,
      });
      const { png, ...meta } = m;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: `${md}\n\n${formatMap(meta)}` },
        ],
        structuredContent: { ...structured, image: meta },
      };
    }),
);

server.registerTool(
  "eprostor_road_profile",
  {
    title: "Prečni profil ceste (LiDAR)",
    description:
      `Prečni prerezi državne ceste iz izdelkov LiDAR GURS (CLSS, listi 1 × 1 km): širina asfalta, širina ravnine, prečni nagib, višinski skok ob robu ` +
      `ter meja cestnega zemljišča (parcele DRSI ali javnega dobra iz katastra GURS) in rezerva od roba asfalta do te meje. ` +
      `Prerezi so pravokotni na os DRSI (ARSO sloj 63): niz od km_from do km_to s korakom step_m ali en prerez v točki (x, y) na najbližji državni cesti. ` +
      `Rob asfalta: barvni infrardeči ortofoto POFI 0,16 m (NDVI, svetlost), ravnina DMR 0,5 m, ovire iz NDMP; natančnost ±0,3–0,5 m. ` +
      `Krošnje nad voziščem zakrijejo rob (širina je tedaj spodnja meja »≥«); v križiščih se asfalt nadaljuje v priključke (opomba). ` +
      `Orodje bere le DMR (~4 MB na list) v celoti, NDMP in POFI pa po vrsticah s HTTP Range (skupaj ~30 MB za 300 m); oblaka točk GKOT (200–350 MB na list) ne prenaša. ` +
      `render: true vrne tloris (DOF5, kataster, prereze, robove) in graf prerezov; obe sliki imata metapodatke v PNG. ` +
      `/ Road cross-sections (carriageway width, crossfall, road-land boundary) from GURS LiDAR rasters with optional images.`,
    inputSchema: {
      cesta: z.string().optional().describe("Številka državne ceste, npr. 213"),
      odsek: z.string().optional().describe("Odsek, npr. 1366"),
      km_from: z.number().min(0).optional().describe("Začetna stacionaža v km, npr. 9.40"),
      km_to: z.number().min(0).optional().describe("Končna stacionaža v km, npr. 9.70"),
      step_m: z.number().min(1).max(500).default(20).describe("Razmik prerezov v m (privzeto 20)"),
      half_width_m: z.number().min(3).max(40).default(15).describe("Polovica dolžine prereza v m (privzeto 15)"),
      x: z.number().optional().describe("E (D96/TM) ali lon/lat: en prerez v tej točki, pravokotno na najbližjo državno cesto"),
      y: z.number().optional().describe("N (D96/TM) ali lat"),
      render: z.boolean().default(false).describe("Vrni še tloris in graf prerezov (PNG)"),
      width: z.number().int().min(600).max(2000).optional().describe("Širina tlorisa v px (privzeto 1800, en prerez 1200)"),
    },
    annotations: ann,
  },
  async (a) =>
    run(async () => {
      const point = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : undefined;
      const r = await roadProfile(client, roads, { cesta: a.cesta, odsek: a.odsek, kmFrom: a.km_from, kmTo: a.km_to, stepM: a.step_m, halfWidthM: a.half_width_m, point });
      const md = formatRoadProfile(r);
      const structured: Record<string, unknown> = { ...r, sections: r.sections.map(({ bins, ...s }) => ({ ...s, bins: bins.length })) };
      if (!a.render) return ok(md, structured);
      const invocation = `eprostor_road_profile ${JSON.stringify(a)}`;
      const m = await renderProfileMap(client, r, { invocation, width: a.width });
      const c = renderProfileChart(r, { invocation });
      const { png, ...meta } = m;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "image" as const, data: c.png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: `${md}\n\n${formatMap(meta)}` },
        ],
        structuredContent: { ...structured, image: meta, chart: { width: c.width, height: c.height, metadata: c.metadata } },
      };
    }),
);

const FEATURE_TYPES_TEXT = `# Sloji WFS strežnika GURS (https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs)
WFS 2.0 (GeoServer), brez avtentikacije. Izvorni CRS: EPSG:3794 (D96/TM); izhod lahko reprojiciraš s srsName=EPSG:4326.
Parametri: typeName, cql_filter, propertyName, count, startIndex, srsName. Polno ime sloja je SI.GURS.KN:<IME>.
Zgodovinske različice imajo pripono _H (dodatna polja: DATUM_OD, DATUM_DO, STATUS_VELJAVNOSTI, POSTOPEK_ID_OD/DO).
Vsi sloji imajo tudi FEATUREID. Polni seznam polj: DescribeFeatureType (request=DescribeFeatureType&outputFormat=application/json).

## Katastrske občine in parcele
KATASTRSKE_OBCINE: EID_KATASTRSKA_OBCINA, KO_ID, NAZIV, SIFKO, GEOM, DATUM_SYS
PARCELE: EID, EID_PARCELA, PARCELA_ID, KO_ID, NAZIV, ST_PARCELE, POVRSINA, DOLOCITEV_POVRSINE, METODE_DOLOCITVE_POVRSINE_NAZIV_SL, UPRAVNI_STATUS_ID, UPRAVNI_STATUSI_NAZIV_SL, E_CEN, N_CEN, GEOM, DATUM_SYS, BONITETA, ZNESEK_KD, SKUPNI_DEL_ETAZNA_LASTNINA, GRAD_PARC, OMEJITEV
ISCI_PARCELE: EID, EID_PARCELA, KO_ID, NAZIV, ST_PARCELE, E_CEN, N_CEN  (hitro iskanje, brez geometrije)
OSNOVNI_PARCELE: EID_PARCELA, KO_ID, ST_PARCELE, POVRSINA, UPRAVNI_STATUS_ID, E_CEN, N_CEN, GEOM, BONITETA, DATUM_SYS
PARCELE_X_RPE_OBCINE: EID_PARCELA, KO_ID, ST_PARCELE, EID_OBCINA, RPE_OBCINE_SIFRA, RPE_OBCINE_NAZIV, DATUM_SYS
PARCELE_UPRAVLJAVCI: OSEBA_ID, NAZIV, MS_OSEBE, NASLOV, STATUS, KO_ID, ST_PARCELE, EID_PARCELA
LASTNISTVO_PRAVNIH_OSEB: OSEBA_ID, MS_OSEBE, NAZIV, NASLOV, EID_PARCELA, EID_STAVBA, EID_DEL_STAVBE, KO_ID, KO_NAZIV, ST_PARCELE, ST_STAVBE, E_CEN, N_CEN, TIP_LASTNISTVA, STATUS_LASTNIKA
KATASTRSKI_DOHODEK: EID_PARCELA, LETO, ZNESEK_KD, DATUM_SYS

## Raba in režimi (vezano na EID_PARCELA)
PARCELE_X_DEJANSKE_RABE: EID_PARCELA, EID_DEJANSKA_RABA, KG_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, PO_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, ST_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, IN_/IN1_/IN2_/IN3_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, VZ_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, NN_VRSTA_DEJANSKE_RABE_SIFRA/_NAZIV, DEJANSKE_RABE_NAZIV, DELEZ, DATUM_SYS
PARCELE_X_NAMENSKE_RABE: EID_PARCELA, VRSTA_NAMENSKE_RABE_ID, VRSTA_NAMENSKE_RABE_SIFRA, VRSTA_NAMENSKE_RABE_NAZIV_SL, VRSTA_NAMENSKE_RABE_OPIS_SL, OBCINA_ID, DELEZ, DATUM_SYS
PARCELE_X_POSEBNI_REZIMI: EID_PARCELA, VRSTE_DEJANSKE_RABE_SIFRA, VRSTE_DEJANSKE_RABE_NAZIV_SL, MASKA_OOM, MASKA_OOM_NAZIV, DELEZ, DATUM_SYS
PARCELE_X_GOZDNO_GOSP_OBM: EID_PARCELA, ODPRTOST, RASTISCNI_KOEFICIENT, DATUM_SYS
PARCELE_X_BONITETE: EID_PARCELA, EID_BONITETA, BONITETA, POVRSINA, DATUM_SYS
OBMOCJA_SPP: EID, EID_OBMOCJE_SP_PRAVICE, VRSTA_SIFRA, VRSTA_NAZIV_SL, VRSTA_OPIS_SL, ZACASNI_VPIS, ATRIBUTNA_POVRSINA, GEOM, EID_PARCELA, EID_GRADBENA_PARCELA, ZKNJ_PRAVICA_ID
DEJANSKE_RABE, NAMENSKE_RABE, POSEBNI_REZIMI, GOZDNO_GOSP_OBM, BONITETE: poligonski sloji z GEOM (ne vezani na parcelo)

## Stavbe in naslovi
STAVBE: EID, EID_STAVBA, KO_ID, NAZIV, ST_STAVBE, STEVILO_ETAZ, STEVILO_STANOVANJ, STEVILO_POSLOVNIH_PROSTOROV, BRUTO_TLORISNA_POVRSINA, TIPI_STAVB_NAZIV_SL, ELEKTRIKA, PLIN, VODOVOD, KANALIZACIJA, LETO_IZGRADNJE, LETO_OBNOVE_FASADE, LETO_OBNOVE_STREHE, VISINA_H1/H2/H3, E_CEN, N_CEN, RPE_OBCINE_NAZIV, DATUM_SYS; geometrije: CENTROID_GEOM, TLORIS_GEOM, NADZEMNI_GEOM, PODZEMNI_GEOM, TEREN_GEOM, OBRIS_GEOM (ni polja GEOM!), … (še ~80 šifrantskih polj)
STAVBE_PARCELE: EID_STAVBA_PARCELA, POVRSINA, KO_ID, NAZIV, ST_PARCELE, ST_STAVBE, EID_PARCELA, EID_STAVBA, E_CEN, N_CEN, GEOM, VRSTA_POVEZAVE_ID, DATUM_SYS  (povezava stavba ↔ parcela)
ISCI_STAVBE: EID, EID_STAVBA, KO_ID, NAZIV, ST_STAVBE, E_CEN, N_CEN
NASLOVI_HS: EID_HISNA_STEVILKA, OBCINA_SIFRA, OBCINA_NAZIV, NASELJE_SIFRA, NASELJE_NAZIV, ULICA_SIFRA, ULICA_NAZIV, POSTNI_OKOLIS_SIFRA, POSTNI_OKOLIS_NAZIV, HS_STEVILKA, HS_DODATEK, E, N, GEOM, EID_OBCINA, EID_NASELJE, EID_ULICA, EID_POSTNI_OKOLIS, KRAJEVNA_SKUPNOST_NAZIV, VASKA_SKUPNOST_NAZIV, SOLSKI_OKOLIS_NAZIV, UPRAVNA_ENOTA_NAZIV, STATISTICNA_REGIJA_NAZIV, KO_ID, ST_STAVBE, EID_STAVBA, DATUM_SYS, … (še volišča, okraji)
HISNE_STEVILKE: EID_HISNA_STEVILKA, HS_STEVILKA, HS_DODATEK, EID_STAVBA, EID_NASELJE, EID_ULICA, TIP_TABLICE, GEOM, EID_POSTNI_OKOLIS, DATUM_SYS, ST_HS
NASLOVI_STAVBE: EID_STAVBA, KO_ID, ST_STAVBE, EID_HISNA_STEVILKA, NASLOV_STAVBE, DATUM_SYS
DELI_STAVB: EID, EID_DEL_STAVBE, EID_STAVBA, EID_HISNA_STEVILKA, NAZIV, NASLOV, VRSTE_DEJANSKIH_RAB_DEL_ST_NAZIV_SL, POVRSINA, UPORABNA_POVRSINA, KO_ID, ST_STAVBE, ST_DELA_STAVBE, ST_STANOVANJA, ETAZNA_LASTNINA, NASLOV_DELA_STAVBE, DATUM_SYS, … (šifranti dvigalo, upravnik, status vpisa)
DELI_STAVB_V_STAVBI: EID_DEL_STAVBE, ST_DELA_STAVBE, KO_ID, ST_STAVBE, EID_STAVBA, NASLOV_DELA_STAVBE, UPORABNA_POVRSINA, POVRSINA, VRSTE_DEJANSKIH_RAB_DEL_ST_NAZIV_SL
DST_UPRAVLJAVCI: OSEBA_ID, NAZIV, MS_OSEBE, NASLOV, STATUS, KO_ID, ST_STAVBE, ST_DELA_STAVBE, EID_STAVBA, EID_DEL_STAVBE

## Meje, točke, daljice
UREJENE_MEJE: EID_DALJICA, TOCKA_ID_ZAC, TOCKA_ID_KON, UPRAVNI_STATUS_ID, UPRAVNI_STATUSI_SIFRA, UPRAVNI_STATUSI_NAZIV_SL, GEOM, DATUM_SYS
DALJICE: EID_DALJICA, TOCKA_ID_ZAC, TOCKA_ID_KON, UPRAVNI_STATUS_ID, UPRAVNI_STATUSI_NAZIV_SL, NATANCNOSTI_DOLOCITVE_POLOZAJA_NAZIV_SL, GEOM, DATUM_SYS
TOCKE: EID_TOCKA, KO_ID, ST_TOCKE, E, N, H, NATANCNOSTI_DOLOCITVE_POLOZAJA_NAZIV_SL, NATANCNOSTI_DOLOCITVE_VISINE_NAZIV_SL, NACINI_OZNACITVE_TOCK_NAZIV_SL, GEO_DATUMI_EN_NAZIV_SL, DATUM_SYS, …
PARCELE_X_DALJICE: EID_PARCELA, EID_DALJICA, EID_TOCKA, PRIPADNOST, DATUM_SYS

## Drugi sloji
GRADBENE_PARCELE, GP_NA_PARCELI_Z_AGG_STAVBAMI, GP_NA_STAVBI_Z_AGG_PARCELAMI, ETAZE, ETAZE_X_DELI_STAVB, PROSTORI, SESTAVINE_DST, OMEJITVE, OSEBE_PRAVNE_OS, UPRAVLJAVCI, UPRAVLJAVCI_X_PARCELE, UPRAVLJAVCI_X_DELI_STAVB, STAVBE_OBRIS, SEARCH_NEP_STANOVANJA

## Primeri CQL (ECQL)
KO_ID=1651 AND ST_PARCELE='610/9'
NAZIV ILIKE '%babno%'
INTERSECTS(GEOM, POINT(465052 56600))      -- koordinate v EPSG:3794 (E N)
BBOX(GEOM, 464500, 56000, 465500, 57000)
EID_PARCELA='<EID>'

## Lastniki (ločen REST servis, ne WFS)
https://ipi.eprostor.gov.si/javni-service-api/v1/external/std-service/features?featureType=JAVNI_SERVIS_LASTNIKI_PARCELE.JSON&filter=<EID_PARCELA>

## WMS sloji za sliko (orodje eprostor_map)
Vsi WMS 1.1.1, SRS=EPSG:3794, FORMAT=image/png, brez avtentikacije.
- Kataster: https://ipi.eprostor.gov.si/wms-si-gurs-g/wms/wms – LAYERS=SI.GURS.KN:OSNOVNI_PARCELE (STYLES nep_kn_parcele = meje, nep_kn_parcele_lbl = številke), SI.GURS.KN:STAVBE_OBRIS (nep_kn_stavbe). Poudarek parcele: SLD_BODY s filtrom EID_PARCELA.
- Raba: https://ipi.eprostor.gov.si/wms-si-gurs-kn/wms/wms – SI.GURS.KN:DEJANSKE_RABE (nep_skup_draba), SI.GURS.KN:NAMENSKE_RABE (nep_ost_namenska_raba); sloja sta neprosojna.
- Podlage: https://storitve.eprostor.gov.si/ows-pub-wms/wms – SI.GURS.ZPDZ:DOF5 (ortofoto), SI.GURS.DK:DTK50 (topografska karta; prazna pri obsegu pod ~1 km).
- ARSO Atlas okolja (ArcGIS REST export, bboxSR=imageSR=3794, format=png32): https://gis.arso.gov.si/arcgis/rest/services/Atlasokolja_javni_D96/MapServer/export
  ID-ji: 165 Natura 2000, 168 naravne vrednote, 169 EPO, 456–458 zavarovana območja (ZOS), 171 območne enote ZRSVN (NE zavarovano območje), 288 vodotoki, 114 podzemne vode, 157 jame, 236 erozijska, 237 plazljiva, 238 plazovita območja, 63 državne ceste, 447 PLDP 2023.
  Vodovarstvena območja (VVO) v tem servisu NISO – gl. razdelek »Vsi servisi ARSO in VVO« spodaj.

## ARSO Atlas okolja (orodja eprostor_arso_layers / eprostor_arso_identify / eprostor_arso_query / eprostor_water_check)
Osnova: https://gis.arso.gov.si/arcgis/rest/services/Atlasokolja_javni_D96/MapServer (ArcGIS REST, SR 3794, 224 slojev, imena s predpono lay_).
- identify: /identify?geometry=E,N|{"rings":[...]}&geometryType=esriGeometryPoint|esriGeometryPolygon&sr=3794&layers=all:ID,ID&tolerance=px&mapExtent=…&imageDisplay=w,h,96&f=json (1 px = 1 m).
- query: /<id>/query?where=1=1&geometry=E,N&geometryType=esriGeometryPoint&inSR=3794&spatialRel=esriSpatialRelIntersects&distance=300&units=esriSRUnit_Meter&outFields=*&f=json.
- Napake pridejo kot {"error":{code,message}} s HTTP 200. Atributi identify so nizi; prazne/Null/-999 orodje izpusti.
Nabori (sets): vode = ${ARSO_SETS.vode!.join(",")}; narava = ${ARSO_SETS.narava!.join(",")}; nevarnosti = ${ARSO_SETS.nevarnosti!.join(",")}; okolje = ${ARSO_SETS.okolje!.join(",")}; tla = ${ARSO_SETS.tla!.join(",")}; infrastruktura = ${ARSO_SETS.infrastruktura!.join(",")}.
Ključni sloji: 114 VODE_VT_PODZEMNE_VODE (IME_VOD_TE, VTPODV_ID, VOD_OBMOCJ), 38 OBC_OBM_PP_EVTRO_POLY (VODA, TELESA, SIFRA_VT), 288 VODE_KATEG_VODOTK (RAZRED, IME_VODOTO), 115 VODE_HIDGEO, 307–310 ZRC_SAZU_SLEDENJE_* (308: MESTO_V, TIP, MESTO_I, YV, XV),
165 NRAV_N2K, 168 NRAV_NAR_VRED, 156 NRAV_NAR_VRED_POINT, 169 NRAV_EPO, 172 ZIV_PROST_MEDVED, 456/457/458 NRAV_ZOS_ZAV_OBM_TOC/POLI/CON_POLI (zavarovana območja), 171 NRAV_ZRSVN_OBMOCJA (le območne enote ZRSVN: REG_ZAVOD, COUNT, POVR_HA), 157 NRAV_NV_JAME, 236/237/238 erozijska/plazljiva/plazovita, 388/390 potresna nevarnost, 40 OKOLJ_AGLOM_KCN (AGLO_IME, VVO), 63 INFR_DRZ_CESTE, 447 PLDP 2023, 335 RPE_OBCINE, 337 RPE_NASELJA, 1111 RPE_HS_DBARSO.
Sloj 308: atributa YV/XV NISTA v D96/TM – razdalje računaj iz geometrije (returnGeometry=true&outSR=3794).
Vodni kataster (vodno zemljišče / vodno javno dobro po ZV-1) ni javno dosegljiv – vir je DRSV. VVO: gl. spodaj. Zemljiška knjiga: eZK (https://evlozisce.sodisce.si/esodstvo/ → esodisce.si) zahteva prijavo; javnega API-ja ni.

## Ceste in stacionaža (orodja eprostor_roads_near / eprostor_road_station / eprostor_road_point / eprostor_road_sections / eprostor_road_traffic)
- Državne ceste (DRSI): ARSO sloj 63 lay_INFR_DRZ_CESTE (SR 3794). Polja: KATEGORIJA (AC/HC/G1/G2/R1/R2/R3/RT), CESTA, ODSEK, ODSEK_IME, DOLZ_ODS (uradna dolžina m), DOLZ_GRF, ZAPST (vrstni red pododseka), PODOD_IME, STAC_ZAC, STAC_KON (m od začetka odseka).
  Geometrija: returnGeometry=true&outSR=3794 → paths (ena lomljenka na pododsek; začetek ↔ STAC_ZAC, konec ↔ STAC_KON). Poizvedba: where=CESTA='213' AND ODSEK='1366'&orderByFields=ZAPST ali točka + distance.
  Stacionaža točke = STAC_ZAC + (razdalja vzdolž lomljenke / dolžina lomljenke) × (STAC_KON − STAC_ZAC). Primer: 213/1366 PUDOB-BABNO POLJE, 14 pododsekov, 0–10280.67 m (DOLZ_ODS 10357), vaško jedro ≈ km 9,517.
- Štetje prometa PLDP (DRSI) po letih, isti MapServer: ${TRAFFIC_LAYERS.map((l) => `${l.label}→${l.layerId}`).join(", ")} (leta 2017 ni). Polja: IVRC, CESTA, ODSEK, PROMODS_PO, STM, IME_STM, PLDP, MO, OA, BUS, LT, ST, TT, TP, TPP.
- Vse javne ceste (tudi občinske LC/JP): GURS zbirni kataster GJI, samo WMS GetFeatureInfo (brez WFS): https://storitve.eprostor.gov.si/ows-pub-wms/wms?REQUEST=GetFeatureInfo&LAYERS=SI.GURS.KGI:CESTE_L&QUERY_LAYERS=SI.GURS.KGI:CESTE_L&SRS=EPSG:3794&BBOX=…&WIDTH=50&HEIGHT=50&X=25&Y=25&INFO_FORMAT=application/json&FEATURE_COUNT=50&BUFFER=25
  Polja: ID_UPR, SIF_VRSTE (1101), CC_KLAS (21110 državna / 21120 lokalna), ATR1 (kategorija: preverjeno 5=R1, 10=JP, 17=gozdna cesta; ostale kode po šifrantu GJI niso preverjene), ATR3 (začetek stacionaže pododseka, državne), ATR4 (št. odseka oz. ceste), OPIS (ime), MAT_ST (upravljavec: 5854814 RS/DRSI, 5880165 Občina Loška dolina, 5786380 SiDG).
  Strežnik omeji BUFFER na ~25 px, zato je okno grobo (1 px = polmer/25 m). Nekateri OPIS pridejo z mojibake ('BlaĹľev Ĺľleb') – orodje jih popravi in zapise združi.
- Slika: eprostor_map z roads: true doda sloj GJI CESTE_L; arso_layers 63 (državne ceste) in 447 (PLDP 2023).

## Javni lastniki in upravljavci (orodji eprostor_public_parcels / eprostor_public_map)
- LASTNISTVO_PRAVNIH_OSEB: le pravne osebe; vrstice za parcele (EID_PARCELA) in dele stavb (EID_PARCELA null, EID_DEL_STAVBE). Brez deleža (delež da javni-service-api lastniki, po parceli). Ena parcela ima lahko več vrstic (solastnina).
  Poizvedba za KO: cql_filter=KO_ID=1651 (count do 5000 v eni zahtevi). KO 1651: 544 vrstic za parcele, 34 za dele stavb.
- PARCELE_UPRAVLJAVCI (OSEBA_ID, NAZIV, MS_OSEBE, STATUS Začasen/Dokončen, EID_PARCELA). Upravni akt in datum vpisa: UPRAVLJAVCI_X_PARCELE (UPRAVLJAVEC_ID, EID_PARCELA, UPRAVNI_AKT, DATUM_VPISA, STATUS_UPRAVLJAVCA_NAZIV_SL)
  → UPRAVLJAVCI (UPRAVLJAVEC_ID → OSEBA_ID) → ujemanje po (EID_PARCELA, OSEBA_ID, status).
- Razredi (Gozdar, dz0ny/gozdar): naziv se začne z »JAVNO DOBRO« → javno_dobro; »Družbena lastnina« → druzbena; vsebuje »REPUBLIKA SLOVENIJA« → drzava; »OBČIN« → obcina; sicer podjetje. Pri solastnini prednost drzava > javno_dobro > obcina > druzbena > podjetje.
- Karta: GetMap na OSNOVNI_PARCELE s SLD_BODY (en FeatureTypeStyle na razred, ogc:Or po EID_PARCELA), poslano kot POST.
- Celotna občina ali država: JGP paket »Parcele« po občinah (CSV osebe_par, imetniki_*, upravljavci_parc, upravljavci_x_parcele; CC BY 4.0):
  https://ipi.eprostor.gov.si/jgp-service-api/display-views/groups/129/composite-products/7/file?filterParam=OBCINE&filterValue=<šifra> → JSON {url} → ZIP.

## Zamaknjeno križišče (orodje eprostor_junction_offset) in anotacije
- GJI CESTE_L generalizira zamaknjeno križišče: glavna cesta je razdeljena v vozlišču (npr. R1 odsek 1366: ID 17524728 konča, ID 17509917 začne z ATR3 9532), obe stranski JP pa se začneta v ISTEM vozlišču; zadnjih ~10 m osi se ukrivi v vozlišče.
- Metoda: premica (PCA, vzorci na 0,5 m) skozi del stranske osi 12–45 m od vozlišča → presečišče z glavno osjo (±40 m) → zamik = razdalja presečišč vzdolž osi; občutljivost 8–30 m in 20–60 m. Informativno – robove izmeri projektant/geodet.
- Anotacije na sliki (eprostor_map: annotations): GetMap na ${"https://ipi.eprostor.gov.si/wms-si-gurs-g/wms/wms"} SAMO s SLD_BODY (brez LAYERS/STYLES; prazen LAYERS → »No LAYERS has been requested«); UserLayer z InlineFeature (GML 2 gml:coordinates BREZ srsName – srsName="EPSG:3794" vrže IllegalArgumentException); slog po atributu sid (ogc:Filter), napisi TextSymbolizer s Halo. Nad ~6000 znaki gre SLD_BODY v telo POST (application/x-www-form-urlencoded).
## Vsi servisi ARSO in VVO (orodja eprostor_arso_services / _describe / _any_identify / _any_query / eprostor_vvo)
- Katalog: https://gis.arso.gov.si/arcgis/rest/services?f=json (koren) + /<Mapa>?f=json (Advanced, GPtools, Hosted, KakovostPodzemnihVoda, KakovostPovrsinskihVoda, KakovostTal, Narcis, Nukleus, Portal, seizmologija, Sinica, StoryMap, Tasks, Utilities, VISFRIM …); 8. 10. 2026: 139 servisov (83 MapServer, 38 FeatureServer, 13 GPServer, 2 ImageServer …).
  Imena s šumniki (npr. Hosted/Seznam_šol_…) morajo biti URL-kodirana. Rastri: DOF_D96TM_<leta> (1990–2024), Lidar_hillshade_D96TM, Slovenija_DMR_D96TM (ImageServer → exportImage).
- SR: večina 3794; 11 servisov v 3912 (D48/GK, npr. KakovostPodzemnihVodaVVO, Povrsinske_VVO, Topografske_karte_ARSO_nova_MGI3912). Orodja vedno pošljejo sr/inSR/outSR/bboxSR/imageSR=3794.
  Približen premik D96→D48 na Babnem Polju: E +372 m, N −486 m (Atlas okolja izpiše GKY/GKX ob E/N; pri 5 točkah ujemanje na 1 m); drugod do ~10 m drugače.
- VVO – DELUJOČ vir (8. 10. 2026): DRSV GeoHub https://geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer (3794; v orodjih geohub:DRSV/Varstvo_voda):
  5360 skupina, 5361 VVO po predpisu Vlade RS, 5362 VVO po občinskih odlokih, 5363 arteški vodonosnik, 5364 vrelčni nivo; 5365–5369 načrtovana VVO. Uporablja ga pregledovalnik PIS (tematika 118).
  VODOVARSTV = oznaka območja (Atlas okolja jo izpiše kot »ID območja«); pravnega akta ni v atributih.
- VVO prek ARSO (polja VVO_ID, ID_REG_VVO, VVO_IME, OBM_TIP, REZIM_ID, REZIM_IME, KATEG_ID, KATEG_IME, SODRSV_*, VODOVARSTV, OPOMBE):
  AO_UWWTD_D96/MapServer 53 lay_VODE_VVO_DRZ_NIVO, 54 lay_VODE_VVO_OB_NIVO; Narcis/NarcIS_podporni_podatki/MapServer 63 vodovarstvena_obmocja_vlada_D96, 64 …_obcine_D96;
  KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer 0 (državni) in 1 (občinski) – skupina 2; opis /0 in /1 vrne {"error":{"code":500,"message":"json"}}, dokument »Test.aprx«, obseg NaN; legenda deluje.
  8. 10. 2026: opisi slojev in legenda delujejo, VSE poizvedbe/identify/export na teh servisih (tudi ne-VVO sloj 52 AO_UWWTD_D96 in Narcis 66) vrnejo 504 po ~50 s → vir podatkov nedosegljiv.
  Spletni Atlas okolja riše VVO prek lastnega posrednika (atlasokolja/gis/MapImage.ashx?mid=DRSV_sloji&…&sessionid=…) – vezan na sejo, orodje ga ne uporablja.
- Napake: {"error":{code,message}} s HTTP 200; 500 »json« = podsloj ni javno dostopen / pokvarjen vir; 502/503/504 = servis ne odgovarja (en ponovni poskus, 60 s na zahtevo).
- Metapodatki: vsaka slika ima iTXt (Title, Description, Source z URL-ji slojev, Software, Comment s klicem in izračuni, Creation Time, Copyright).
`;

server.registerResource(
  "feature-types",
  "eprostor://feature-types",
  {
    title: "Sloji in polja WFS GURS",
    description: "Seznam slojev (feature types) in njihovih polj na WFS strežniku GURS, s primeri CQL filtrov.",
    mimeType: "text/plain",
  },
  async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/plain", text: FEATURE_TYPES_TEXT }] }),
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("eprostor-mcp-server 0.1.0 pripravljen (stdio)\n");
}

main().catch((e) => {
  process.stderr.write(`eprostor-mcp-server: usodna napaka: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  process.exit(1);
});
