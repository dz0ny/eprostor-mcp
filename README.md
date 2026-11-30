# eprostor-mcp — javni vpogled v kataster GURS za Claude in terminal

## Kaj je to

MCP strežnik (stdio) in ukazna vrstica za **javni vpogled v kataster nepremičnin** Geodetske uprave RS
(`ipi.eprostor.gov.si`). Omogoča poizvedbe brez brskalnika: katastrske občine, parcele (površina,
upravni status, boniteta, občina, geometrija), dejanska in namenska raba, posebni režimi, lastniki
(javni del), upravljavci, naslovi, parcela na točki, surove WFS poizvedbe, **slika karte** (ortofoto +
kataster + raba + ARSO sloji, sestavljeno v PNG), poizvedbe po slojih **ARSO Atlas okolja** (vodna telesa,
vodotoki, Natura 2000, zavarovana in nevarna območja) ter **preverjanje vode** za parcelo (kataster + ARSO +
kontrolni seznam ZK/DRSV + predlog besedila dopisa) ter **ceste in stacionažo** (vse javne ceste iz zbirnega katastra
GJI, odseki državnih cest DRSI s km, točka pri km, štetje prometa PLDP).

Primarni uporabnik je Vaški odbor Babno Polje (parcele v k. o. 1651 Babno Polje), uporabno pa je za
vso Slovenijo. Vsa orodja so **samo za branje**.

## Namestitev v Claude Desktop

1. Zgradi paket:

   ```bash
   bun install
   bun run pack        # -> eprostor.mcpb
   ```

2. Dvoklikni `eprostor.mcpb` **ali** v Claude Desktop odpri *Settings → Extensions → Install* in izberi datoteko.

Paket vsebuje en sam `server/index.js` (brez `node_modules`); potrebuje Node.js ≥ 18, ki ga Claude Desktop
priloži sam.

Paket **ni podpisan** (`mcpb info` izpiše »Not signed«). Če Claude Desktop zahteva podpis, ga podpiši
sam: `npx @anthropic-ai/mcpb sign --self-signed eprostor.mcpb`.

## Uporaba v Claude Code

```bash
bun run build
claude mcp add eprostor -- node /abs/pot/do/tools/eprostor-mcp/server/index.js
```

Preveri z `claude mcp list`. Orodja se nato imenujejo `eprostor_*` (gl. spodaj), na voljo je tudi vir
`eprostor://feature-types` s seznamom slojev in polj WFS.

## CLI

```bash
bun run cli -- --help
bun run cli -- ko babno
bun run cli -- parcela "babno polje" 610/9
bun run cli -- raba 1651 1322 --json
bun run cli -- lastniki 1651 290/9
bun run cli -- tocka 45.648 14.552
bun run cli -- naslov "Babno Polje" 55
bun run cli -- parcele 1651 --limit 20 --offset 40
bun run cli -- wfs PARCELE --cql "KO_ID=1651 AND ST_PARCELE='610/9'" --prop EID_PARCELA,POVRSINA
bun run cli -- slika "babno polje" 610/9 --overlay namenska_raba --arso 165,171
bun run cli -- arso-sloji --skupina vode
bun run cli -- arso "babno polje" 1322 --set vode,narava
bun run cli -- arso-query 288 --tocka 464243.57 56326.03 --radius 300
bun run cli -- voda "babno polje" 1322
bun run cli -- stacionaza "babno polje" 610/9
bun run cli -- promet 213 1366
bun run cli -- krizisce --tocka 465088.92 56634.32 --slika krizisce.png --width 1800
bun run cli -- javni 1651
bun run cli -- javni-karta 1651 --razredi drzava,obcina,javno_dobro --out javni.png
```

Podukazi: `ko`, `parcela` (tudi `--eid`), `raba`, `lastniki`, `upravljavci`, `tocka`, `naslov`, `parcele`, `wfs`, `slika`,
`arso-sloji`, `arso`, `arso-query`, `voda`, `ceste`, `stacionaza`, `tocka-km`, `odseki`, `promet`, `krizisce`, `profil`, `javni`, `javni-karta`.
Globalne možnosti: `--json` (JSON namesto markdowna), `--wgs84` (geometrija v EPSG:4326), `--geometry`
(vključi geometrijo v JSON). Ob napaki je izhodna koda 1, sporočilo gre na stderr.

Po `bun run build` je CLI na voljo tudi kot `node server/cli.js …`.

## Orodja

