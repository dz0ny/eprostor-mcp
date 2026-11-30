#!/usr/bin/env node
/**
 * eprostor: CLI za javni vpogled v kataster GURS.
 * Argumente razčleni node:util parseArgs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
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
import type { ParcelRef } from "./types";

const USAGE = `eprostor – javni vpogled v kataster nepremičnin GURS (ipi.eprostor.gov.si)

Uporaba:
  eprostor <podukaz> [argumenti] [možnosti]

Podukazi:
  ko <iskanje>                     Išči katastrsko občino po delu imena ali KO_ID
  parcela <ko> <št>                Podatki o parceli (KO = id ali ime, npr. 1651 ali "babno polje")
  parcela --eid <EID>              Podatki o parceli po EID
  raba <ko> <št>                   Dejanska/namenska raba, posebni režimi, bonitete
  lastniki <ko> <št>               Lastniki parcele (javni servis; fizične osebe maskira GURS)
  upravljavci <ko> <št>            Upravljavci parcele
  tocka <x> <y>                    Parcela na točki: E N (D96/TM) ali lat lon (WGS84) – samodejno
  naslov <naselje> <hš> [--ulica U]  Išči naslov (hišno številko)
  parcele <ko> [--limit N] [--offset N]  Seznam parcel v KO (privzeto 100)
  wfs <sloj> [--cql ..] [--prop A,B] [--count N] [--start N] [--srs EPSG:4326]
                                   Surova WFS poizvedba (npr. sloj PARCELE)
  slika <ko> <št> [--out pot.png]  Slika karte parcele (ortofoto + kataster, parcela poudarjena)
  slika --tocka <x> <y> [--radius N]   Slika karte okoli točke (D96/TM ali WGS84, privzeto 150 m)
  slika --bbox minE,minN,maxE,maxN     Slika karte za obseg v EPSG:3794
  arso-sloji [--skupina vode] [--isci ime]  Seznam slojev ARSO Atlas okolja
  arso <ko> <št> [--set vode,narava] [--sloji 114,288] [--tol 5] [--centroid]
                                   Sloji ARSO, ki vsebujejo parcelo (poligon)
  arso --tocka <x> <y>             Sloji ARSO na točki (D96/TM ali WGS84)
  arso-query <id> [--where ..] [--tocka <x> <y> --radius N] [--polja A,B] [--limit N]
                                   Poizvedba na enem sloju ARSO (npr. 288 vodotoki)
  voda <ko> <št> [--radius N]      Preverjanje vode: kataster + ARSO + ZK/DRSV seznam + dopis
  vvo <ko> [<št>] [--slika pot.png]    Vodovarstvena območja za KO ali parcelo (DRSV GeoHub, nato ARSO)
  vvo --tocka <x> <y> | --bbox a,b,c,d  … za točko ali obseg; --isci-katalog, --viri N
  arso-servisi [--mapa F] [--isci Q]   Vsi servisi ARSO (koren + mape: MapServer, FeatureServer, ImageServer …)
  arso-opis <servis> [--sloj N] [--legenda]  Opis servisa (sloji, SR, obseg) ali sloja (polja)
  arso-id <servis> <ko> <št> | --tocka <x> <y> [--sloji 0,1] [--tol N]
                                   Identify na poljubnem servisu ARSO (parcela = poligon)
  arso-poizvedba <servis> <sloj> [--where ..] [--tocka <x> <y> --radius N] [--bbox a,b,c,d] [--polja A,B] [--limit N] [--stevilo]
                                   Query na poljubnem sloju poljubnega servisa ARSO
  ceste <ko> <št> [--radius N]     Vse javne ceste (GJI) v polmeru okoli parcele (privzeto 250 m)
  ceste --tocka <x> <y> [--radius N]   … okoli točke (D96/TM ali WGS84)
  stacionaza <ko> <št> [--max N]   Najbližja državna cesta in km (stacionaža) za parcelo
  stacionaza --tocka <x> <y>       … za točko
  tocka-km <cesta> <odsek> <km>    Točka na državni cesti pri stacionaži (km)
  odseki <cesta> [odsek]           Odseki/pododseki državne ceste s stacionažo
  promet <cesta> <odsek> [--leta 2019,2023]  Štetje prometa PLDP po letih
  krizisce <ko> <št> [--radius N] [--slika pot.png] [--width N] [--bbox a,b,c,d]
                                   Zamaknjeno križišče: zamik stranskih cest vzdolž glavne osi (osi GJI)
  krizisce --tocka <x> <y> ...     … okoli točke (D96/TM ali WGS84; privzeti polmer 60 m)
  profil <cesta> <odsek> --od KM --do KM [--korak 20] [--polovica 15] [--slika tloris.png] [--graf graf.png]
                                   Prečni profil ceste iz LiDAR GURS (CLSS): širina asfalta, nagib, cestno zemljišče
  profil --tocka <x> <y> ...       … en prerez v točki, pravokotno na najbližjo državno cesto
  javni <ko> [--lastnik Q] [--upravljavec Q] [--razredi a,b] [--seznam] [--limit N] [--offset N]
                                   Javni lastniki (pravne osebe) in upravljavci v KO: zbirnik ali seznam
  javni-karta <ko> [--bbox a,b,c,d] [--lastnik Q] [--upravljavec Q] [--razredi a,b] [--width N] [--out pot.png]
  javni-karta --bbox a,b,c,d ...   Karta javnih lastnikov (polnila) in upravljavcev (črtkano); KO iz obsega

Pri podukazih raba/lastniki/upravljavci lahko namesto <ko> <št> podaš --eid <EID>.

Možnosti za slika:
  --out pot.png        Izhodna datoteka (privzeto karta_<ko>_<št>.png v trenutni mapi)
  --basemap dof|dtk50|none   Podlaga (privzeto dof = ortofoto DOF5; dtk50 le pri obsegu nad ~1 km)
  --width N            Širina v px (privzeto 1200, največ 2000)
  --padding N          Rob okoli parcele v m (privzeto 60)
  --overlay a,b        Sloji rabe: dejanska_raba, namenska_raba
  --arso 165,171       Sloji ARSO Atlas okolja (ID-ji)
  --arso-servis S[:a,b]  Poljuben servis ARSO kot sloj (export), npr. DOF_D96TM_2024, Lidar_hillshade_D96TM,
                       Slovenija_DMR_D96TM, AO_UWWTD_D96:53,54 (VVO); lahko večkrat
  --no-labels          Brez številk parcel
  --no-buildings       Brez obrisov stavb
  --roads              Sloj vseh javnih cest (GJI CESTE_L)
  --no-highlight       Brez rdečega poudarka parcele
  --anotacije a.json   Risbe (osi, točke, mnogokotniki v EPSG:3794) – seznam JSON, gl. README »Anotacije«
  --anotacije-vir T    Izvor geometrij anotacij za metapodatke (npr. "GURS GJI CESTE_L")
  --naslov T, --opis T Naslov (Title) in en stavek opisa (Description) v metapodatkih PNG

Možnosti za krizisce:
  --radius N           Polmer iskanja osi GJI v m (privzeto 60)
  --slika pot.png      Shrani še sliko (ortofoto + kataster + osi, presečišči, kotirna črta, km)
  --width N, --bbox minE,minN,maxE,maxN   Širina in obseg slike (privzeto 200 × 120 m okoli vozlišča)

Možnosti za profil:
  --od KM, --do KM     Stacionaža prvega in zadnjega prereza (km), npr. 9.40 in 9.70
  --korak N            Razmik prerezov v m (privzeto 20; največ 40 prerezov)
  --polovica N         Polovica dolžine prereza v m (privzeto 15)
  --slika pot.png      Tloris: DOF5 + kataster + prerezi, asfalt, robovi, cestno zemljišče
  --graf pot.png       Graf prerezov (višine DMR, trak CIR, robovi); --stolpci N za mrežo
  --width N, --bbox minE,minN,maxE,maxN   Širina in obseg tlorisa
  Prenosi gredo v EPROSTOR_LIDAR_CACHE (privzeto ~/.cache/eprostor-mcp/lidar). DMR ~4 MB na list v celoti,
  NDMP in POFI le potrebne vrstice (HTTP Range). Oblaka točk GKOT (200–350 MB na list) orodje ne prenaša.

Možnosti za javni / javni-karta:
  --lastnik Q          Del naziva lastnika (brez razlik v črkah in strešicah); lahko večkrat
  --upravljavec Q      Del naziva ali oznaka upravljavca (DRSI, SiDG, Sklad KZG, DRSV, MNZ, občina); lahko večkrat.
                       Pri javni-karta je vsak upravljavec črtkana obroba svoje barve.
  --razredi a,b        drzava, obcina, javno_dobro, druzbena, podjetje (javni: še samo_upravljavec)
  --seznam             Izpiši še seznam parcel (privzeto le zbirnik)
  --brez-upravljavcev  Brez upravljavcev in parcel le z upravljavcem
  --labels / --no-labels   Številke parcel na karti (privzeto le pod 1 m/px; stavbe se ne rišejo)
  Fizične osebe niso nikoli prikazane (le sloja LASTNISTVO_PRAVNIH_OSEB in PARCELE_UPRAVLJAVCI).

Možnosti za arso / arso-query / voda:
  --set a,b            Nabori slojev: vode, narava, nevarnosti, okolje, tla, infrastruktura (privzeto vode,narava,nevarnosti)
  --sloji 114,288      Dodatni ID-ji slojev; --set "" --sloji "" = vsi sloji
  --tol N              Toleranca identify v m (privzeto 5)
  --centroid           Pri parceli uporabi centroid namesto poligona
  --where "A='b'"      SQL pogoj (arso-query)
  --polja A,B          Polja (arso-query)
  --radius N           Polmer v m (arso-query --tocka, voda: privzeto 300, ceste: privzeto 250)

Možnosti za stacionaza / promet:
  --max N              Največja oddaljenost od državne ceste v m (privzeto 500)
  --leta 2019,2023     Omeji štetje prometa na leta

Globalne možnosti:
  --json        Izpiši JSON namesto markdowna
  --wgs84       Geometrija v WGS84 (EPSG:4326) namesto D96/TM (EPSG:3794)
  --geometry    Vključi geometrijo v JSON izhod (parcela, tocka)
  -h, --help    Ta pomoč

Primeri:
  eprostor ko babno
  eprostor parcela "babno polje" 610/9
  eprostor parcela 1651 610/9 --json --geometry --wgs84
  eprostor raba 1651 1322
  eprostor lastniki 1651 290/9
  eprostor tocka 45.648 14.552
  eprostor naslov "Babno Polje" 55
  eprostor parcele 1651 --limit 20 --offset 40
  eprostor wfs PARCELE --cql "KO_ID=1651 AND ST_PARCELE='610/9'" --prop EID_PARCELA,POVRSINA
  eprostor slika "babno polje" 610/9 --overlay namenska_raba --arso 165,171
  eprostor slika --tocka 45.648 14.552 --radius 200 --basemap dtk50 --out center.png
  eprostor arso-sloji --skupina vode
  eprostor arso "babno polje" 1322 --set vode
  eprostor arso --tocka 464243.57 56326.03 --sloji 114,288,40 --tol 30
  eprostor arso-query 288 --tocka 464243.57 56326.03 --radius 300 --polja RAZRED,IME_VODOTO
  eprostor voda "babno polje" 1322
  eprostor vvo 1651
  eprostor vvo 1651 1322 --slika vvo.png
  eprostor arso-servisi --mapa KakovostPodzemnihVoda
  eprostor arso-opis AO_UWWTD_D96 --sloj 54
  eprostor arso-poizvedba AO_UWWTD_D96 54 --bbox 462502,52869,466498,59534 --stevilo
  eprostor slika --bbox 464500,56000,465700,56900 --arso-servis DOF_D96TM_1997_2000 --basemap none
  eprostor stacionaza "babno polje" 610/9
  eprostor tocka-km 213 1366 9.5
  eprostor promet 213 1366 --leta 2019,2023
  eprostor ceste --tocka 45.648 14.552 --radius 300
  eprostor odseki 213 1366
  eprostor slika "babno polje" 610/9 --roads --arso 63
  eprostor krizisce --tocka 465088.92 56634.32 --slika krizisce.png --width 1800
  eprostor slika --bbox 464890,56514,465300,56744 --no-highlight --anotacije osi.json
  eprostor javni 1651
  eprostor javni 1651 --upravljavec DRSI --seznam
  eprostor javni 1651 --lastnik "občina loška dolina" --seznam
  eprostor javni-karta 1651 --razredi drzava,obcina,javno_dobro --out javni.png
  eprostor javni-karta --bbox 464500,56000,465700,56900 --upravljavec DRSI --upravljavec občina --width 1800

Vir: javni vpogled GURS, brez avtentikacije; podatki so informativni.
`;

function die(msg: string): never {
  process.stderr.write(`Napaka: ${msg}\n`);
  process.exit(1);
}

function num(name: string, s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) die(`--${name} mora biti število (dobil: ${s}).`);
  return n;
}

/** Argument za prikaz kot ukaz lupine: narekovaji, če vsebuje presledke ali posebne znake. */
function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./:=,@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