| Orodje | Vhod | Kaj vrne |
|---|---|---|
| `eprostor_find_ko` | `query` (del imena ali KO_ID) | seznam katastrskih občin |
| `eprostor_parcel` | `eid` ali `ko` + `st_parcele`; `wgs84`, `include_geometry` | površina, upravni status, boniteta, občina, centroid, geometrija |
| `eprostor_parcel_land_use` | `eid` ali `ko` + `st_parcele` | dejanska raba, namenska raba, posebni režimi, GGO, bonitete |
| `eprostor_parcel_owners` | `eid` ali `ko` + `st_parcele` | lastniki iz javnega servisa (fizične osebe lahko maskirane) |
| `eprostor_parcel_managers` | `eid` ali `ko` + `st_parcele` | upravljavci (DRSI, DRSV, občina …) |
| `eprostor_parcel_at_point` | `x`, `y` (E,N v D96/TM ali lat,lon v WGS84 – samodejno) | parcele, ki vsebujejo točko |
| `eprostor_address` | `naselje`, `hisna_stevilka`, `ulica?`, `limit` (5) | stavba, parcele pod stavbo, koordinate |
| `eprostor_list_parcels` | `ko`, `limit` (100, max 1000), `offset` (0) | seznam parcel v KO |
| `eprostor_wfs_query` | `type_name`, `cql_filter?`, `property_name?`, `count` (50), `start_index?`, `srs_name?` | surov GeoJSON FeatureCollection |
| `eprostor_map` | obseg: `eid` ali `ko` + `st_parcele` **ali** `x`, `y` **ali** `bbox`; `width`, `basemap`, `labels`, `buildings`, `overlays`, `arso_layers`, `arso_services`, `extra_wms`, `roads`, `highlight_eids`, `no_highlight`, `annotations` | PNG slika karte (image content) + opis obsega in slojev |
| `eprostor_arso_layers` | `group?` (vode, narava, tla, okolje, nevarnosti, infrastruktura, rpe, podnebje, hrup, drugo), `query?` | seznam slojev ARSO Atlas okolja (ID, ime, skupina, opis) |
| `eprostor_arso_identify` | `eid` ali `ko` + `st_parcele` (poligon; `use_polygon`) **ali** `x`, `y`; `sets?` (privzeto vode, narava, nevarnosti), `layer_ids?`, `tolerance_m` (5) | sloji ARSO, ki vsebujejo lokacijo, z očiščenimi atributi po skupinah |
| `eprostor_arso_query` | `layer_id`, `where?`, `x?`, `y?`, `distance_m?`, `out_fields?`, `limit` (50, max 500) | zapisi enega sloja ARSO (npr. 288 vodotoki v polmeru) |
| `eprostor_water_check` | `eid` ali `ko` + `st_parcele`; `radius_m` (300) | kataster + vode + narava + »kaj javni podatki ne povedo« + predlagano besedilo dopisa |
| `eprostor_roads_near` | `eid` ali `ko` + `st_parcele` **ali** `x`, `y`; `radius_m` (250) | vse javne ceste GJI v polmeru: kategorija, št. ceste/odseka, ime, upravljavec, dolžina v oknu |
| `eprostor_road_station` | `eid` ali `ko` + `st_parcele` **ali** `x`, `y`; `max_distance_m` (500) | najbližja državna cesta: kategorija, cesta, odsek, km (stacionaža), oddaljenost, točka na osi |
| `eprostor_road_point` | `cesta`, `odsek`, `km` ali `m` | točka na cesti pri stacionaži (D96/TM + WGS84), pododsek |
| `eprostor_road_sections` | `cesta`, `odsek?`, `include_geometry` | odseki/pododseki z DOLZ_ODS, STAC_ZAC, STAC_KON |
| `eprostor_road_traffic` | `cesta`, `odsek`, `years?` | PLDP po letih (2008–2023) s strukturo vozil in trendom |
| `eprostor_junction_offset` | `eid` ali `ko` + `st_parcele` **ali** `x`, `y`; `radius_m` (60), `render` (false), `width`, `bbox` | zamik stranskih cest vzdolž glavne osi (min/max), presečišča, koti, strani, stacionaža; po želji PNG |
| `eprostor_road_profile` | `cesta`, `odsek`, `km_from`, `km_to`, `step_m` (20), `half_width_m` (15) **ali** `x`, `y`; `render` (false), `width` | prečni prerezi državne ceste iz LiDAR GURS: širina asfalta, ravnina, prečni nagib, cestno zemljišče in rezerva; po želji tloris in graf (PNG) |
| `eprostor_public_parcels` | `ko`; `owner?`, `manager?` (niz ali seznam), `classes?`, `include_managers` (true), `limit` (1000), `offset`, `response` (`summary`/`list`) | javni lastniki (pravne osebe) in upravljavci v KO: zbirniki po razredu, lastniku, upravljavcu; po želji seznam parcel |
| `eprostor_public_map` | `ko` **ali** `bbox`; `owner?`, `manager?`, `classes?`, `width`, `labels?` | PNG: parcele po razredu lastnika, upravljavci črtkano, legenda s števili |
| `eprostor_arso_services` | `folder?`, `query?` | vsi servisi ARSO (ime, mapa, tip, URL) |
| `eprostor_arso_describe` | `service`, `layer_id?`, `legend` (false) | sloji, SR, obseg, opozorila; polja sloja; legenda |
| `eprostor_arso_any_identify` | `service`; `eid` ali `ko` + `st_parcele` **ali** `x`, `y`; `layers?`, `tolerance_m` (5) | identify na poljubnem servisu ARSO |
| `eprostor_arso_any_query` | `service`, `layer_id`, `where?`, `x?`, `y?`, `distance_m?`, `bbox?`, `out_fields?`, `limit` (50), `count_only` | query na poljubnem sloju ARSO |
| `eprostor_vvo` | `eid` ali `ko` (+ `st_parcele`) **ali** `x`, `y` **ali** `bbox`; `render`, `search_catalog`, `max_sources`, `width` | VVO (nivo, režim, ime, ID, presek) ali jasno »ni dosegljivo« + poskusi + uradni viri; po želji PNG |

Vsako orodje vrne kratek markdown (besedilo) in `structuredContent` (JSON). Besedilo je omejeno na
25 000 znakov; celoten rezultat je vedno v JSON delu.

## Slika karte

Orodje `eprostor_map` (CLI: `slika`) sestavi PNG iz javnih WMS slojev v EPSG:3794 in ga vrne kot
slikovno vsebino (MCP `image`) oz. zapiše v datoteko (CLI). Sloji od spodaj navzgor: podlaga
(**DOF5** ortofoto ali **DTK50**, GURS), prosojno dejanska/namenska raba (GURS), sloji **ARSO Atlas okolja**,
dodatni WMS, po želji vse javne ceste GJI (`roads`), rdeč poudarek parcel in na vrhu kataster (meje, številke parcel,
obrisi stavb).

Obseg podaš natanko na en način:

- **parcela** (`eid` ali `ko` + `st_parcele`) – geometrija + rob `padding_m` (privzeto 60 m, obseg vsaj 120 m);
  ta parcela je poudarjena samodejno;
- **točka** (`x`, `y` – D96/TM ali WGS84, samodejno) – kvadrat s polmerom `radius_m` (privzeto 150 m);
- **bbox** `[minE, minN, maxE, maxN]` v EPSG:3794.

Širina je privzeto 1200 px (največ 2000), višina sledi razmerju obsega. Primeri:

```jsonc
// 1. parcela 610/9 na ortofotu, samodejno poudarjena
{ "ko": "babno polje", "st_parcele": "610/9" }

// 2. vaško jedro okoli točke (WGS84), topografska podlaga, brez številk parcel
{ "x": 45.648, "y": 14.552, "radius_m": 250, "basemap": "dtk50", "labels": false }

// 3. namenska raba + Natura 2000 in zavarovana območja, dve parceli poudarjeni
{ "bbox": [464900, 56450, 465200, 56700], "overlays": ["namenska_raba"], "arso_layers": [165, 171],
  "highlight_eids": ["100100000273784428", "100100000273804200"] }
```

CLI:

```bash
bun run cli -- slika "babno polje" 610/9                       # -> karta_babno-polje_610-9.png
bun run cli -- slika 1651 1322 --out stirna.png --overlay dejanska_raba --no-buildings
bun run cli -- slika --tocka 45.648 14.552 --radius 200 --basemap dtk50
bun run cli -- slika --bbox 464900,56450,465200,56700 --arso 165,171,288 --width 1600
```

ID-ji slojev ARSO: 165 Natura 2000, 168 naravne vrednote, 169 EPO, 457 zavarovana območja, 171 OE ZRSVN, 288 vodotoki,
114 podzemne vode, 157 jame, 236 erozijska, 237 plazljiva, 238 plazovita območja, 63 državne ceste,
447 PLDP 2023. Celoten seznam slojev WMS je v viru `eprostor://feature-types`.

> **Vodovarstvena območja (VVO):** `arso_services` / `--arso-servis geohub:DRSV/Varstvo_voda:5361,5362` (ali `eprostor_vvo` z `render`). Sloja rabe sta
> na strežniku neprosojna, zato ju orodje zloži s 50 % prosojnostjo. **DTK50** ima omejitev merila: pri obsegu
> pod ~1 km (npr. ena parcela) ostane podlaga prazna – uporabi `dof` ali večji `radius_m`/`bbox`.
> Slika je informativna; ni uradni izris.

### Anotacije (risbe na karti)

`annotations` (MCP) oz. `--anotacije datoteka.json` (CLI) doda na vrh karte en prosojen sloj s črtami, točkami in
mnogokotniki v **EPSG:3794**. Riše jih strežnik GURS (GeoServer) iz *inline SLD*: GetMap na
`https://ipi.eprostor.gov.si/wms-si-gurs-g/wms/wms` **samo s `SLD_BODY`** (brez `LAYERS`/`STYLES`), geometrije kot GML
`gml:coordinates` **brez `srsName`** (ta na strežniku vrže napako). Vsak slog dobi svoje pravilo (`ogc:Filter` po
atributu `sid`); napisi so SansSerif bold z obrobo, šumniki delujejo. Če bi bil GET URL daljši od ~6000 znakov, gre
`SLD_BODY` v telo POST. `--no-highlight` (MCP `no_highlight: true`) izklopi rdeč poudarek parcele.

```jsonc
[
  { "type": "line", "coords": [[465057.26, 56652.97], [465088.92, 56634.32]], "color": "#ffdd00", "width": 6 },
  { "type": "line", "coords": [[465080, 56626], [465086.2, 56635.9]], "color": "#ffffff", "width": 2, "dash": [10, 6] },
  { "type": "point", "coords": [[465086.23, 56635.91]], "color": "#ff3b30", "size": 16 },
  { "type": "point", "coords": [[465100, 56660]], "size": 0, "label": "zamik ≈ 8–12 m", "labelSize": 24, "rotation": 30 },
  { "type": "polygon", "coords": [[465080, 56620], [465100, 56620], [465100, 56640]], "color": "#00e5ff", "fill": "#00e5ff", "fillOpacity": 0.1 }
]
```

Polja: `type` (line/point/polygon), `coords`, `label`, `color`, `width` (px), `dash` (px), `fill`, `fillOpacity`,
`size` (točka v px; 0 = le napis), `labelSize`, `labelColor`, `rotation` (stopinje v smeri urinega kazalca),
`labelOffset` ([dx, dy] px), `labelAnchor` ([x, y] 0–1; `[0, 0.5]` = levo poravnan napis, npr. legenda).

### Metapodatki slike

**Vsaka** slika iz orodja (`eprostor_map`, `eprostor_junction_offset` z `render: true`, `eprostor_public_map`,
CLI `slika`, `krizisce --slika`, `profil --slika/--graf` in `javni-karta`) ima v PNG vpisane kose iTXt (UTF-8, jezik `sl`):

| Ključ | Vsebina |
|---|---|
| `Title` | naslov (parcela, obseg ali križišče) |
| `Description` | en stavek, kaj slika prikazuje |
| `Source` | ena vrstica na dejansko zahtevan sloj: institucija, servis, sloj, slog in **natančen URL GetMap/export** (pri anotacijah »anotacije VO (inline SLD), geometrije iz …«) |
| `Software` | `eprostor-mcp <različica> (tools/eprostor-mcp)` |
| `Comment` | natančen klic (CLI: celoten ukaz; MCP: ime orodja + JSON argumenti), bbox EPSG:3794, velikost, m/px, poudarjene parcele, sloji, anotacije in izračunane vrednosti (npr. zamik, stacionaža) |
| `Creation Time` | čas izdelave (ISO 8601) |
| `Copyright` | »Podatki: GURS (CC BY 4.0), DRSI/ARSO; informativni prikaz« |

Branje:

```bash
exiftool karta.png                       # vsi ključi (iTXt)
bun -e 'import {readPngText} from "./src/map"; console.log(readPngText(require("fs").readFileSync(process.argv[1])))' karta.png
python3 -c 'import sys,zlib,struct;d=open(sys.argv[1],"rb").read();i=8
while i<len(d):
 n,t=struct.unpack(">I4s",d[i:i+8]);c=d[i+8:i+8+n];i+=12+n
 if t==b"iTXt":k,r=c.split(b"\0",1);print(k.decode(),"=",r[2:].split(b"\0",2)[2].decode())' karta.png
```

## ARSO Atlas okolja in preverjanje vode

Isti ArcGIS REST servis, ki ga `eprostor_map` uporablja za izris, odgovarja tudi na vprašanje **»kateri sloji
vsebujejo to parcelo«** (`identify`) in na **poizvedbe po enem sloju** (`query`). Osnova:
`https://gis.arso.gov.si/arcgis/rest/services/Atlasokolja_javni_D96/MapServer` (SR 3794, 224 slojev).

- `eprostor_arso_layers` / `arso-sloji` – živ seznam slojev s skupino (po predponi imena) in opisom kuriranih slojev.
- `eprostor_arso_identify` / `arso` – identify po **poligonu parcele** (privzeto) ali točki; nabori `vode`, `narava`,
  `nevarnosti`, `okolje`, `tla`, `infrastruktura` in/ali poljubni ID-ji. Toleranca je v metrih (orodje nastavi
  `mapExtent`/`imageDisplay` tako, da je 1 px = 1 m). Sistemski atributi (OBJECTID, SHAPE, FID) in prazne vrednosti
  (`Null`, `-999`) so izpuščeni; pri kuriranih slojih so v besedilu le ključna polja, vsa so v JSON delu.
- `eprostor_arso_query` / `arso-query` – `where` (SQL) in/ali točka s polmerom, npr. kategorizirani vodotoki (288)
  v 300 m ali točke sledenja voda ZRC SAZU (308).
- `eprostor_water_check` / `voda` – delovni postopek za vprašanje iz pobud VO: *»Vpis JAVNO DOBRO v katastru ne pove,
  kdo je lastnik v ZK; ali gre za vodno zemljišče oz. vodno javno dobro in kateri vodotok oz. vodno telo je
  evidentiran?«* Združi kataster (parcela, lastniki, upravljavci, raba), ARSO identify po poligonu (vode + Natura,
  zavarovana območja, naravne vrednote, jame + oznaka VVO v aglomeraciji), kategorizirane vodotoke (288) in izvire
  ZRC SAZU (308) v polmeru `radius_m`, ter izpiše sekcije **Kataster (GURS)**, **Vode (ARSO Atlas okolja)**,
  **Narava**, **Kaj javni podatki NE povedo** in **Predlagano besedilo za dopis** (uradni ton, sestavljen iz dejansko
  najdenih dejstev).

```bash
bun run cli -- voda "babno polje" 1322                 # štirna: VT podzemne vode Kraška Ljubljanica, upravljavec DRSV
bun run cli -- voda 1651 290/9 --radius 500 --json
bun run cli -- arso "babno polje" 1322 --set vode --sloji 40 --tol 10
bun run cli -- arso --tocka 45.648 14.552 --set nevarnosti,infrastruktura
bun run cli -- arso-query 308 --tocka 464243.57 56326.03 --radius 1000 --polja MESTO_V,TIP,MESTO_I
bun run cli -- arso-query 288 --where "IME_VODOTO LIKE '%Obrh%'" --limit 20
```