/** Prebere anotacije iz datoteke JSON (seznam ali {"annotations": [...]}). */
function readAnnotations(path: string): import("./map").Annotation[] {
  let j: unknown;
  try {
    j = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    die(`--anotacije: ${(e as Error).message}`);
  }
  const list = Array.isArray(j) ? j : (j as { annotations?: unknown })?.annotations;
  if (!Array.isArray(list)) die("--anotacije: pričakovan seznam JSON ali {\"annotations\": [...]}.");
  return list as import("./map").Annotation[];
}

function csvList(v: string | undefined): string[] | undefined {
  if (v === undefined) return undefined;
  return v.split(",").map((x) => x.trim()).filter(Boolean);
}

function koArg(s: string): string | number {
  return /^\d+$/.test(s) ? Number(s) : s;
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      wgs84: { type: "boolean", default: false },
      geometry: { type: "boolean", default: false },
      eid: { type: "string" },
      ulica: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
      cql: { type: "string" },
      prop: { type: "string" },
      count: { type: "string" },
      start: { type: "string" },
      srs: { type: "string" },
      out: { type: "string" },
      basemap: { type: "string" },
      width: { type: "string" },
      padding: { type: "string" },
      radius: { type: "string" },
      overlay: { type: "string" },
      arso: { type: "string" },
      tocka: { type: "boolean", default: false },
      bbox: { type: "string" },
      "no-labels": { type: "boolean", default: false },
      skupina: { type: "string" },
      isci: { type: "string" },
      set: { type: "string" },
      sloji: { type: "string" },
      tol: { type: "string" },
      centroid: { type: "boolean", default: false },
      where: { type: "string" },
      polja: { type: "string" },
      "no-buildings": { type: "boolean", default: false },
      roads: { type: "boolean", default: false },
      max: { type: "string" },
      leta: { type: "string" },
      "no-highlight": { type: "boolean", default: false },
      anotacije: { type: "string" },
      slika: { type: "string" },
      "anotacije-vir": { type: "string" },
      naslov: { type: "string" },
      opis: { type: "string" },
      lastnik: { type: "string", multiple: true },
      upravljavec: { type: "string", multiple: true },
      razredi: { type: "string" },
      seznam: { type: "boolean", default: false },
      "brez-upravljavcev": { type: "boolean", default: false },
      labels: { type: "boolean" },
      mapa: { type: "string" },
      sloj: { type: "string" },
      legenda: { type: "boolean", default: false },
      stevilo: { type: "boolean", default: false },
      "arso-servis": { type: "string", multiple: true },
      "isci-katalog": { type: "boolean", default: false },
      viri: { type: "string" },
      od: { type: "string" },
      do: { type: "string" },
      korak: { type: "string" },
      polovica: { type: "string" },
      graf: { type: "string" },
      stolpci: { type: "string" },
    },
  });

  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    process.stdout.write(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  // Odjemalec naložimo pozno. Tako --help deluje brez omrežja.
  const { EprostorClient } = await import("./client");
  const client = new EprostorClient();

  const ref = (): ParcelRef => {
    if (values.eid) return { eid: values.eid };
    const [ko, st] = rest;
    if (!ko || !st) die(`podukaz ${cmd} zahteva <ko> <št> ali --eid <EID>.`);
    return { ko: koArg(ko), stParcele: st };
  };

  let md: string;
  let data: unknown;

  switch (cmd) {
    case "ko": {
      const q = rest[0];
      if (!q) die("ko zahteva <iskanje>.");
      const list = await client.findKo(koArg(q));
      md = formatKoList(list, q);
      data = list;
      break;
    }
    case "parcela": {
      const p = await client.getParcel(ref(), { wgs84: values.wgs84 });
      md = formatParcel(p);
      const { geometry: _g, ...noGeom } = p;
      data = values.geometry ? p : noGeom;
      break;
    }
    case "raba": {
      const u = await client.getParcelLandUse(ref());
      md = formatLandUse(u);
      data = u;
      break;
    }
    case "lastniki": {
      const o = await client.getParcelOwners(ref());
      md = formatOwners(o);
      data = o;
      break;
    }
    case "upravljavci": {
      const r = ref();
      const eid = r.eid ?? (await client.resolveParcelEid(r));
      const list = await client.getParcelManagers({ eid });
      md = formatManagers(list, eid);
      data = { eid, items: list };
      break;
    }
    case "tocka": {
      const x = num("x", rest[0]);
      const y = num("y", rest[1]);
      if (x === undefined || y === undefined) die("tocka zahteva <x> <y>.");
      const list = await client.getParcelAtPoint(x, y, { wgs84: values.wgs84 });
      md = formatParcelList(list, `## Parcele na točki (${x}, ${y})`);
      data = values.geometry ? list : list.map(({ geometry: _g, ...r }) => r);
      break;
    }
    case "naslov": {
      const [naselje, hs] = rest;
      if (!naselje || !hs) die("naslov zahteva <naselje> <hišna številka>.");
      const list = await client.findAddress({ naselje, hisnaStevilka: hs, ulica: values.ulica, limit: num("limit", values.limit) });
      md = formatAddresses(list);
      data = list;
      break;
    }
    case "parcele": {
      const ko = rest[0];
      if (!ko) die("parcele zahteva <ko>.");
      const l = await client.listParcels(koArg(ko), { limit: num("limit", values.limit), offset: num("offset", values.offset) });
      md = formatParcelListing(l);
      data = l;
      break;
    }
    case "wfs": {
      const type = rest[0];
      if (!type) die("wfs zahteva <sloj> (npr. PARCELE).");
      const fc = await client.wfs(type, {
        cql: values.cql,
        propertyName: values.prop ? values.prop.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
        count: num("count", values.count),
        startIndex: num("start", values.start),
        srsName: values.srs ?? (values.wgs84 ? "EPSG:4326" : undefined),
      });
      md = formatFeatureCollection(fc, type);
      data = fc;
      break;
    }
    case "slika": {
      const { renderMap } = await import("./map");
      const list = (v: string | undefined) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : []);
      let extent: import("./map").MapExtent;
      let defaultOut: string;
      if (values.bbox) {
        const b = list(values.bbox).map(Number);
        if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
        extent = { bbox: b as [number, number, number, number] };
        defaultOut = `karta_bbox_${b.map(Math.round).join("_")}.png`;
      } else if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die("slika --tocka zahteva <x> <y>.");
        extent = { point: { x, y }, radiusM: num("radius", values.radius) };
        defaultOut = `karta_tocka_${x}_${y}.png`;
      } else {
        const r = ref();
        extent = { parcel: r, paddingM: num("padding", values.padding) };
        defaultOut = r.eid ? `karta_${r.eid}.png` : `karta_${r.ko}_${r.stParcele}.png`;
      }
      const basemap = values.basemap ?? "dof";
      if (!["dof", "dtk50", "none"].includes(basemap)) die("--basemap mora biti dof, dtk50 ali none.");
      const overlays = list(values.overlay);
      for (const o of overlays) if (o !== "dejanska_raba" && o !== "namenska_raba") die(`--overlay: neznan sloj »${o}«.`);
      const arsoServices: import("./map").ArsoServiceLayer[] = [];
      if (values["arso-servis"]?.length) {
        const { ArsoCatalog } = await import("./arsoCatalog");
        const cat = new ArsoCatalog(client);
        for (const spec of values["arso-servis"]) {
          const m = /^(.*):([\d,\s]+)$/.exec(spec);
          const [svc, ids] = m ? [m[1]!, m[2]!] : [spec, undefined];
          const r = await cat.resolveService(svc);
          arsoServices.push({ service: `${r.path}/${r.type}`, layers: ids ? ids.split(",").map((x) => num("arso-servis", x.trim())!) : undefined });
        }
      }
      const m = await renderMap(client, {
        extent,
        arsoServices,
        width: num("width", values.width),
        basemap: basemap as import("./map").Basemap,
        labels: !values["no-labels"],
        buildings: !values["no-buildings"],
        overlays: overlays as import("./map").Overlay[],
        arsoLayers: list(values.arso).map((a) => num("arso", a)!),
        roads: values.roads,
        highlight: values["no-highlight"] ? [] : undefined,
        annotations: values.anotacije ? readAnnotations(values.anotacije) : undefined,
        annotationSource: values.anotacije ? (values["anotacije-vir"] ? `${values["anotacije-vir"]} (datoteka ${values.anotacije})` : `datoteke ${values.anotacije}`) : undefined,
        provenance: { invocation: ["eprostor", ...argv].map(shellQuote).join(" "), title: values.naslov, description: values.opis },
      });
      const out = resolve(values.out ?? defaultOut.replace(/[^A-Za-z0-9._-]+/g, "-"));
      writeFileSync(out, m.png);
      const { png: _p, ...meta } = m;
      md = `${formatMap(meta)}\n\n**Shranjeno:** ${out}`;
      data = { ...meta, out };
      break;
    }
    case "arso-sloji": {
      const { ArsoClient, ARSO_SETS } = await import("./arso");
      let list = await new ArsoClient(client).listLayers();
      const g = values.skupina;
      if (g) list = list.filter((l) => l.group === g);
      if (values.isci) {
        const q = values.isci.toLowerCase();
        list = list.filter((l) => l.name.toLowerCase().includes(q) || (l.description ?? "").toLowerCase().includes(q) || String(l.id) === q);
      }
      md = formatArsoLayers(list, g, values.isci);
      data = { sets: ARSO_SETS, items: list };
      break;
    }
    case "arso": {
      const { ArsoClient, ARSO_LAYER_INFO, ARSO_SETS, ringsOfGeoJson, toD96 } = await import("./arso");
      const arso = new ArsoClient(client);
      const csv = (v: string | undefined) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : []);
      let geometry: import("./arso").ArsoGeometry;
      let label: string;
      if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die("arso --tocka zahteva <x> <y>.");
        const pt = toD96(x, y);
        geometry = { point: pt };
        label = `točka E ${pt.e}, N ${pt.n}`;
      } else {
        const p = await client.getParcel(ref());
        label = `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}`;
        if (values.centroid) {
          if (!p.centroid) die("parcela nima centroida.");
          geometry = { point: p.centroid };
        } else geometry = { polygon: ringsOfGeoJson(p.geometry) };
      }
      const sets = values.set === undefined ? (values.sloji ? [] : ["vode", "narava", "nevarnosti"]) : csv(values.set);
      for (const sname of sets) if (!ARSO_SETS[sname]) die(`--set: neznan nabor »${sname}« (dovoljeno: ${Object.keys(ARSO_SETS).join(", ")}).`);
      const ids = [...new Set([...sets.flatMap((sname) => ARSO_SETS[sname]!), ...csv(values.sloji).map((a) => num("sloji", a)!)])];
      const hits = await arso.identify({ geometry, layerIds: ids.length ? ids : "all", toleranceM: num("tol", values.tol) });
      md = formatArsoIdentify(hits, `## ARSO sloji na lokaciji: ${label}${"polygon" in geometry ? " (poligon)" : ""}`, (id) => ARSO_LAYER_INFO[id]?.polja, (id) => ARSO_LAYER_INFO[id]?.opis ?? null);
      data = { location: label, layerIds: ids.length ? ids : "all", items: hits };
      break;
    }
    case "arso-query": {
      const { ArsoClient, toD96 } = await import("./arso");
      const id = num("id", rest[0]);
      if (id === undefined) die("arso-query zahteva <id sloja>.");
      let point: { e: number; n: number } | undefined;
      if (values.tocka) {
        const x = num("x", rest[1]), y = num("y", rest[2]);
        if (x === undefined || y === undefined) die("arso-query --tocka zahteva <x> <y> za ID-jem sloja.");
        point = toD96(x, y);
      }
      const r = await new ArsoClient(client).query(id, {
        where: values.where,
        point,
        distanceM: num("radius", values.radius),
        outFields: values.polja ? values.polja.split(",").map((x) => x.trim()).filter(Boolean) : undefined,
        limit: num("limit", values.limit),
      });
      md = formatArsoQuery(r);
      data = r;
      break;
    }
    case "voda": {
      const { ArsoClient, ARSO_LAYER_INFO, waterCheck } = await import("./arso");
      const w = await waterCheck(client, new ArsoClient(client), ref(), num("radius", values.radius));
      md = formatWaterCheck(w, (id) => ARSO_LAYER_INFO[id]?.polja, (id) => ARSO_LAYER_INFO[id]?.opis ?? null);
      data = w;
      break;
    }
    case "arso-servisi": {
      const { ArsoCatalog } = await import("./arsoCatalog");
      const list = await new ArsoCatalog(client).listServices({ folder: values.mapa, query: values.isci });
      md = formatArsoServices(list, { folder: values.mapa, query: values.isci });
      data = list;
      break;
    }
    case "arso-opis": {
      const { ArsoCatalog } = await import("./arsoCatalog");
      const svc = rest[0];
      if (!svc) die("arso-opis zahteva <servis>.");
      const cat = new ArsoCatalog(client);
      if (values.sloj !== undefined) {
        const d = await cat.describeLayer(svc, num("sloj", values.sloj)!);
        md = formatArsoLayerDetails(d);
        data = d;
      } else {
        const info = await cat.describeService(svc);
        const legend = values.legenda ? await cat.legend(svc).catch(() => null) : null;
        md = formatArsoServiceInfo(info, legend);
        data = { ...info, legend };
      }
      break;
    }
    case "arso-id": {
      const { ArsoCatalog } = await import("./arsoCatalog");
      const { ringsOfGeoJson, toD96 } = await import("./arso");
      const svc = rest[0];
      if (!svc) die("arso-id zahteva <servis>.");
      let geometry: import("./arso").ArsoGeometry;
      let label: string;
      if (values.tocka) {
        const x = num("x", rest[1]), y = num("y", rest[2]);
        if (x === undefined || y === undefined) die("arso-id --tocka zahteva <servis> <x> <y>.");
        const pt = toD96(x, y);
        geometry = { point: pt };
        label = `točka E ${pt.e}, N ${pt.n}`;
      } else {
        const [, ko, st] = rest;
        const r: ParcelRef = values.eid ? { eid: values.eid } : ko && st ? { ko: koArg(ko), stParcele: st } : die("arso-id zahteva <servis> <ko> <št>, --eid ali --tocka.");
        const p = await client.getParcel(r);
        geometry = { polygon: ringsOfGeoJson(p.geometry) };
        label = `parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv}`;
      }
      const layers = csvList(values.sloji)?.map((a) => num("sloji", a)!);
      const hits = await new ArsoCatalog(client).identify(svc, geometry, { layers, toleranceM: num("tol", values.tol) });
      md = formatArsoAnyIdentify(hits, `## ${svc}: sloji na lokaciji ${label}`);
      data = { service: svc, location: label, items: hits };
      break;
    }
    case "arso-poizvedba": {
      const { ArsoCatalog } = await import("./arsoCatalog");
      const { toD96 } = await import("./arso");
      const svc = rest[0];
      const id = num("sloj", rest[1]);
      if (!svc || id === undefined) die("arso-poizvedba zahteva <servis> <sloj>.");
      let point: { e: number; n: number } | undefined;
      if (values.tocka) {
        const x = num("x", rest[2]), y = num("y", rest[3]);
        if (x === undefined || y === undefined) die("arso-poizvedba --tocka zahteva <x> <y> za ID-jem sloja.");
        point = toD96(x, y);
      }
      let envelope: [number, number, number, number] | undefined;
      if (values.bbox) {
        const b = values.bbox.split(",").map((x) => Number(x.trim()));
        if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
        envelope = b as [number, number, number, number];
      }
      const r = await new ArsoCatalog(client).query(svc, id, {
        where: values.where,
        point,
        envelope,
        distanceM: num("radius", values.radius),
        outFields: csvList(values.polja),
        limit: num("limit", values.limit),
        returnCountOnly: values.stevilo,
      });
      md = formatArsoAnyQuery(r, values.stevilo);
      data = r;
      break;
    }
    case "vvo": {
      const { ArsoCatalog } = await import("./arsoCatalog");
      const { findVvo, renderVvoMap } = await import("./vvo");
      let target: import("./vvo").VvoTarget;
      if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die("vvo --tocka zahteva <x> <y>.");
        target = { point: { x, y } };
      } else if (values.bbox) {
        const b = values.bbox.split(",").map((x) => Number(x.trim()));
        if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
        target = { bbox: b as [number, number, number, number] };
      } else if (values.eid) {
        target = { parcel: { eid: values.eid } };
      } else {
        const [ko, st] = rest;
        if (!ko) die("vvo zahteva <ko> [<št>], --eid, --tocka ali --bbox.");
        target = st ? { parcel: { ko: koArg(ko), stParcele: st } } : { ko: koArg(ko) };
      }
      const r = await findVvo(client, new ArsoCatalog(client), target, { searchCatalog: values["isci-katalog"], maxSources: num("viri", values.viri) });
      let image: { out: string; vvoLayer: boolean } | null = null;
      if (values.slika) {
        const m = await renderVvoMap(client, r, { width: num("width", values.width), invocation: ["eprostor", ...argv].map(shellQuote).join(" "), title: values.naslov, description: values.opis });
        const out = resolve(values.slika);
        writeFileSync(out, m.png);
        image = { out, vvoLayer: m.vvoLayer };
        data = { ...r, image: { out, vvoLayer: m.vvoLayer, bbox: m.bbox, width: m.width, height: m.height, metadata: m.metadata } };
      } else data = r;
      md = formatVvo(r, image);
      break;
    }
    case "ceste":
    case "stacionaza": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient, VERIFIED_CATEGORY_CODES } = await import("./roads");
      const rc = new RoadsClient(client, new ArsoClient(client));
      let loc: import("./roads").LocationInput;
      if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die(`${cmd} --tocka zahteva <x> <y>.`);
        loc = { x, y };
      } else loc = ref();
      if (cmd === "ceste") {
        const r = await rc.roadsNear(loc, num("radius", values.radius));
        md = formatRoadsNear(r, VERIFIED_CATEGORY_CODES);
        data = r;
      } else {
        const st = await rc.stationAtPoint(loc, num("max", values.max));
        md = formatStation(st);
        data = st;
      }
      break;
    }
    case "krizisce": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient } = await import("./roads");
      const { renderJunctionMap } = await import("./junction");
      const rc = new RoadsClient(client, new ArsoClient(client));
      let loc: import("./roads").LocationInput;
      if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die("krizisce --tocka zahteva <x> <y>.");
        loc = { x, y };
      } else loc = ref();
      const j = await rc.junctionOffset(loc, { radiusM: num("radius", values.radius) });
      md = formatJunction(j);
      const { main, sides, ...restJ } = j;
      data = { ...restJ, main: { ...main, path: values.geometry ? main.path : undefined }, sides: sides.map((x) => ({ ...x, path: values.geometry ? x.path : undefined })) };
      if (values.slika) {
        let bbox: [number, number, number, number] | undefined;
        if (values.bbox) {
          const b = values.bbox.split(",").map((x) => Number(x.trim()));
          if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
          bbox = b as [number, number, number, number];
        }
        const m = await renderJunctionMap(client, j, { bbox, width: num("width", values.width), invocation: ["eprostor", ...argv].map(shellQuote).join(" ") });
        const out = resolve(values.slika);
        writeFileSync(out, m.png);
        md += `\n\n**Slika:** ${out} (${m.width} × ${m.height} px, ${m.scaleMPerPx} m/px; metapodatki v PNG)`;
        data = { ...(data as object), image: { out, bbox: m.bbox, width: m.width, height: m.height, metadata: m.metadata } };
      }
      break;
    }
    case "profil": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient } = await import("./roads");
      const { roadProfile, renderProfileMap, renderProfileChart } = await import("./profile");
      const { formatRoadProfile } = await import("./format");
      const rc = new RoadsClient(client, new ArsoClient(client));
      let opts: import("./profile").ProfileOptions;
      if (values.tocka) {
        const x = num("x", rest[0]), y = num("y", rest[1]);
        if (x === undefined || y === undefined) die("profil --tocka zahteva <x> <y>.");
        opts = { point: { x, y } };
      } else {
        const [cesta, odsek] = rest;
        const od = num("od", values.od), doKm = num("do", values.do);
        if (!cesta || !odsek || od === undefined || doKm === undefined) die("profil zahteva <cesta> <odsek> --od KM --do KM ali --tocka <x> <y>.");
        opts = { cesta, odsek, kmFrom: od, kmTo: doKm, stepM: num("korak", values.korak) };
      }
      opts.halfWidthM = num("polovica", values.polovica);
      const r = await roadProfile(client, rc, opts);
      md = formatRoadProfile(r);
      const invocation = ["eprostor", ...argv].map(shellQuote).join(" ");
      const images: Record<string, unknown> = {};
      if (values.slika) {
        let bbox: [number, number, number, number] | undefined;
        if (values.bbox) {
          const b = values.bbox.split(",").map((x) => Number(x.trim()));
          if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
          bbox = b as [number, number, number, number];
        }
        const m = await renderProfileMap(client, r, { invocation, width: num("width", values.width), bbox, title: values.naslov, description: values.opis });
        const out = resolve(values.slika);
        writeFileSync(out, m.png);
        md += `\n\n**Tloris:** ${out} (${m.width} × ${m.height} px, ${m.scaleMPerPx} m/px; metapodatki v PNG)`;
        images.tloris = { out, bbox: m.bbox, width: m.width, height: m.height, metadata: m.metadata };
      }
      if (values.graf) {
        const c = renderProfileChart(r, { invocation, columns: num("stolpci", values.stolpci) });
        const out = resolve(values.graf);
        writeFileSync(out, c.png);
        md += `\n\n**Graf:** ${out} (${c.width} × ${c.height} px; metapodatki v PNG)`;
        images.graf = { out, width: c.width, height: c.height, metadata: c.metadata };
      }
      data = { ...r, sections: r.sections.map(({ bins, ...s }) => (values.geometry ? { ...s, bins } : s)), images };
      break;
    }
    case "tocka-km": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient } = await import("./roads");
      const [cesta, odsek] = rest;
      const kmv = num("km", rest[2]);
      if (!cesta || !odsek || kmv === undefined) die("tocka-km zahteva <cesta> <odsek> <km>.");
      const p = await new RoadsClient(client, new ArsoClient(client)).pointAtStation({ cesta, odsek, km: kmv });
      md = formatRoadPoint(p);
      data = p;
      break;
    }
    case "odseki": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient } = await import("./roads");
      const [cesta, odsek] = rest;
      if (!cesta) die("odseki zahteva <cesta> [odsek].");
      const list = await new RoadsClient(client, new ArsoClient(client)).stateRoadSections({ cesta, odsek });
      md = formatRoadSections(list, `## Državna cesta ${cesta}${odsek ? `, odsek ${odsek}` : ""}`);
      data = values.geometry ? list : list.map((s) => ({ ...s, subsegments: s.subsegments.map(({ path, ...r }) => ({ ...r, points: path.length })) }));
      break;
    }
    case "promet": {
      const { ArsoClient } = await import("./arso");
      const { RoadsClient } = await import("./roads");
      const [cesta, odsek] = rest;
      if (!cesta || !odsek) die("promet zahteva <cesta> <odsek>.");
      const years = values.leta ? values.leta.split(",").map((x) => num("leta", x.trim())!) : undefined;
      const t = await new RoadsClient(client, new ArsoClient(client)).trafficCounts({ cesta, odsek, years });
      md = formatTraffic(t);
      data = t;
      break;
    }
    case "javni": {
      const { PublicOwnersClient } = await import("./public");
      const ko = rest[0];
      if (!ko) die("javni zahteva <ko>.");
      const r = await new PublicOwnersClient(client).listPublicParcels({
        ko: koArg(ko),
        ownerQuery: values.lastnik,
        managerQuery: values.upravljavec,
        classes: csvList(values.razredi) as import("./public").ParcelClass[] | undefined,
        includeManagers: !values["brez-upravljavcev"],
        includeItems: values.seznam,
        limit: num("limit", values.limit),
        offset: num("offset", values.offset),
      });
      md = formatPublic(r, { list: values.seznam });
      data = r;
      break;
    }
    case "javni-karta": {
      const { PublicOwnersClient, renderPublicMap } = await import("./public");
      const ko = rest[0];
      let bbox: [number, number, number, number] | undefined;
      if (values.bbox) {
        const b = values.bbox.split(",").map((x) => Number(x.trim()));
        if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) die("--bbox zahteva minE,minN,maxE,maxN.");
        bbox = b as [number, number, number, number];
      }
      if (!ko && !bbox) die("javni-karta zahteva <ko> ali --bbox.");
      const m = await renderPublicMap(client, new PublicOwnersClient(client), {
        ko: ko ? koArg(ko) : undefined,
        bbox,
        ownerQuery: values.lastnik,
        managerQuery: values.upravljavec,
        classes: values.razredi === undefined ? undefined : (csvList(values.razredi) ?? []) as import("./public").OwnerClass[],
        width: num("width", values.width),
        labels: values["no-labels"] ? false : values.labels,
        invocation: ["eprostor", ...argv].map(shellQuote).join(" "),
        title: values.naslov,
        description: values.opis,
      });
      const defaultOut = ko ? `javni_${ko}.png` : `javni_bbox_${bbox!.map(Math.round).join("_")}.png`;
      const out = resolve(values.out ?? defaultOut.replace(/[^A-Za-z0-9._-]+/g, "-"));
      writeFileSync(out, m.png);
      const { png: _p, ...meta } = m;
      md = `${formatPublicMap(meta)}\n\n**Shranjeno:** ${out}`;
      data = { ...meta, out };
      break;
    }
    default:
      die(`neznan podukaz »${cmd}«. Glej --help.`);
  }

  process.stdout.write(values.json ? JSON.stringify(data, null, 2) + "\n" : md + "\n");
}

main(process.argv.slice(2)).catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  const hint = (e as { hint?: unknown })?.hint;
  process.stderr.write(`Napaka: ${message}\n` + (typeof hint === "string" && hint ? `Namig: ${hint}\n` : ""));
  process.exit(1);
});