Ključni ID-ji: 114 vodna telesa podzemne vode (`IME_VOD_TE`), 38 prispevno območje VT površinske vode (`VODA`,
`TELESA`), 288 kategorizirani vodotoki (`RAZRED`, `IME_VODOTO`), 115 hidrogeološka karta, 307–310 sledenje voda
ZRC SAZU, 165 Natura 2000, 168 naravne vrednote, 169 EPO, 456–458 zavarovana območja, 171 OE ZRSVN, 157 jame, 236/237/238
erozijska/plazljiva/plazovita, 388/390 potresna nevarnost, 40 aglomeracije (z oznako `VVO`), 63/447 državne ceste.

> **Česa ta orodja ne morejo:** **vodni kataster** (status vodnega zemljišča / vodnega javnega dobra po ZV-1) ni
> v Atlasu okolja – vir je DRSV, na katero naj Občina naslovi zahtevek. **VVO** v Atlasu okolja (`Atlasokolja_javni_D96`)
> ni; za VVO glej razdelek [Vodovarstvena območja (VVO)](#vodovarstvena-območja-vvo). **Zemljiška knjiga** (eZK,
> `https://evlozisce.sodisce.si/esodstvo/` → `esodisce.si`) zahteva prijavo in nima javnega API-ja; orodje se ne
> prijavlja, vrne le kontrolni seznam s povezavo. Javni servis GURS prikaže lastnike le v javnem delu.
>
> **Narava:** sloj **171** `NRAV_ZRSVN_OBMOCJA` so **območne enote ZRSVN** (`REG_ZAVOD`, npr. Ljubljana), **ne**
> zavarovano območje. Zavarovana območja so **456–458** (`NRAV_ZOS_ZAV_OBM_TOC/POLI/CON_POLI`); naravne vrednote
> 168/156/157, Natura 2000 165, EPO 169, medved 172. `voda` izpiše pristojno OE ZRSVN ločeno. Pri izvirih ZRC SAZU
> (308) atributa `YV`/`XV` nista v D96/TM – orodje vzame geometrijo (`outSR=3794`) in izpiše razdaljo od parcele
> (npr. »Vodnjak (Babno polje)« D96 464265.07, 56330.59 je 8,9 m od parcele 1322).

## Vsi servisi ARSO

Poleg Atlasa okolja orodja dosežejo **vse** servise strežnika `https://gis.arso.gov.si/arcgis/rest/services`
(koren + mape Advanced, GPtools, Hosted, KakovostPodzemnihVoda, KakovostPovrsinskihVoda, KakovostTal, Narcis,
Nukleus, Portal, seizmologija, Sinica, StoryMap, Tasks, Utilities, VISFRIM …). 8. 10. 2026: 139 servisov
(83 MapServer, 38 FeatureServer, 13 GPServer, 2 ImageServer, 2 GeocodeServer, 1 GeometryServer).

| MCP orodje | CLI | Kaj |
|---|---|---|
| `eprostor_arso_services` | `arso-servisi [--mapa F] [--isci Q]` | seznam servisov (ime, mapa, tip, URL), predpomnjen |
| `eprostor_arso_describe` | `arso-opis <servis> [--sloj N] [--legenda]` | sloji (skupinski/podsloji), SR, obseg, zmožnosti, merila, opozorila; polja sloja; legenda |
| `eprostor_arso_any_identify` | `arso-id <servis> <ko> <št> \| --tocka X Y [--sloji a,b]` | identify (parcela = poligon) |
| `eprostor_arso_any_query` | `arso-poizvedba <servis> <sloj> [--where] [--tocka X Y --radius N] [--bbox] [--stevilo]` | query, tudi samo število |
| `eprostor_map` → `arso_services` | `slika … --arso-servis S[:a,b]` | export poljubnega servisa kot sloj slike |

```bash
bun run cli -- arso-servisi --isci dof                      # ortofoto po letih 1990–2024
bun run cli -- arso-opis KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO --legenda
bun run cli -- arso-opis AO_UWWTD_D96 --sloj 54             # polja VVO
bun run cli -- arso-poizvedba AO_UWWTD_D96 54 --bbox 462502,52869,466498,59534 --stevilo
bun run cli -- slika --bbox 464500,56000,465700,56900 --basemap none --arso-servis DOF_D96TM_1997_2000 --out dof1999.png
bun run cli -- slika 1651 1322 --arso-servis Lidar_hillshade_D96TM --basemap none
```

- **Poti:** `Ime`, `Mapa/Ime`, `Mapa/Ime/MapServer` ali poln URL na `gis.arso.gov.si`. Brez tipa ga orodje dopolni iz
  kataloga (npr. `Slovenija_DMR_D96TM` je ImageServer → `exportImage`). Imena s šumniki (`Hosted/Seznam_šol_…`)
  se URL-kodirajo.
- **Koordinatni sistem:** vse zahteve so v EPSG:3794 (`sr`, `inSR`, `outSR`, `bboxSR`, `imageSR`); ArcGIS sam preračuna,
  tudi pri 11 servisih v **D48/GK (EPSG:3912)** (npr. `KakovostPodzemnihVodaVVO`, `Povrsinske_VVO`,
  `Topografske_karte_ARSO_nova_MGI3912`). Preračun pri 3912 v živo ni bil preverjen (vsi preizkušeni servisi v 3912 so
  8. 10. 2026 vračali 504). Za silo je v `arsoCatalog.ts` približna pretvorba `d96ToD48Approx`/`d48ToD96Approx`:
  **E +372 m, N −486 m** (D96 → D48), preverjena na Babnem Polju na 5 točkah (Atlas okolja izpiše GKY/GKX ob E/N;
  ujemanje na 1 m). Drugod po Sloveniji se premik razlikuje do ~10 m; za natančno delo uporabi uradno trikotniško
  transformacijo GURS ali 7-parametrsko Helmertovo s PROJ (`projinfo -s EPSG:3912 -t EPSG:3794`; na tem računalniku
  PROJ ni nameščen).
- **Napake:** ArcGIS vrne `{"error":{code,message}}` s HTTP 200 → sporočilo z kodo; `500 »json«` → »podsloj ni javno
  dostopen ali ima pokvarjen vir podatkov«; HTTP 502/503/504 ali HTML »Gateway Time-out« → »servis ARSO trenutno ne
  odgovarja«. Pri prehodnih napakah en ponovni poskus (premor 2 s); časovna omejitev zahteve 60 s (prehod ARSO vrne
  504 po ~50 s). Opis servisa opozori na testni dokument (`Test.aprx`), obseg `NaN` in podsloje brez opisa.

## Vodovarstvena območja (VVO)

`eprostor_vvo` / `vvo` vrne VVO (državni in občinski nivo, varstveni režim, ime, ID, presek s parcelo ali KO v m²)
za parcelo, KO, točko ali obseg. **Con nikoli ne izmisli.**

```bash
bun run cli -- vvo 1651                          # cela KO Babno Polje
bun run cli -- vvo 1651 1322 --slika vvo.png     # parcela + slika (DOF + kataster + VVO, če vir deluje)
bun run cli -- vvo --tocka 465089 56634          # križišče v vaškem jedru
bun run cli -- vvo 1651 --isci-katalog           # + korak 2 (počasno)
```

**Strategija (vrstni red):**

1. Znani javni sloji VVO, najprej poceni preizkus `returnCountOnly` prvega vira (brez ponovnega poskusa); če ne uspe,
   preizkusi ostalih tečejo **hkrati** (~50 s namesto 3 × 50 s). Nato poizvedba z geometrijo:
   - **DRSV GeoHub** `https://geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer` (v orodjih `geohub:DRSV/Varstvo_voda`):
     skupina **5360** »Vodovarstvena območja« – **5361** po predpisu Vlade RS, **5362** po občinskih odlokih,
     **5363** arteški vodonosnik, **5364** vrelčni nivo (3794). Ta vir uporablja državni pregledovalnik **PIS**
     (tematika 118 »Območja varovanj in omejitev« → Varstvo voda → Vodovarstvena območja). 8. 10. 2026 je odgovoril
     v < 1 s (query, export). Skupina 5365 so načrtovana VVO (interni/predlagani nivoji) – orodje jih ne uporablja.
   - `AO_UWWTD_D96/MapServer` **53** `lay_VODE_VVO_DRZ_NIVO`, **54** `lay_VODE_VVO_OB_NIVO` (3794),
   - `Narcis/NarcIS_podporni_podatki/MapServer` **63** `vodovarstvena_obmocja_vlada_D96`, **64** `…_obcine_D96` (3794),
   - `KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer` **0** (državni), **1** (občinski) – skupina 2 (3912).
   Polja: `VVO_ID`, `ID_REG_VVO`, `VVO_IME`, `OBM_TIP`, `REZIM_ID`, `REZIM_IME`, `KATEG_ID`, `KATEG_IME`, `SODRSV_*`,
   `VODOVARSTV` (oznaka območja/akta, npr. 4094 – to izpiše Atlas okolja kot »ID območja«), `OPOMBE`, `DAT_ZAC`.
   Presek s parcelo/KO: vzorčenje na mreži (≤ 40 000 točk; pri KO je celica ~26 m, napaka ~1–2 %). Pri KO in obsegu
   strežnik vrne cone, ki sekajo pravokotnik; cone brez preseka s poligonom orodje izpusti.
2. Po želji (`search_catalog` / `--isci-katalog`): opis vseh MapServer/FeatureServer in iskanje slojev z imeni
   `vvo|vodovar|varstven…vod|zajet|črpal`; preizkus prvih treh.
3. Posreden pokazatelj: Atlas okolja sloj 40 (aglomeracije) z atributom `VVO` (npr. BABNO POLJE, AGLO_ID 5264, VVO=1);
   lahek `query` (2 polji), ne `identify` (ta za celo KO zahteva sliko ~6000 × 9000 px).
4. Če noben vir ne odgovori: stanje `ni_dosegljivo`, vsi poskusi z napakami in časi, legenda razredov in uradni viri.

`render: true` / `--slika`: DOF5 + kataster (+ poudarjena parcela) + export sloja VVO, **le če je vir odgovoril**;
sicer slika brez VVO, v metapodatkih PNG (Description, Comment »VVO status«) pa je to jasno zapisano.

**Kaj je bilo preverjeno 8. 10. 2026 (in ni delovalo):**

| URL | Rezultat |
|---|---|
| `…/KakovostPodzemnihVoda/KakovostPodzemnihVodaVVO/MapServer?f=json`, `/layers`, `/legend` | 200: skupina 2, podsloja 0/1 kot `{"id":-1,"name":""}`, `Test.aprx`, obseg NaN; legenda deluje |
| `…/KakovostPodzemnihVodaVVO/MapServer/0?f=json`, `/1?f=json` | `{"error":{"code":500,"message":"json"}}` |
| `…/KakovostPodzemnihVodaVVO/MapServer/0/query`, `/1/query` (returnCountOnly, envelope KO, inSR 3794) | 504 po 50 s |
| `…/KakovostPodzemnihVodaVVO/MapServer/export` (3794 in 3912, 200×300, png8) in `/identify` | 504 po 50 s |
| `…/KakovostPodzemnihVodaVVO/MapServer/WMSServer?request=GetCapabilities` | HTML imenika (WMS ni omogočen) |
| `…/KakovostPodzemnihVodaVVO/FeatureServer?f=json` | 504 po 50 s |
| `…/AO_UWWTD_D96/MapServer/53?f=json`, `/54?f=json`, `Narcis/…/63?f=json`, `/64?f=json` | 200 (polja zgoraj) |
| `…/AO_UWWTD_D96/MapServer/53/query`, `/54/query`, `Narcis/…/63/query`, `/64/query` | 504 po 50 s |
| kontrola: `…/AO_UWWTD_D96/MapServer/52/query`, `Narcis/…/66/query` (ne-VVO) | 504 → cela servisa nimata dosegljivega vira |
| kontrola: `…/Atlasokolja_javni_D96/MapServer/40/query` | 200 v 0,2 s |
| `KakovostPovrsinskihVoda/Povrsinske_VVO/MapServer` | brez slojev |
| `storitve.eprostor.gov.si/ows-ins-wms` | 404 |
| evode.gov.si, gis-vode.gov.si, gisportal.gov.si, prostor.gov.si | ni odgovora s tega računalnika |
| PISO (`geoprostor.net/piso/ewmap.asp?obcina=loska_dolina`) | šifrirani parametri, vezani na sejo – ni uporabno, ne obhajamo |
| `storitve.eprostor.gov.si/ows-pub-wms/wms?REQUEST=GetCapabilities` | 200, 86 slojev – brez VVO (le SI.MOP.GRAD upravni akti, GJI vodovod/vodna infrastruktura) |
| PIS `ipi.eprostor.gov.si/wms-si-mnvp-pa/wms`, `wfs-si-mnvp-pa/wfs` (GetCapabilities) | 200 – prostorski akti (OPN, NRP, EUP, OPPN …), brez VVO |
| PIS pregledovalnik `pis.eprostor.gov.si/pis-gr-jv/zemljevid/118` (`data-geolayers`, `data-geoservers`) | sloj »Vodovarstvena območja« = `show:5360` na strežniku »DRSV_geohub_Varstvo_voda« → **GeoHub (deluje)** |
| `geohub.gov.si/ags/rest/services/DRSV/Varstvo_voda/MapServer` (`?f=json`, `/5362?f=json`, `/5361–5364/query`, `/export`) | **200 v 0,2–0,5 s** |

Primer (8. 10. 2026, `vvo 1651`): KO Babno Polje seka 8 con – občinski odloki: »Obrh« (oznaka 4094; II. režim
~3,48 km² v KO, III. režim), »VBP-1« (4096; II.), »VBP-3/97« (4054; I.–III.), »B-1/95« (4097; III.); državni nivo:
»Loški Potok - Malni« (3053; VVO III, ~12,5 ha na severnem robu KO). Križišče v vaškem jedru (465089, 56634) je v
II. režimu »Obrh«; parcela 290/9 (vodnjak) v celoti v III. režimu »VBP-3/97«; parcela 1322 (štirna) ni v VVO.
Slika: `slike/vodni-viri/vvo-ko1651.png`.

Spletni **Atlas okolja** (`https://gis.arso.gov.si/atlasokolja/profile.aspx?id=Atlas_Okolja_AXL@Arso`, Sloji → Vode
DRSV → »VVO (državni nivo)«, »VVO (arteški vodonosnik)«, »VVO (občinski nivo)«) VVO prikaže, a prek lastnega
posrednika `atlasokolja/gis/MapImage.ashx?mid=DRSV_sloji&…&sessionid=…`, vezanega na spletno sejo. Orodje ga
**ne** uporablja; je pa to najhitrejši **ročni** pregled (orodje »Info« izpiše ID območja, režim in kategorijo).

**Uradni viri:** pravni akt (uredba ali odlok) ni v atributih – iz oznake (`VODOVARSTV`, `TEMA_ID` npr. `SIOBC4094`)
ga ni mogoče zanesljivo izpeljati. Uredbe Vlade RS o VVO (državni nivo) in občinski odloki o varstvu vodnih virov (občinski nivo) v
Uradnem listu RS / PISRS; evidenca DRSV (MNVP), ki jo Občina pisno zahteva; PISO občine.

## Ceste in stacionaža

Dopisi DRSI zahtevajo navedbo **ceste, odseka in km** (npr. »R1 213, odsek 1366 PUDOB-BABNO POLJE, km 9,517«). Orodja
združujejo tri javne vire:

- **Državne ceste (DRSI)** – ARSO Atlas okolja, sloj 63 (`lay_INFR_DRZ_CESTE`): KATEGORIJA, CESTA, ODSEK, ODSEK_IME,
  DOLZ_ODS (uradna dolžina), pododseki ZAPST s STAC_ZAC/STAC_KON in geometrijo (začetek lomljenke ↔ STAC_ZAC).
  **Stacionaža točke** = STAC_ZAC + (razdalja vzdolž lomljenke / dolžina lomljenke) × (STAC_KON − STAC_ZAC);
  `eprostor_road_point` je inverz. Grafična dolžina odseka (DOLZ_GRF) se lahko razlikuje od uradne (213/1366: 10 280,67
  proti 10 357 m) – uradno km potrdi DRSI.
- **Štetje prometa PLDP (DRSI)** – isti MapServer, en sloj na leto (2008–2023, brez 2017; 258 = »2013/14« se izpusti,
  če ima 2014 podatek). Polja PLDP, MO, OA, BUS, LT, ST, TT, TP, TPP, STM, IME_STM.
- **Vse javne ceste, tudi občinske** – GURS zbirni kataster GJI, sloj `SI.GURS.KGI:CESTE_L`, dostopen **samo prek WMS
  GetFeatureInfo** (WFS ni). Strežnik omeji BUFFER na ~25 px, zato orodje izdela grobo okno (1 px = polmer/25 m).
  Polja: ATR1 kategorija, ATR4 št. ceste/odseka, OPIS ime, MAT_ST upravljavec (5854814 RS/DRSI, 5880165 Občina Loška
  dolina, 5786380 SiDG), ATR3 začetek stacionaže pododseka (državne), SIF_VRSTE (1101 os ceste; 1102 objekt na cesti).
  **Kode ATR1 so v živo preverjene le za 5 = R1, 10 = JP in 17 = gozdna cesta**; ostale (1 AC … 9 LC, 11–16) sledijo
  šifrantu GJI in so v izpisu označene z `*`; neznane kode se izpišejo kot »koda N«. Nekatera imena pridejo s strežnika
  z mojibake (`BlaĹľev Ĺľleb`) – orodje jih popravi in zapise združi po (kategorija, številka, ime).

```bash
bun run cli -- stacionaza "babno polje" 610/9            # R1 213, odsek 1366, km 9,517; 46 m od osi
bun run cli -- stacionaza --tocka 45.648 14.552 --max 300
bun run cli -- tocka-km 213 1366 9.5                      # točka na osi pri km 9,500
bun run cli -- odseki 213 1366                           # 14 pododsekov, 0–10 280,67 m
bun run cli -- promet 213 1366                           # PLDP 2008–2023 (2023: 576 vozil/dan)
bun run cli -- promet 213 1366 --leta 2019,2023 --json
bun run cli -- ceste --tocka 45.648 14.552 --radius 300  # JP 729211–729216 (Občina), R1 1366 (RS), gozdna (SiDG)
bun run cli -- slika "babno polje" 610/9 --roads --arso 63
```

## Zamaknjeno križišče (metoda)

`eprostor_junction_offset` (CLI `krizisce`) izmeri **zamik med stranskima cestama vzdolž glavne ceste** iz osi
zbirnega katastra GJI (`SI.GURS.KGI:CESTE_L`, GetFeatureInfo, polmer privzeto 60 m):

1. **Glavna cesta** je veriga kosov z enako kategorijo, številko in imenom (prednostno državna, ATR1 1–8), urejena po
   ATR3 (smer stacionaže). **Stranske ceste** so druge osi, ki imajo konec največ 1 m od glavne osi.
2. Za vsako stransko os orodje vzorči del osi **12–45 m od priključka** (na 0,5 m) in skozi vzorce položi premico
   (PCA – najmanjši pravokotni kvadrati).
3. Premico preseče z glavno osjo (±40 m); presečišče projicira na glavno os.
4. **Zamik** = razdalja med presečiščema vzdolž glavne osi. Vrne še kot stranske ceste na os, stran (levo/desno glede
   na smer stacionaže) in stacionažo vozlišča in presečišč (ARSO sloj 63, DRSI; za kontrolo še ATR3 iz GJI).
5. **Občutljivost:** isto s pasovoma 8–30 m in 20–60 m; izpis navede razpon min–max.

GJI zamaknjeno križišče **generalizira v eno vozlišče**: v Babnem Polju se R1 213 (odsek 1366) razdeli v točki
465088,92 / 56634,32 (ID 17524728 konča, ID 17509917 začne z ATR3 9532), obe javni poti – JP 729211 »Blažev žleb–Farjevka«
(ID 9255525) in JP 729213 »Bukovca« (ID 9255535), Občina Loška dolina – pa se začneta v **isti točki**; zadnjih ~10 m osi
se ukrivi v vozlišče. Zato orodje uporabi ravni del osi dlje od vozlišča. Rezultat (oktober 2026): zamik ≈ 10,6 m
(pas 12–45 m), razpon 8,0–12,4 m, vozlišče km 9,532.

> **Vrednost je informativna** – izračunana iz generaliziranih osi, ne iz robov vozišča. Dejanski zamik med robovi
> priključkov mora izmeriti projektant oz. geodet.

`render: true` (CLI `--slika pot.png`) vrne sliko: ortofoto, katastrske meje s številkami (brez stavb in poudarka),
glavna os (rumeno), stranski osi (belo), črtkana podaljška premic, rdeči presečišči, kotirna črta »zamik ≈ …« in
km vozlišča; vse izračune zapiše v metapodatke PNG.

```bash
bun run cli -- krizisce --tocka 465088.92 56634.32
bun run cli -- krizisce --tocka 465088.92 56634.32 --bbox 464890,56514,465300,56744 --width 1800 --slika krizisce.png
bun run cli -- krizisce "babno polje" 610/9 --radius 120 --json
```

## Prečni profil ceste (LiDAR)

`eprostor_road_profile` (CLI `profil`) izmeri **prečne prereze državne ceste**: širino asfalta, širino ravnine ob njem,
prečni nagib, višinski skok ob robu in **mejo cestnega zemljišča** (parcele DRSI ali javnega dobra) z rezervo od roba asfalta.

**Podatki:** GURS, ciklično lasersko skeniranje (CLSS), listi 1 × 1 km. Leto snemanja in imena datotek orodje prebere iz
WMS `SI.GURS.DTS:PS_LISTI_1000_CLSS_POTRJENO` (GetFeatureInfo na `https://ipi.eprostor.gov.si/wms-si-gurs/wfs/wms`);
datoteke so na `https://ipi.eprostor.gov.si/javne-datoteke/DALJINSKO_ZAZNAVANJE/CLSS/<izdelek>/<IZDELEK>_<E>_<N>.<laz|tif>`
(ključ `clssDownloadUrl` aplikacije Javni vpogled). Licenca: CC BY 4.0 (pogoji GURS).

| Izdelek | Vsebina | Velikost na list | Kako ga orodje bere |
|---|---|---|---|
| DMR | digitalni model reliefa, LAZ, mreža 0,5 m | ~4 MB | v celoti (HEAD, nato prenos; največ 50 MB), dekodira laz-perf (WASM) |
| NDMP | višina nad tlemi, TIFF float32 0,5 m | 20 MB | le potrebne vrstice (HTTP Range) |
| POFI | barvni infrardeči ortofoto 0,16 m (pasovi NIR, R, G) | 82–87 MB | le potrebne vrstice (HTTP Range, deflate) |
| GKOT | klasificiran oblak točk, LAZ | 200–350 MB | **ne prenaša** |

TIFF izdelki niso COG (IFD je na koncu datoteke), imajo pa eno vrstico na pas, zato orodje prebere glavo, tabelo pasov in
le vrstice v pasu N prerezov (sosednji pasovi v eni zahtevi). Za 300 m ceste (16 prerezov) je to ~30 MB. Omejitev na klic:
120 MB. Prenosi gredo v `EPROSTOR_LIDAR_CACHE` (privzeto `~/.cache/eprostor-mcp/lidar`); vsak prenos (URL in obseg bajtov)
je v viru metapodatkov slike. 3D pregledovalnik clss.si uporablja EPT, ki pa ni javno dostopen (403).

**Metoda:**

1. Prerezi pravokotno na os DRSI (ARSO sloj 63): niz `--od`/`--do`/`--korak` ali en prerez v točki (`--tocka`, najbližja
   državna cesta). Smer iz točk ±8 m vzdolž osi. Dolžina ±15 m, celica 0,2 m, povprečje 5 vzporednih črt (1 m).
2. Na celico: višina DMR (bilinearno), NDVI in svetlost (R+G)/2 iz POFI, največja višina NDMP.
3. **Seme** je asfalt ob osi (NDVI < 0, brez ovir, |o| ≤ 2,5 m); prag NDVI = min(0,02; NDVI semena + 0,12).
   Asfalt: NDVI pod pragom, svetlost ne nad asfaltom semena + max(30; 20 %) (gramoz, beton; temnejše sence so dovoljene),
   odstopanje od ravnine semena ≤ 0,2 m, NDMP < 0,4 m.
4. **Rob** je začetek ≥ 0,8 m dolgega neasfaltnega niza (talne označbe se premostijo). Vozilo (NDMP ≥ 0,4 m, do 2,6 m),
   ki mu sledi asfalt, se premosti. Visoka ovira (NDMP ≥ 2 m nad ravnimi tlemi) z NDVI > −0,08 je **krošnja**: rob je zakrit,
   širina je spodnja meja (»≥«). Brez vegetacije: opomba »stavba ali streha?«.
5. Prečni nagib: premica skozi asfalt (robustno). Ravnina: teren od roba navzven do 0,25 m od ravnine vozišča, naklon < 15 %.
6. Prerezi, širši od max(9 m; 1,4 × mediana), dobijo opombo »priključek, ploščad ali dovoz« in niso v povzetku »brez priključkov«.
7. Kataster: GURS WFS `PARCELE` (BBOX prerezov) in javni lastniki/upravljavci KO; cestno zemljišče je neprekinjen niz parcel
   DRSI ali javnega dobra okoli sredine asfalta.

> **Natančnost:** rob asfalta ±0,3–0,5 m (piksel 0,16 m, mešani piksli, sence, nagnjene strehe); DMR ne loči robnikov
> pod ~0,15 m; nagib ±0,5–1 %. Meje parcel so katastrske. Uradne mere da le geodetski posnetek.

Slike: `--slika` (tloris: DOF5, kataster, prerezi, asfalt rumeno, robova rdeče, cestno zemljišče vijolično, napis km: širina)
in `--graf` (pure-TS PNG z bitno pisavo: višine DMR, trak CIR, robovi, cestno zemljišče; `--stolpci N`). Obe imata metapodatke PNG.

```bash
bun run cli -- profil 213 1366 --od 9.40 --do 9.70 --korak 20 --slika profil-tloris.png --graf profil-prerezi.png
bun run cli -- profil --tocka 465088.92 56634.32 --graf profil-krizisce.png
bun run cli -- profil 213 1366 --od 9.48 --do 9.48 --json
```

## Javni lastniki in upravljavci

`eprostor_public_parcels` (CLI `javni`) in `eprostor_public_map` (CLI `javni-karta`) zberejo za celo katastrsko
občino **parcele v lasti pravnih oseb** in **parcele z vpisanim upravljavcem**. **Fizične osebe niso nikoli
prikazane:** orodji bereta le sloja `LASTNISTVO_PRAVNIH_OSEB` in `PARCELE_UPRAVLJAVCI` (javni del katastra).
Ne kličeta servisa lastnikov po parcelah in maskiranja ne obideta.

Poizvedbe za eno KO (vsaka ena zahteva WFS, `cql_filter=KO_ID=…`, do 5000 vrstic; rezultat se predpomni v procesu):

| Sloj | Za kaj |
|---|---|
| `LASTNISTVO_PRAVNIH_OSEB` | lastniki – pravne osebe (vrstice za parcele in za dele stavb; brez deleža) |
| `PARCELE_UPRAVLJAVCI` | upravljavci s statusom (Začasen / Dokončen) |
| `UPRAVLJAVCI_X_PARCELE` + `UPRAVLJAVCI` | upravni akt in datum vpisa (povezava `UPRAVLJAVEC_ID` → `OSEBA_ID`) |
| `PARCELE` | površina, številka in centroid (`propertyName=EID,ST_PARCELE,POVRSINA,E_CEN,N_CEN`) |

**Razredi lastnikov** so enaki kot v aplikaciji Gozdar (`dz0ny/gozdar`, `owner_lookup_service.dart`), z dvema dodatkoma:

| Razred | Pravilo (naziv lastnika) | Barva |
|---|---|---|
| `javno_dobro` | se začne z »Javno dobro« (tudi »… v lasti Republike Slovenije«, opomba »v lasti RS«) | #8E24AA |
| `druzbena` | se začne z »Družbena lastnina« | #6D4C41 |
| `drzava` | vsebuje »REPUBLIKA SLOVENIJA« | #1565C0 |
| `obcina` | vsebuje »OBČIN« (tudi »MESTNA OBČINA …«) | #2E7D32 |
| `podjetje` | vse druge pravne osebe (župnije, društva, podjetja) | #EF6C00 |
| `samo_upravljavec` | parcela ima upravljavca, lastnik pa ni med pravnimi osebami | #757575 |

Pri solastnini več razredov velja prednost `drzava` > `javno_dobro` > `obcina` > `druzbena` > `podjetje`.
Površina v zbirnikih je **površina cele parcele** (delež ni v teh slojih). Upravljavci imajo kratke oznake
(DRSI, SiDG, Sklad KZG, DRSV, MNZ, Občina Loška dolina); iskanje `--upravljavec DRSI` deluje po polnem nazivu
in po oznaki, `--lastnik` brez razlik v velikosti črk in strešicah.

```bash
bun run cli -- javni 1651                                         # zbirnik
bun run cli -- javni 1651 --upravljavec DRSI --seznam             # parcele v upravljanju DRSI
bun run cli -- javni 1651 --lastnik "občina loška dolina" --seznam
bun run cli -- javni-karta 1651 --razredi drzava,obcina,javno_dobro
bun run cli -- javni-karta --bbox 464500,56000,465700,56900 --upravljavec DRSI --upravljavec "občina loška dolina" --width 1800 --labels
```

**Karta** riše ortofoto in kataster ter en dodaten sloj `OSNOVNI_PARCELE` z `SLD_BODY`: en `FeatureTypeStyle`
na razred (`ogc:Or` po `EID_PARCELA`, prosojno polnilo in polna obroba) in na upravljavca (črtkana obroba
brez polnila). SLD ima pri celi KO ~100 KB, zato gre kot POST. Pri `bbox` se KO poiščejo same
(`BBOX(GEOM, …)` na `KATASTRSKE_OBCINE`). Štejejo se parcele s centroidom v izrezu, pobarvane so še parcele do
300 m izven njega. Legenda (števila parcel po razredih in upravljavcih) gre v kot z najmanj pobarvanimi
parcelami. Stavb na tej karti ni (oranžni obrisi bi se mešali z razredom `podjetje`). Višina slike je največ
2000 px, zato je cela k. o. 1651 (4,1 × 6,8 km) vedno široka ~1210 px. Metapodatki v PNG vsebujejo klic,
filtre, števila in površine po razredih ter opombo o fizičnih osebah.

**Cela občina ali država:** za analize čez več KO je primernejši paket JGP »Parcele« po občinah (CC BY 4.0),
iz katerega Gozdar gradi bazo javnih lastnikov:
`https://ipi.eprostor.gov.si/jgp-service-api/display-views/groups/129/composite-products/7/file?filterParam=OBCINE&filterValue=<šifra občine>`
vrne JSON `{url}` do ZIP-a s CSV `osebe_par`, `imetniki_*`, `upravljavci_parc`, `upravljavci_x_parcele`.
Tega orodje ne prenaša.

## Viri podatkov in omejitve

- **Vir:** javni vpogled GURS — WFS 2.0 `https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs` in javni servis
  lastnikov `https://ipi.eprostor.gov.si/javni-service-api/...`. Slika karte: WMS GURS
  (`ipi.eprostor.gov.si/wms-si-gurs-g`, `…/wms-si-gurs-kn`, `storitve.eprostor.gov.si/ows-pub-wms`) in
  ARSO (`gis.arso.gov.si/arcgis/rest/services`: Atlas okolja in vsi drugi servisi, tudi `identify`/`query`/`export`). **Brez avtentikacije.**
- **Fizične osebe** med lastniki **maskira strežnik GURS**; orodje vrne točno to, kar vrne javni servis,
  in maskiranja ne obide.
- Odjemalec drži **vljuden razmik med klici** (privzeto 200 ms) in pošilja `User-Agent` z imenom orodja.
  Ne uporabljaj ga za množično prenašanje podatkov.
- Koordinate so v **EPSG:3794 (D96/TM)**; pretvorba v WGS84 je lokalna (natančnost < 0,5 m) ali strežniška
  (`srsName=EPSG:4326`).
- Nekateri sloji (npr. `ISCI_PARCELE`, javni servis lastnikov) vračajo EID kot **število, večje od 2^53**,
  ki ga JSON razčlenjevalnik zaokroži. Odjemalec zato bere le besedilna polja `EID`/`EID_PARCELA`;
  pri `eprostor_wfs_query` na takih slojih uporabljaj besedilna polja, ne `FEATUREID`.
- **Podatki so informativni.** Uradni izpisi so iz e-Prostor (GURS) oz. zemljiške knjige (sodišča).

## Razvoj

```bash
bun install
bun test              # enotski testi (CRS, filtri, razčlenjevanje) – brez omrežja
bun run test:live     # živi testi proti strežniku GURS (EPROSTOR_LIVE=1)
bun run typecheck     # tsc --noEmit
bun run build         # server/index.js + server/cli.js
bun run inspect       # MCP Inspector nad zgrajenim strežnikom
bun run pack          # validacija manifesta + eprostor.mcpb
```

Struktura: `src/client.ts` (vsa logika: WFS, filtri, razčlenjevanje), `src/crs.ts` (D96 ⇄ WGS84),
`src/map.ts` (slika karte: obseg, URL-ji WMS, zlaganje PNG s `pngjs`), `src/arso.ts` (ARSO Atlas okolja:
sloji, identify, query, preverjanje vode), `src/roads.ts` (ceste: odseki DRSI, stacionaža, PLDP, GJI), `src/junction.ts` (zamaknjeno križišče), `src/public.ts` (javni lastniki in upravljavci), `src/format.ts` (markdown),
`src/index.ts` (MCP), `src/cli.ts` (CLI), `manifest.json` (MCPB).

## Licenca

Koda: [MIT](LICENSE). Podatki, ki jih orodje pridobiva (GURS, DRSI, ARSO, DRSV), ostajajo pod pogoji posameznih virov.
