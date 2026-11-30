/**
 * Skupno oblikovanje rezultatov v kratek markdown (slovenske oznake).
 * Uporabljata ga MCP strežnik (src/index.ts) in CLI (src/cli.ts).
 */
import type {
  AddressHit,
  FeatureCollection,
  Ko,
  Manager,
  Parcel,
  ParcelLandUse,
  ParcelList,
  ParcelOwners,
} from "./types";

const DASH = "–";

function v(x: unknown): string {
  if (x === null || x === undefined || x === "") return DASH;
  return String(x);
}

function m2(x: number | null | undefined): string {
  if (x === null || x === undefined) return DASH;
  return `${x.toLocaleString("sl-SI")} m²`;
}

function coordD96(c: { e: number; n: number } | null | undefined): string {
  return c ? `E ${c.e}, N ${c.n}` : DASH;
}

function coordWgs(c: { lat: number; lon: number } | null | undefined): string {
  return c ? `${c.lat}, ${c.lon}` : DASH;
}

/** Enovrstična opomba pod vsakim rezultatom. */
export const NOTE = "_Vir: javni vpogled GURS (ipi.eprostor.gov.si); podatki so informativni._";

export function formatKoList(list: Ko[], query?: string | number): string {
  const head = query !== undefined ? `## Katastrske občine za »${query}«` : "## Katastrske občine";
  if (list.length === 0) return `${head}\n\nNi zadetkov.\n\n${NOTE}`;
  const rows = list.map((k) => `| ${k.koId} | ${k.naziv} |`).join("\n");
  return `${head}\n\n| KO_ID | Naziv |\n|---|---|\n${rows}\n\n${NOTE}`;
}

export function formatParcel(p: Parcel): string {
  const lines = [
    `## Parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv} (${p.eid})`,
    "",
    `- **Površina:** ${m2(p.povrsina)}`,
    `- **Upravni status:** ${v(p.upravniStatus)}`,
    `- **Boniteta:** ${v(p.boniteta)}`,
    `- **Občina:** ${v(p.obcina)}`,
    `- **Centroid (D96/TM):** ${coordD96(p.centroid)}`,
    `- **Centroid (WGS84):** ${coordWgs(p.centroidWgs84)}`,
    `- **Geometrija:** ${p.geometry ? `${p.geometry.type} (v structuredContent / JSON)` : DASH}`,
    `- **Datum zadnje spremembe:** ${v(p.datumSys)}`,
    "",
    NOTE,
  ];
  return lines.join("\n");
}

export function formatParcelList(list: Parcel[], title = "## Parcele"): string {
  if (list.length === 0) return `${title}\n\nNi zadetkov.\n\n${NOTE}`;
  const rows = list
    .map((p) => `| ${p.stParcele} | ${p.koId} ${p.koNaziv} | ${m2(p.povrsina)} | ${v(p.upravniStatus)} | ${p.eid} |`)
    .join("\n");
  return `${title}\n\n| Št. parcele | K. o. | Površina | Upravni status | EID |\n|---|---|---|---|---|\n${rows}\n\n${NOTE}`;
}

export function formatLandUse(u: ParcelLandUse): string {
  const share = (arr: { naziv: string; sifra: string | number | null; delez: number | null }[]) =>
    arr.length === 0
      ? "- (brez podatka)"
      : arr.map((s) => `- ${s.naziv}${s.sifra !== null ? ` (šifra ${s.sifra})` : ""}${s.delez !== null ? ` – ${s.delez} %` : ""}`).join("\n");
  const ggo =
    u.gozdnoGospodarsko.length === 0
      ? "- (brez podatka)"
      : u.gozdnoGospodarsko.map((g) => `- odprtost: ${v(g.odprtost)}, rastiščni koeficient: ${v(g.rastiscniKoeficient)}`).join("\n");
  const bon =
    u.bonitete.length === 0
      ? "- (brez podatka)"
      : u.bonitete.map((b) => `- boniteta ${v(b.boniteta)} na ${m2(b.povrsina)}`).join("\n");
  return [
    `## Raba parcele (${u.eid})`,
    "",
    "### Dejanska raba",
    share(u.dejanskaRaba),
    "",
    "### Namenska raba (občinski prostorski akt)",
    share(u.namenskaRaba),
    "",
    "### Posebni režimi",
    share(u.posebniRezimi),
    "",
    "### Gozdnogospodarsko območje",
    ggo,
    "",
    "### Bonitete",
    bon,
    "",
    NOTE,
  ].join("\n");
}

export function formatOwners(o: ParcelOwners): string {
  const head =
    o.koId !== null && o.stParcele !== null
      ? `## Lastniki parcele ${o.stParcele}, k. o. ${o.koId} (${o.eid})`
      : `## Lastniki parcele (${o.eid})`;
  if (o.pravice.length === 0) {
    return `${head}\n\nJavni servis ni vrnil nobenega imetnika (fizične osebe so lahko maskirane).\n\n${NOTE}`;
  }
  const blocks = o.pravice.map((pr, i) => {
    const im = pr.imetniki.length
      ? pr.imetniki.map((h) => `  - ${v(h.naziv)}${h.naslov ? `, ${h.naslov}` : ""}${h.maticna ? ` (MŠ ${h.maticna})` : ""}`).join("\n")
      : "  - (imetnik maskiran ali ni naveden)";
    return `${i + 1}. **Delež ${pr.delez}** – ${pr.status}\n${im}`;
  });
  return `${head}\n\n${blocks.join("\n")}\n\n_Fizične osebe maskira strežnik GURS; prikazano je točno to, kar vrne javni servis._\n\n${NOTE}`;
}

export function formatManagers(list: Manager[], eid?: string): string {
  const head = eid ? `## Upravljavci parcele (${eid})` : "## Upravljavci parcele";
  if (list.length === 0) return `${head}\n\nNi vpisanih upravljavcev.\n\n${NOTE}`;
  const rows = list.map((mg) => `| ${v(mg.naziv)} | ${v(mg.naslov)} | ${v(mg.maticna)} | ${v(mg.status)} |`).join("\n");
  return `${head}\n\n| Naziv | Naslov | Matična št. | Status |\n|---|---|---|---|\n${rows}\n\n${NOTE}`;
}

export function formatAddresses(list: AddressHit[]): string {
  if (list.length === 0) return `## Naslovi\n\nNi zadetkov.\n\n${NOTE}`;
  const blocks = list.map((a) => {
    const addr = [a.ulica, a.hisnaStevilka].filter(Boolean).join(" ");
    const parc = a.parcele.length
      ? a.parcele.map((p) => `${p.stParcele} (k. o. ${p.koId}, ${p.eid})`).join("; ")
      : DASH;
    return [
      `### ${addr}, ${a.naselje} (${a.eidHisnaStevilka})`,
      `- **Občina / pošta:** ${v(a.obcina)} / ${v(a.posta)}`,
      `- **Stavba:** ${a.stStavbe !== null ? `št. ${a.stStavbe}, k. o. ${v(a.koId)}` : DASH}${a.eidStavba ? ` (${a.eidStavba})` : ""}`,
      `- **Parcele pod stavbo:** ${parc}`,
      `- **Točka (D96/TM):** ${coordD96(a.point)}`,
      `- **Točka (WGS84):** ${coordWgs(a.pointWgs84)}`,
    ].join("\n");
  });
  return `## Naslovi\n\n${blocks.join("\n\n")}\n\n${NOTE}`;
}

export function formatParcelListing(l: ParcelList): string {
  const head = `## Parcele v k. o. ${l.koId} ${l.koNaziv}`;
  const meta = `Skupaj: ${l.total}; prikazano ${l.count} od zamika ${l.offset}${l.hasMore ? " (še več – povečaj offset)" : ""}.`;
  if (l.items.length === 0) return `${head}\n\n${meta}\n\n${NOTE}`;
  const rows = l.items.map((p) => `| ${p.stParcele} | ${m2(p.povrsina)} | ${coordD96(p.centroid)} | ${p.eid} |`).join("\n");
  return `${head}\n\n${meta}\n\n| Št. parcele | Površina | Centroid (D96/TM) | EID |\n|---|---|---|---|\n${rows}\n\n${NOTE}`;
}

/** Surov WFS rezultat: tabela lastnosti brez koordinat (geometrija ostane v JSON). */
export function formatFeatureCollection(fc: FeatureCollection, typeName: string): string {
  const n = fc.features.length;
  const total = fc.numberMatched ?? fc.totalFeatures;
  const head = `## WFS ${typeName}: ${n} zapisov${total !== undefined ? ` (ujema se: ${total})` : ""}`;
  if (n === 0) return `${head}\n\nNi zadetkov.\n\n${NOTE}`;
  const keys: string[] = [];
  for (const f of fc.features) for (const k of Object.keys(f.properties)) if (!keys.includes(k)) keys.push(k);
  const cols = keys.slice(0, 12);
  const header = `| id | ${cols.join(" | ")} |`;
  const sep = `|---|${cols.map(() => "---").join("|")}|`;
  const rows = fc.features.map((f) => `| ${f.id} | ${cols.map((k) => v(f.properties[k]).replace(/\|/g, "\\|").slice(0, 60)).join(" | ")} |`);
  const more = keys.length > cols.length ? `\n\n_Prikazanih ${cols.length} od ${keys.length} lastnosti; vse so v JSON izhodu._` : "";
  const geom = fc.features.some((f) => f.geometry) ? "\n\n_Geometrija je v JSON izhodu (structuredContent), ne v tabeli._" : "";
  return `${head}\n\n${header}\n${sep}\n${rows.join("\n")}${more}${geom}\n\n${NOTE}`;
}

/** Kratek opis sestavljene slike karte (brez slike same). */
export function formatMap(m: { bbox: number[]; width: number; height: number; scaleMPerPx: number; layers: string[] }): string {
  const [a, b, c, d] = m.bbox;
  return [
    "## Slika karte",
    "",
    `- **Obseg (EPSG:3794):** E ${a}–${c}, N ${b}–${d} (${Math.round(c! - a!)} × ${Math.round(d! - b!)} m)`,
    `- **Slika:** ${m.width} × ${m.height} px, ${m.scaleMPerPx} m/px`,
    `- **Sloji (spodaj → zgoraj):** ${m.layers.join("; ")}`,
    "- **Viri:** GURS (ipi.eprostor.gov.si, storitve.eprostor.gov.si), ARSO Atlas okolja (gis.arso.gov.si)",
    "- **Metapodatki:** v PNG (iTXt: Title, Description, Source, Software, Comment, Creation Time, Copyright)",
    "",
    "_Vodovarstvena območja (VVO): orodje eprostor_vvo oz. arso_services (geohub:DRSV/Varstvo_voda, sloja 5361/5362)._",
    "",
    NOTE,
  ].join("\n");
}

// ------------------------------------------------------------------ ARSO Atlas okolja

export const NOTE_ARSO = "_Vir: ARSO Atlas okolja (gis.arso.gov.si, ArcGIS REST); podatki so informativni. Vodovarstvena območja (VVO) v tem servisu niso – gl. eprostor_vvo (sloji DRSV v drugih servisih ARSO)._";

type ArsoLayerLike = { id: number; name: string; group: string; description: string | null };
type HitLike = { layerId: number; layerName: string; group: string; attributes: Record<string, string> };

const MAX_ATTRS = 12;

export function formatArsoLayers(list: ArsoLayerLike[], group?: string, query?: string): string {
  const what = [group ? `skupina »${group}«` : null, query ? `iskanje »${query}«` : null].filter(Boolean).join(", ");
  const head = `## Sloji ARSO Atlas okolja${what ? ` (${what})` : ""}: ${list.length}`;
  if (list.length === 0) return `${head}\n\nNi zadetkov.\n\n${NOTE_ARSO}`;
  const rows = list.map((l) => `| ${l.id} | ${l.name} | ${l.group} | ${v(l.description)} |`).join("\n");
  return `${head}\n\n| ID | Sloj | Skupina | Opis |\n|---|---|---|---|\n${rows}\n\n${NOTE_ARSO}`;
}

/** Atributi enega zadetka: ključna polja (če so kurirana), sicer prvih MAX_ATTRS. */
export function attrLine(h: HitLike, keyFields?: string[]): string {
  const entries = Object.entries(h.attributes);
  if (entries.length === 0) return "(brez atributov – območje je prisotno)";
  let chosen = entries;
  if (keyFields && keyFields.length) {
    const key = entries.filter(([k]) => keyFields.includes(k));
    if (key.length) chosen = key;
  }
  const shown = chosen.slice(0, MAX_ATTRS).map(([k, val]) => `${k}: ${val.slice(0, 80)}`);
  const more = entries.length > shown.length ? ` … (+${entries.length - shown.length} polj v JSON)` : "";
  return shown.join("; ") + more;
}

export function formatArsoIdentify(hits: HitLike[], title: string, keyFields: (id: number) => string[] | undefined, descr: (id: number) => string | null): string {
  if (hits.length === 0) return `${title}\n\nNoben sloj ne vsebuje te lokacije.\n\n${NOTE_ARSO}`;
  const groups = new Map<string, HitLike[]>();
  for (const h of hits) groups.set(h.group, [...(groups.get(h.group) ?? []), h]);
  const blocks: string[] = [];
  for (const [g, list] of groups) {
    const lines = list.map((h) => `- **${h.layerId} ${h.layerName}**${descr(h.layerId) ? ` (${descr(h.layerId)})` : ""}: ${attrLine(h, keyFields(h.layerId))}`);
    blocks.push(`### ${g}\n${lines.join("\n")}`);
  }
  return `${title}\n\n${blocks.join("\n\n")}\n\n${NOTE_ARSO}`;
}

export function formatArsoQuery(r: { layerId: number; layerName: string; fields: { name: string }[]; count: number; exceededLimit: boolean; features: Record<string, unknown>[] }): string {
  const name = r.layerName && !/^sloj \d+$/.test(r.layerName) ? ` ${r.layerName}` : "";
  const head = `## ARSO sloj ${r.layerId}${name}: ${r.count} zapisov${r.exceededLimit ? " (omejitev presežena – zoži poizvedbo)" : ""}`;
  if (r.count === 0) return `${head}\n\nNi zadetkov.\n\nPolja: ${r.fields.map((f) => f.name).join(", ") || DASH}\n\n${NOTE_ARSO}`;
  const keys: string[] = [];
  for (const f of r.features) for (const k of Object.keys(f)) if (!keys.includes(k)) keys.push(k);
  const cols = keys.slice(0, 10);
  const header = `| ${cols.join(" | ")} |`;
  const sep = `|${cols.map(() => "---").join("|")}|`;
  const rows = r.features.map((f) => `| ${cols.map((k) => v(f[k]).replace(/\|/g, "\\|").slice(0, 60)).join(" | ")} |`);
  const more = keys.length > cols.length ? `\n\n_Prikazanih ${cols.length} od ${keys.length} polj; vsa so v JSON izhodu._` : "";
  return `${head}\n\n${header}\n${sep}\n${rows.join("\n")}${more}\n\n${NOTE_ARSO}`;
}

type WaterCheckLike = {
  parcel: { eid: string; koId: number; koNaziv: string; stParcele: string; povrsina: number; upravniStatus: string | null; obcina: string | null; centroid: { e: number; n: number } | null };
  owners: ParcelOwners | null;
  ownersError: string | null;
  managers: Manager[];
  landUse: ParcelLandUse | null;
  radiusM: number;
  water: HitLike[];
  nature: HitLike[];
  other: HitLike[];
  watercourses: { razred: string | null; ime: string | null }[];
  springs: Record<string, unknown>[];
  zrsvnOe?: string | null;
  flags: { vtPodzemne: string | null; vtPovrsinske: string | null; vodotokVPolmeru: boolean; upravljavecDrsv: boolean; vvoIndikator: boolean; natura: boolean; zavarovano: boolean; epo?: boolean };
};

const EZK_URL = "https://evlozisce.sodisce.si/esodstvo/";

/** Markdown poročilo za eprostor_water_check / CLI voda. */
export function formatWaterCheck(w: WaterCheckLike, keyFields: (id: number) => string[] | undefined, descr: (id: number) => string | null): string {
  const p = w.parcel;
  const share = (arr: { naziv: string; delez: number | null }[]) => (arr.length ? arr.map((s) => `${s.naziv}${s.delez !== null ? ` (${s.delez} %)` : ""}`).join(", ") : DASH);
  const ownersTxt = w.owners
    ? w.owners.pravice.length
      ? w.owners.pravice.map((pr) => `${pr.delez} ${pr.status}: ${pr.imetniki.map((i) => i.naziv).join(", ") || "(maskirano)"}`).join("; ")
      : "javni servis ni vrnil imetnika"
    : `napaka: ${w.ownersError ?? DASH}`;
  const managersTxt = w.managers.length ? w.managers.map((m) => `${m.naziv}${m.status ? ` (${m.status})` : ""}`).join("; ") : "ni vpisanih upravljavcev";
  const hitLines = (list: HitLike[]) =>
    list.length ? list.map((h) => `- **${h.layerId} ${h.layerName}**${descr(h.layerId) ? ` (${descr(h.layerId)})` : ""}: ${attrLine(h, keyFields(h.layerId))}`).join("\n") : "- (noben sloj ne vsebuje parcele)";
  const wcTxt = w.watercourses.length
    ? w.watercourses.map((x) => `- ${v(x.ime)} (razred ${v(x.razred)})`).join("\n")
    : `- v polmeru ${w.radiusM} m ni kategoriziranega vodotoka (sloj 288)`;
  const spTxt = w.springs.length
    ? w.springs.map((s) => `- ${v(s.MESTO_V)} – ${v(s.TIP)}${s.MESTO_I ? `, povezava: ${v(s.MESTO_I)}` : ""}${typeof s.E === "number" ? ` (D96/TM ${s.E}, ${s.N}; ${s.razdaljaM === 0 ? "na parceli" : `${String(s.razdaljaM).replace(".", ",")} m od parcele`})` : ""}`).join("\n")
    : `- v polmeru ${w.radiusM} m ni točk sledenja ZRC SAZU (sloj 308); poskusi večji radius_m`;

  const f = w.flags;
  const dopis: string[] = [];
  dopis.push(`Parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv} (${p.povrsina.toLocaleString("sl-SI")} m²), je v katastru nepremičnin evidentirana ${w.owners?.pravice.length ? `z imetnikom »${w.owners.pravice[0]!.imetniki.map((i) => i.naziv).join(", ")}«` : "brez javno dostopnega imetnika"}${f.upravljavecDrsv ? ", kot upravljavec pa je vpisana Direkcija Republike Slovenije za vode" : w.managers.length ? `, kot upravljavec pa je vpisan ${w.managers.map((m) => m.naziv).join(", ")}` : ", upravljavec pa ni vpisan"}.`);
  const vt: string[] = [];
  if (f.vtPodzemne) vt.push(`vodnem telesu podzemne vode »${f.vtPodzemne}«`);
  if (f.vtPovrsinske) vt.push(`prispevnem območju vodnega telesa površinske vode »${f.vtPovrsinske}«`);
  dopis.push(
    `Po podatkih Atlasa okolja ARSO parcela leži ${vt.length ? `na ${vt.join(" in ")}` : "zunaj evidentiranih vodnih teles"}, ` +
      (f.vodotokVPolmeru
        ? `v polmeru ${w.radiusM} m pa je evidentiran kategoriziran vodotok (${w.watercourses.map((x) => x.ime).filter(Boolean).join(", ") || "brez imena"}).`
        : `v polmeru ${w.radiusM} m pa v sloju kategorizacije vodotokov ni evidentiran noben vodotok.`),
  );
  dopis.push(
    `Ker javne evidence ne izkazujejo, ali gre za vodno zemljišče oziroma vodno javno dobro po Zakonu o vodah (ZV-1), Občino prosimo, da pri Direkciji RS za vode pridobi podatek iz vodnega katastra o statusu zemljišča ter o vodotoku oziroma vodnem telesu, na katerega je vezan${f.upravljavecDrsv ? " vpis upravljavca" : ""}${f.vvoIndikator ? ", ter podatek o morebitnem vodovarstvenem območju" : ""}.`,
  );
  const narava = `Parcela ${f.natura ? "je" : "ni"} v območju Natura 2000 in ${f.zavarovano ? "je" : "ni"} v zavarovanem območju${f.epo ? "; leži v ekološko pomembnem območju (EPO)" : ""}${w.zrsvnOe ? `; pristojna je območna enota ZRSVN ${w.zrsvnOe}` : ""}.`;
  dopis.push(narava);
  dopis.push(`Hkrati prosimo za preveritev zemljiškoknjižnega stanja (lastnik, vpis javnega dobra in morebitne pravice tretjih), ker vpis v katastru lastništva ne izkazuje.`);

  return [
    `## Preverjanje vode: parcela ${p.stParcele}, k. o. ${p.koId} ${p.koNaziv} (${p.eid})`,
    "",
    "### Kataster (GURS)",
    `- **Površina:** ${m2(p.povrsina)}; **upravni status:** ${v(p.upravniStatus)}; **občina:** ${v(p.obcina)}`,
    `- **Centroid (D96/TM):** ${coordD96(p.centroid)}`,
    `- **Lastniki (javni servis):** ${ownersTxt}`,
    `- **Upravljavci:** ${managersTxt}`,
    `- **Dejanska raba:** ${w.landUse ? share(w.landUse.dejanskaRaba) : DASH}`,
    `- **Namenska raba:** ${w.landUse ? share(w.landUse.namenskaRaba) : DASH}`,
    "",
    "### Vode (ARSO Atlas okolja)",
    hitLines(w.water),
    "",
    `**Kategorizirani vodotoki v polmeru ${w.radiusM} m (sloj 288):**`,
    wcTxt,
    "",
    `**Sledenje voda ZRC SAZU – izviri in zajetja v polmeru ${w.radiusM} m (sloj 308):**`,
    spTxt,
    "",
    "### Narava",
    hitLines(w.nature),
    `- **Pristojna OE ZRSVN (sloj 171, informativno):** ${v(w.zrsvnOe ?? null)}`,
    ...(w.other.length ? ["", "### Drugo", hitLines(w.other)] : []),
    "",
    "### Kaj javni podatki NE povedo",
    `- **Lastnik v zemljiški knjigi:** javni servis GURS prikaže le javni del (fizične osebe maskirane). Uradno stanje preveri v eZK: ${EZK_URL} (preusmeri na esodisce.si; potrebna je prijava, javnega API-ja ni – orodje se ne prijavlja).`,
    `- **Vodno zemljišče / vodno javno dobro (ZV-1):** vodni kataster DRSV ni javno dosegljiv prek API-ja. ${f.upravljavecDrsv ? "Vpis DRSV kot upravljavca nakazuje vodno zemljišče, a tega ne dokazuje – " : ""}Občina naj pri DRSV zahteva podatek o statusu zemljišča in evidentiranem vodotoku/vodnem telesu.`,
    `- **Vodovarstveno območje (VVO):** preveri z orodjem eprostor_vvo (CLI: vvo) – DRSV GeoHub (Varstvo_voda) z imenom VVO in varstvenim režimom; ${f.vvoIndikator ? "aglomeracija (sloj 40) nosi oznako VVO=1, kar je le posreden pokazatelj" : "oznake VVO v aglomeraciji (sloj 40) ni"} – uradno potrditev da DRSV oz. odlok/uredba.`,
    `- **Narava:** ${f.natura ? "parcela JE v območju Natura 2000" : "parcela ni v območju Natura 2000"}; ${f.zavarovano ? "JE v zavarovanem območju (sloji 456–458)" : "ni v zavarovanem območju (sloji 456–458)"}${f.epo ? "; je v EPO (169)" : ""}${w.zrsvnOe ? `; pristojna OE ZRSVN ${w.zrsvnOe} (sloj 171 so le meje OE, ne zavarovano območje)` : ""} – za posege se preveri pri ZRSVN.`,
    "",
    "### Predlagano besedilo za dopis",
    dopis.join(" "),
    "",
    NOTE,
    NOTE_ARSO,
  ].join("\n");
}

// ------------------------------------------------------------------ ceste in stacionaža

export const NOTE_ROADS = "_Vir: DRSI (sloji državnih cest in PLDP v ARSO Atlasu okolja) in GURS zbirni kataster GJI; podatki so informativni. Uradno stacionažo potrdi DRSI._";

function km(m: number): string {
  return (m / 1000).toFixed(3).replace(".", ",");
}

type StationLike = { kategorija: string; cesta: string; odsek: string; ime: string | null; zapst: number; stacM: number; stacKm: number; distanceM: number; pointOnRoad: { e: number; n: number }; pointOnRoadWgs84: { lat: number; lon: number }; input: { e: number; n: number }; label: string | null };

export function formatStation(s: StationLike): string {
  const where = s.label ?? `točka E ${s.input.e}, N ${s.input.n}`;
  return [
    `## Stacionaža: ${where}`,
    "",
    `- **Cesta:** ${s.kategorija} ${s.cesta}, odsek ${s.odsek} ${v(s.ime)}`,
    `- **Stacionaža:** km ${km(s.stacM)} (${s.stacM} m od začetka odseka; pododsek ZAPST ${s.zapst})`,
    `- **Oddaljenost od osi ceste:** ${s.distanceM} m`,
    `- **Točka na osi (D96/TM):** ${coordD96(s.pointOnRoad)}`,
    `- **Točka na osi (WGS84):** ${coordWgs(s.pointOnRoadWgs84)}`,
    `- **Za dopis:** »${s.kategorija} ${s.cesta}, odsek ${s.odsek} ${v(s.ime)}, km ${km(s.stacM)}«`,
    "",
    NOTE_ROADS,
  ].join("\n");
}

type RoadPointLike = { kategorija: string; cesta: string; odsek: string; ime: string | null; stacM: number; e: number; n: number; wgs84: { lat: number; lon: number }; subsegment: { zapst: number; stacZac: number; stacKon: number; pododsekIme: string | null } };

export function formatRoadPoint(p: RoadPointLike): string {
  return [
    `## Točka na cesti ${p.kategorija} ${p.cesta}/${p.odsek} pri km ${km(p.stacM)}`,
    "",
    `- **Odsek:** ${p.odsek} ${v(p.ime)}`,
    `- **Točka (D96/TM):** E ${p.e}, N ${p.n}`,
    `- **Točka (WGS84):** ${coordWgs(p.wgs84)}`,
    `- **Pododsek:** ZAPST ${p.subsegment.zapst}, stacionaža ${p.subsegment.stacZac}–${p.subsegment.stacKon} m${p.subsegment.pododsekIme ? ` (${p.subsegment.pododsekIme})` : ""}`,
    "",
    NOTE_ROADS,
  ].join("\n");
}

type SectionLike = { kategorija: string; cesta: string; odsek: string; ime: string | null; dolzinaM: number | null; dolzinaGrfM: number | null; stacMinM: number; stacMaxM: number; subsegments: { zapst: number; stacZac: number; stacKon: number; pododsekIme: string | null; path: number[][] }[] };

export function formatRoadSections(list: SectionLike[], title: string): string {
  if (list.length === 0) return `${title}\n\nNi zadetkov.\n\n${NOTE_ROADS}`;
  const parts = list.map((s) => {
    const rows = s.subsegments.map((x) => `| ${x.zapst} | ${x.stacZac} | ${x.stacKon} | ${Math.round(x.stacKon - x.stacZac)} | ${x.path.length} | ${v(x.pododsekIme)} |`).join("\n");
    return [
      `### ${s.kategorija} ${s.cesta}, odsek ${s.odsek} ${v(s.ime)}`,
      "",
      `- **Dolžina odseka (DOLZ_ODS):** ${v(s.dolzinaM)} m; grafična (DOLZ_GRF): ${v(s.dolzinaGrfM)} m; stacionaža ${s.stacMinM}–${s.stacMaxM} m (km ${km(s.stacMinM)}–${km(s.stacMaxM)})`,
      `- **Pododseki:** ${s.subsegments.length}`,
      "",
      "| ZAPST | STAC_ZAC (m) | STAC_KON (m) | dolžina (m) | točk | pododsek |",
      "|---|---|---|---|---|---|",
      rows,
    ].join("\n");
  });
  return `${title}\n\n${parts.join("\n\n")}\n\n${NOTE_ROADS}`;
}

type TrafficLike = { cesta: string; odsek: string; rows: { label: string; layerId: number; odsekIme: string | null; stm: number | null; imeStm: string | null; pldp: number | null; mo: number | null; oa: number | null; bus: number | null; lt: number | null; st: number | null; tt: number | null; tp: number | null; tpp: number | null }[]; trend: string };

export function formatTraffic(t: TrafficLike): string {
  const ime = t.rows[0]?.odsekIme?.replace(new RegExp(`^${t.odsek}\\s*`), "").trim();
  const head = `## Štetje prometa (PLDP) – cesta ${t.cesta}, odsek ${t.odsek}${ime ? ` ${ime}` : ""}`;
  if (t.rows.length === 0) return `${head}\n\nNi podatkov.\n\n${NOTE_ROADS}`;
  const i = (x: number | null) => (x === null ? DASH : String(Math.round(x)));
  const stm = t.rows.find((r) => r.imeStm);
  const rows = t.rows.map((r) => `| ${r.label} | ${i(r.pldp)} | ${i(r.mo)} | ${i(r.oa)} | ${i(r.bus)} | ${i(r.lt)} | ${i(r.st)} | ${i(r.tt)} | ${i(r.tp)} | ${i(r.tpp)} | ${r.layerId} |`).join("\n");
  return [
    head,
    "",
    `- **Števno mesto:** ${stm ? `${v(stm.stm)} ${v(stm.imeStm)}` : DASH}`,
    `- **Trend:** ${t.trend}`,
    "",
    "| Leto | PLDP | MO | OA | BUS | LT | ST | TT | TP | TPP | sloj |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    rows,
    "",
    "_PLDP = povprečni letni dnevni promet (vozil/dan); MO motorji, OA osebna vozila, BUS avtobusi, LT lahki tovornjaki, ST srednji, TT težki, TP s prikolico, TPP vlačilci._",
    "",
    NOTE_ROADS,
  ].join("\n");
}

type RoadsNearLike = { center: { e: number; n: number }; radiusM: number; label: string | null; items: { sifVrste: number | null; kategorijaKoda: number | null; kategorija: string; stevilka: string | null; ime: string | null; upravljavecMaticna: string | null; upravljavec: string | null; stacZacM: number | null; ccKlas: number | null; idUpr: string | null; lengthInWindowM: number }[] };

export function formatRoadsNear(r: RoadsNearLike, verified: Set<number>): string {
  const where = r.label ?? `točka E ${r.center.e}, N ${r.center.n}`;
  const head = `## Ceste v polmeru ${r.radiusM} m: ${where}`;
  if (r.items.length === 0) return `${head}\n\nNi zadetkov v GJI (CESTE_L).\n\n${NOTE_ROADS}`;
  const rows = r.items
    .map((x) => `| ${x.kategorija}${x.kategorijaKoda !== null && !verified.has(x.kategorijaKoda) ? " *" : ""}${x.sifVrste !== null && x.sifVrste !== 1101 ? ` (objekt, SIF_VRSTE ${x.sifVrste})` : ""} | ${v(x.stevilka)} | ${v(x.ime)} | ${x.upravljavec ?? (x.upravljavecMaticna ? `MŠ ${x.upravljavecMaticna}` : DASH)} | ${x.stacZacM !== null ? `${x.stacZacM} m` : DASH} | ${Math.round(x.lengthInWindowM)} | ${v(x.idUpr)} |`)
    .join("\n");
  const unverified = r.items.some((x) => x.kategorijaKoda !== null && !verified.has(x.kategorijaKoda));
  return [
    head,
    "",
    "| Kategorija | Št. ceste/odseka | Ime | Upravljavec | STAC zač. | m v oknu | ID_UPR |",
    "|---|---|---|---|---|---|---|",
    rows,
    "",
    `_Vir: GURS zbirni kataster GJI (SI.GURS.KGI:CESTE_L, GetFeatureInfo; brez WFS). »m v oknu« = dolžina znotraj kvadrata ±${r.radiusM} m. SIF_VRSTE 1101 = os ceste; druge vrste (npr. 1102) so objekti na cesti.${unverified ? " Kode kategorij z * niso preverjene v šifrantu GJI." : ""}_`,
    "",
    NOTE_ROADS,
  ].join("\n");
}

// ------------------------------------------------------------------ zamaknjeno križišče

type JunctionLike = {
  input: { e: number; n: number };
  label: string | null;
  radiusM: number;
  node: { e: number; n: number };
  singleNode: boolean;
  mainLabel: string;
  main: { kategorija: string; stevilka: string | null; ime: string | null; upravljavec: string | null; upravljavecMaticna: string | null; ids: string[] };
  sides: { kategorija: string; stevilka: string | null; ime: string | null; upravljavec: string | null; upravljavecMaticna: string | null; ids: string[]; fit: { intersection: { e: number; n: number }; angleDeg: number; side: string; samples: number; rmsM: number } }[];
  sideLabels: string[];
  pair: [number, number];
  offsetM: number;
  offsetMinM: number;
  offsetMaxM: number;
  euclidM: number;
  bands: { band: [number, number]; offsetM: number | null }[];
  station: { kategorija: string; cesta: string; odsek: string; ime: string | null; nodeKm: number; intersectionsKm: number[] } | null;
  gjiStacNodeM: number | null;
  warnings: string[];
  note: string;
};

export function formatJunction(j: JunctionLike): string {
  const where = j.label ?? `točka E ${j.input.e}, N ${j.input.n}`;
  const kmTxt = (k: number) => k.toFixed(3).replace(".", ",");
  const rows = j.sides
    .map((s, i) => {
      const k = j.station && j.pair.includes(i) ? `km ${kmTxt(j.station.intersectionsKm[j.pair.indexOf(i)]!)}` : DASH;
      return `| ${j.sideLabels[i]} | ${s.upravljavec ?? (s.upravljavecMaticna ? `MŠ ${s.upravljavecMaticna}` : DASH)} | ${s.fit.side} | ${s.fit.angleDeg}° | E ${s.fit.intersection.e}, N ${s.fit.intersection.n} | ${k} | ${s.ids.join(", ")} |`;
    })
    .join("\n");
  const a = Math.round(j.offsetMinM), b = Math.round(j.offsetMaxM);
  return [
    `## Zamaknjeno križišče: ${where}`,
    "",
    `- **Zamik vzdolž glavne osi:** ≈ ${a === b ? a : `${a}–${b}`} m (pas 12–45 m: ${j.offsetM} m; ${j.bands.slice(1).map((x) => `pas ${x.band.join("–")} m: ${x.offsetM ?? DASH} m`).join(", ")}); zračna razdalja presečišč ${j.euclidM} m`,
    `- **Glavna cesta:** ${j.mainLabel} – ${j.main.kategorija}, ${v(j.main.ime)}, ${j.main.upravljavec ?? DASH} (GJI ID ${j.main.ids.join(", ")})`,
    `- **Vozlišče GJI:** E ${j.node.e}, N ${j.node.n}${j.singleNode ? " – GJI je obe stranski cesti priključil v **isto točko** (generalizacija)" : ""}`,
    j.station
      ? `- **Stacionaža (ARSO 63, DRSI):** ${j.station.kategorija} ${j.station.cesta}, odsek ${j.station.odsek} ${v(j.station.ime)}, vozlišče km ${kmTxt(j.station.nodeKm)}${j.gjiStacNodeM !== null ? ` (GJI ATR3: ${j.gjiStacNodeM} m)` : ""}`
      : `- **Stacionaža:** ${j.gjiStacNodeM !== null ? `GJI ATR3 ${j.gjiStacNodeM} m` : "glavna cesta ni državna"}`,
    "",
    "| Stranska cesta | Upravljavec | Stran (smer stacionaže) | Kot na os | Presečišče premice z osjo (EPSG:3794) | Stacionaža | GJI ID |",
    "|---|---|---|---|---|---|---|",
    rows,
    "",
    "**Metoda:** osi iz GJI (GURS, SI.GURS.KGI:CESTE_L, GetFeatureInfo). Za vsako stransko cesto je premica prilagojena (PCA) delu osi 12–45 m od vozlišča (vzorci na 0,5 m), " +
      "presečišče premice z glavno osjo (±40 m) je projicirano na glavno os; zamik = razdalja med presečiščema vzdolž osi. Občutljivost: pasova 8–30 m in 20–60 m.",
    ...j.warnings.map((w) => `- _Opozorilo: ${w}_`),
    "",
    `**Pozor:** ${j.note}`,
    "",
    NOTE_ROADS,
  ].join("\n");
}

// ------------------------------------------------------------------ javni lastniki in upravljavci

type PublicOwnerLike = { naziv: string; cls: string; opomba?: string };
type PublicManagerLike = { naziv: string; short: string; status: string | null; upravniAkt: string | null; datumVpisa: string | null };
type PublicParcelLike = { eid: string; stParcele: string; povrsina: number | null; cls: string; owners: PublicOwnerLike[]; managers: PublicManagerLike[] };
type PublicResultLike = {
  koId: number;
  koNaziv: string;
  filters: { owner: string[]; manager: string[]; classes: string[] | null; includeManagers: boolean };
  matchedOwners: string[];
  matchedManagers: string[];
  parcels: number;
  areaM2: number;
  byClass: { cls: string; label: string; parcels: number; areaM2: number }[];
  byOwner: { naziv: string; cls: string; opomba?: string; parcels: number; areaM2: number }[];
  byManager: { short: string; naziv: string; parcels: number; areaM2: number; statuses: Record<string, number> }[];
  total: number;
  offset: number;
  count: number;
  hasMore: boolean;
  items?: PublicParcelLike[];
  buildingParts: { count: number; byOwner: { naziv: string; parts: number }[] };
  queriedAt: string;
};

function ha(m2: number): string {
  return (m2 / 10_000).toLocaleString("sl-SI", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Noga: le pravne osebe in upravljavci, vir in datum poizvedbe. */
export function publicFooter(queriedAt: string): string {
  return (
    "_Prikazane so le pravne osebe in upravljavci (javni del katastra); fizične osebe niso prikazane. " +
    `Vir: GURS, javni vpogled, sloja LASTNISTVO_PRAVNIH_OSEB in PARCELE_UPRAVLJAVCI, https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs, ${queriedAt.slice(0, 10)}._`
  );
}

const TOP_OWNERS = 3;

/** Zbirnik po razredih, upravljavcih in (po želji) seznam parcel. */
export function formatPublic(r: PublicResultLike, opts: { list?: boolean } = {}): string {
  const f = r.filters;
  const what = [
    f.owner.length ? `lastnik »${f.owner.join("«, »")}«` : null,
    f.manager.length ? `upravljavec »${f.manager.join("«, »")}«` : null,
    f.classes?.length ? `razredi ${f.classes.join(", ")}` : null,
  ].filter(Boolean).join("; ");
  const out = [`## Javni lastniki in upravljavci, k. o. ${r.koId} ${r.koNaziv}${what ? ` (${what})` : ""}`, ""];
  out.push(`**Parcel:** ${r.parcels}, skupaj ${ha(r.areaM2)} ha (površina celih parcel, ne glede na solastniški delež).`);
  if (r.matchedOwners.length) out.push(`**Ujemajoči lastniki:** ${r.matchedOwners.join("; ")}`);
  else if (f.owner.length) out.push("**Ujemajoči lastniki:** ni zadetkov");
  if (r.matchedManagers.length) out.push(`**Ujemajoči upravljavci:** ${r.matchedManagers.join("; ")}`);
  else if (f.manager.length) out.push("**Ujemajoči upravljavci:** ni zadetkov");
  out.push("", "### Po razredu lastnika", "", "| Razred | Parcel | Površina (ha) | Največji lastniki |", "|---|---:|---:|---|");
  for (const c of r.byClass) {
    const top = r.byOwner.filter((o) => o.cls === c.cls).slice(0, TOP_OWNERS).map((o) => `${o.naziv}${o.opomba ? ` (${o.opomba})` : ""} (${o.parcels})`);
    out.push(`| ${c.label} | ${c.parcels} | ${ha(c.areaM2)} | ${top.join("; ") || DASH} |`);
  }
  if (r.byOwner.length) {
    out.push("", "### Po lastniku", "", "| Lastnik | Razred | Parcel | Površina (ha) |", "|---|---|---:|---:|");
    for (const o of r.byOwner) out.push(`| ${o.naziv}${o.opomba ? ` (${o.opomba})` : ""} | ${o.cls} | ${o.parcels} | ${ha(o.areaM2)} |`);
  }
  if (r.byManager.length) {
    out.push("", "### Upravljavci", "", "| Upravljavec | Polni naziv | Status | Parcel | Površina (ha) |", "|---|---|---|---:|---:|");
    for (const m of r.byManager) {
      const st = Object.entries(m.statuses).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
      out.push(`| ${m.short} | ${m.naziv} | ${st} | ${m.parcels} | ${ha(m.areaM2)} |`);
    }
  }
  if (r.buildingParts.count) {
    const top = r.buildingParts.byOwner.slice(0, 5).map((b) => `${b.naziv} (${b.parts})`).join("; ");
    out.push("", `**Deli stavb v lasti pravnih oseb:** ${r.buildingParts.count} (${top}).`);
  }
  if (opts.list && r.items) {
    out.push("", `### Seznam parcel (${r.offset + 1}–${r.offset + r.count} od ${r.total})`, "", "| Št. parcele | Površina | Lastnik(i) | Razred | Upravljavec(i) |", "|---|---:|---|---|---|");
    for (const p of r.items) {
      const owners = p.owners.map((o) => `${o.naziv}${o.opomba ? ` (${o.opomba})` : ""}`).join("; ") || DASH;
      const mgrs = p.managers.map((m) => `${m.short} (${[m.status, m.upravniAkt, m.datumVpisa].filter(Boolean).join(", ")})`).join("; ") || DASH;
      out.push(`| ${p.stParcele} | ${m2(p.povrsina)} | ${owners} | ${p.cls} | ${mgrs} |`);
    }
    if (r.hasMore) out.push("", `_Še ${r.total - r.offset - r.count} parcel – uporabi offset ${r.offset + r.count}._`);
  }
  out.push("", publicFooter(r.queriedAt));
  return out.join("\n");
}

/** Povzetek slike javnih lastnikov (števila v legendi in metapodatkih). */
export function formatPublicMap(m: {
  bbox: number[];
  width: number;
  height: number;
  scaleMPerPx: number;
  layers: string[];
  counts: { cls: string; parcels: number; areaM2: number }[];
  managerCounts: { query: string; label: string; parcels: number; color: string }[];
  kos: { koId: number; naziv: string }[];
}): string {
  const lines = [formatMap(m).replace("## Slika karte", `## Slika: javni lastniki${m.managerCounts.length ? " in upravljavci" : ""}, k. o. ${m.kos.map((k) => `${k.koId} ${k.naziv}`).join(", ")}`), ""];
  lines.push("| Razred / upravljavec | Parcel | Površina (ha) |", "|---|---:|---:|");
  for (const c of m.counts) lines.push(`| ${c.cls} | ${c.parcels} | ${ha(c.areaM2)} |`);
  for (const g of m.managerCounts) lines.push(`| upravljavec ${g.label} (»${g.query}«, obroba ${g.color}) | ${g.parcels} | ${DASH} |`);
  lines.push("", publicFooter(new Date().toLocaleDateString("sv-SE")));
  return lines.join("\n");
}

// ------------------------------------------------------------------ vsi servisi ARSO

export const NOTE_ARSO_ALL = "_Vir: ARSO ArcGIS REST (gis.arso.gov.si/arcgis/rest/services); koordinate EPSG:3794; podatki so informativni._";

type ServiceLike = { name: string; folder: string | null; type: string; url: string };

export function formatArsoServices(list: ServiceLike[], o: { folder?: string; query?: string } = {}): string {
  const what = [o.folder !== undefined ? `mapa »${o.folder || "/"}«` : null, o.query ? `iskanje »${o.query}«` : null].filter(Boolean).join(", ");
  const head = `## Servisi ARSO${what ? ` (${what})` : ""}: ${list.length}`;
  if (!list.length) return `${head}\n\nNi zadetkov.\n\n${NOTE_ARSO_ALL}`;
  const rows = list.map((s) => `| ${s.name} | ${s.type} | ${v(s.folder)} |`).join("\n");
  return `${head}\n\n| Servis | Tip | Mapa |\n|---|---|---|\n${rows}\n\n${NOTE_ARSO_ALL}`;
}

type ServiceInfoLike = {
  path: string; type: string; url: string; title: string | null; description: string | null; wkid: number | null; extent: number[] | null;
  capabilities: string | null; maxRecordCount: number | null; warnings: string[];
  layers: { id: number; name: string; type: string | null; parentLayerId: number | null; subLayerIds: number[]; geometryType: string | null; minScale: number | null; maxScale: number | null }[];
};

export function formatArsoServiceInfo(s: ServiceInfoLike, legend?: { layerId: number; layerName: string; labels: string[] }[] | null): string {
  const scale = (l: { minScale: number | null; maxScale: number | null }) => (l.minScale || l.maxScale ? `1:${v(l.maxScale || "∞")}–1:${v(l.minScale || "∞")}` : DASH);
  const rows = s.layers.map((l) => `| ${l.id} | ${l.name.replace(/\|/g, "\\|")} | ${v(l.type)} | ${v(l.geometryType?.replace(/^esriGeometry/, ""))} | ${l.parentLayerId ?? DASH} | ${l.subLayerIds.join(",") || DASH} | ${scale(l)} |`);
  return [
    `## Servis ARSO: ${s.path} (${s.type})`,
    "",
    `- **URL:** ${s.url}`,
    `- **Naslov:** ${v(s.title)}${s.description ? ` – ${s.description.slice(0, 200)}` : ""}`,
    `- **SR:** ${v(s.wkid)}${s.wkid === 3912 ? " (D48/GK; orodje pošlje sr/inSR/outSR=3794)" : ""}; **obseg:** ${s.extent ? s.extent.map((x) => Math.round(x)).join(", ") : DASH}`,
    `- **Zmožnosti:** ${v(s.capabilities)}; **največ zapisov:** ${v(s.maxRecordCount)}`,
    ...(s.warnings.length ? [`- **Opozorila:** ${s.warnings.join("; ")}`] : []),
    "",
    s.layers.length ? `| ID | Sloj | Tip | Geometrija | Starš | Podsloji | Merilo |\n|---|---|---|---|---|---|---|\n${rows.join("\n")}` : "Servis nima slojev (npr. ImageServer).",
    ...(legend?.length ? ["", "### Legenda", ...legend.map((l) => `- **${l.layerId} ${l.layerName}:** ${l.labels.join(", ") || DASH}`)] : []),
    "",
    NOTE_ARSO_ALL,
  ].join("\n");
}

export function formatArsoLayerDetails(d: { path: string; id: number; name: string; type: string | null; geometryType: string | null; fields: { name: string; type: string; alias: string }[]; wkid: number | null }): string {
  const rows = d.fields.map((f) => `| ${f.name} | ${f.type} | ${f.alias !== f.name ? f.alias : ""} |`).join("\n");
  return [
    `## Sloj ${d.id} ${d.name} (${d.path})`,
    "",
    `- **Tip:** ${v(d.type)}; **geometrija:** ${v(d.geometryType)}; **SR:** ${v(d.wkid)}`,
    "",
    d.fields.length ? `| Polje | Tip | Vzdevek |\n|---|---|---|\n${rows}` : "Sloj nima polj (skupinski sloj).",
    "",
    NOTE_ARSO_ALL,
  ].join("\n");
}

export function formatArsoAnyIdentify(hits: { layerId: number; layerName: string; attributes: Record<string, string> }[], title: string): string {
  if (!hits.length) return `${title}\n\nNoben sloj ne vsebuje te lokacije.\n\n${NOTE_ARSO_ALL}`;
  const lines = hits.map((h) => `- **${h.layerId} ${h.layerName}**: ${attrLine({ ...h, group: "" })}`);
  return `${title}\n\n${lines.join("\n")}\n\n${NOTE_ARSO_ALL}`;
}

export function formatArsoAnyQuery(r: { path: string; layerId: number; fields: { name: string }[]; count: number; exceededLimit: boolean; features: Record<string, unknown>[] }, countOnly = false): string {
  if (countOnly) return `## ${r.path} sloj ${r.layerId}: ${r.count} zapisov (samo število)\n\n${NOTE_ARSO_ALL}`;
  return formatArsoQuery({ ...r, layerName: r.path }).replace(NOTE_ARSO, NOTE_ARSO_ALL);
}

// ------------------------------------------------------------------ VVO

type VvoLike = {
  target: { label: string; kind: string; bbox: number[] };
  status: string;
  source: { label: string; service: string } | null;
  zones: { nivo: string; layerId: number; ime: string | null; vvoId: string | null; rezim: string | null; kategorija: string | null; obmTip: string | null; opombe: string | null; oznaka?: string | null; datumZac?: string | null; presekM2: number | null; presekDelez: number | null }[];
  attempts: { step: number; service: string; layerId: number | null; what: string; ok: boolean; error: string | null; url: string | null; ms: number }[];
  candidates: { service: string; layerId: number; name: string }[];
  indicator: { aglomeracija: string; vvo: boolean }[] | null;
  legend: Record<string, string[]>;
  officialSources: string[];
  note: string;
};

export function formatVvo(r: VvoLike, image?: { out?: string; vvoLayer: boolean } | null): string {
  const statusTxt = r.status === "najdeno" ? "VVO najdena" : r.status === "ni_vvo" ? "cilj ne seka nobenega VVO" : "VVO NISO dosegljiva prek javnih servisov";
  const zones = r.zones.length
    ? [
        "| Nivo | Ime VVO | ID | Režim | Oznaka | DAT_ZAC | Presek |",
        "|---|---|---|---|---|---|---|",
        ...r.zones.map((z) => `| ${z.nivo} | ${v(z.ime)} | ${v(z.vvoId)} | ${v(z.rezim ?? z.kategorija)} | ${v(z.oznaka)} | ${v(z.datumZac)} | ${z.presekM2 !== null ? `${m2(z.presekM2)} (${Math.round((z.presekDelez ?? 0) * 1000) / 10} %)` : DASH} |`),
      ].join("\n")
    : r.status === "ni_dosegljivo"
      ? "Con ni mogoče določiti (servisi ne odgovarjajo). Orodje con ne ugiba."
      : "Ni con.";
  const att = r.attempts.map((a) => `- [${a.ok ? "ok" : "napaka"}] korak ${a.step}: ${a.service}${a.layerId !== null ? ` / ${a.layerId}` : ""} – ${a.what} (${(a.ms / 1000).toFixed(1)} s)${a.error ? `: ${a.error}` : ""}`);
  const ind = r.indicator === null ? "ni podatka (Atlas okolja ni odgovoril)" : r.indicator.length ? r.indicator.map((i) => `aglomeracija ${i.aglomeracija}: VVO=${i.vvo ? "1" : "0"}`).join("; ") : "cilj ni v aglomeraciji";
  return [
    `## Vodovarstvena območja (VVO): ${r.target.label}`,
    "",
    `- **Stanje:** ${statusTxt}`,
    `- **Vir:** ${r.source ? `${r.source.label} (${r.source.service})` : "noben javni vir ni odgovoril"}`,
    `- **Obseg (EPSG:3794):** ${r.target.bbox.join(", ")}`,
    `- **Posreden pokazatelj (Atlas okolja, sloj 40):** ${ind}`,
    ...(image ? [`- **Slika:** ${image.out ?? "priložena"}${image.vvoLayer ? " (s slojem VVO)" : " (BREZ sloja VVO – servis ni odgovoril)"}`] : []),
    "",
    "### Cone",
    zones,
    "",
    `_${r.note}_`,
    "",
    "### Poskusi (vrstni red strategije)",
    ...att,
    ...(r.candidates.length ? ["", "### Kandidati iz kataloga", ...r.candidates.map((c) => `- ${c.service} / ${c.layerId} ${c.name}`)] : []),
    "",
    "### Razredi VVO (legenda ARSO)",
    ...Object.entries(r.legend).map(([k, l]) => `- **${k} nivo:** ${l.join(", ")}`),
    "",
    "### Uradni viri",
    ...r.officialSources.map((s) => `- ${s}`),
    "",
    "_Vir: DRSV GeoHub (geohub.gov.si/ags, DRSV/Varstvo_voda) in ARSO ArcGIS REST (gis.arso.gov.si); EPSG:3794; presek je ocena z vzorčenjem na mreži; podatki so informativni._",
  ].join("\n");
}

// ------------------------------------------------------------------ prečni profil ceste (LiDAR)

/** Prečni profil: tabela prerezov, povzetek, viri in natančnost. */
export function formatRoadProfile(r: import("./profile").ProfileResult): string {
  const f = (x: number | null, d = 2) => (x === null ? DASH : x.toFixed(d).replace(".", ","));
  const km = (k: number) => k.toFixed(3).replace(".", ",");
  const s0 = r.sections[0];
  const sides = s0 ? `levo = ${s0.sideLeft}, desno = ${s0.sideRight}` : "";
  const rows = r.sections.map((s) => {
    const e = s.edges;
    const fall = e.crossfallPct === null ? DASH : `${f(Math.abs(e.crossfallPct), 1)} % → ${e.crossfallPct >= 0 ? s.sideRight : s.sideLeft}`;
    const land = s.roadLand.left === null ? DASH : `${f(s.roadLand.left, 1)} / ${f(s.roadLand.right === null ? null : -s.roadLand.right, 1)}`;
    const spare = `${f(s.spareLeft, 1)} / ${f(s.spareRight, 1)}`;
    const occ = e.leftOccluded || e.rightOccluded ? "≥ " : "";
    return `| ${km(s.km)} | ${occ}${f(e.width)} | ${f(e.left, 1)} / ${f(e.right === null ? null : -e.right, 1)} | ${f(e.center, 1)} | ${f(e.flatWidth)} | ${fall} | ${f(e.dropLeft)} / ${f(e.dropRight)} | ${land} | ${f(s.roadLandWidth, 1)} | ${spare} | ${s.roadLand.parcels.join(", ") || DASH} | ${e.notes.join("; ") || DASH} |`;
  });
  const sm = r.summary;
  return [
    `## Prečni profil ${r.kategorija}-${r.cesta}, odsek ${r.odsek} ${v(r.ime)}`,
    "",
    `- **Prerezi:** ${sm.count} (${r.stepM ? `korak ${r.stepM} m` : "en prerez v točki"}), ±${r.halfWidthM} m pravokotno na os DRSI; ${sides}`,
    `- **Širina asfalta:** min ${f(sm.asphaltMin)} m, mediana ${f(sm.asphaltMedian)} m, max ${f(sm.asphaltMax)} m (v ${sm.measured} od ${sm.count} prerezov z vidnima robovoma); najožje pri km ${sm.narrowestKm === null ? DASH : km(sm.narrowestKm)}`,
    `- **Brez priključkov in ploščadi** (širina ≤ ${f(sm.wideLimit, 1)} m): ${sm.typicalCount ? `${f(sm.typicalMin)}–${f(sm.typicalMax)} m v ${sm.typicalCount} prerezih` : "ni takih prerezov"}`,
    `- **Cestno zemljišče (DRSI / javno dobro) v prerezu:** najmanj ${f(sm.roadLandMin, 1)} m${sm.roadLandMinKm === null ? "" : ` pri km ${km(sm.roadLandMinKm)}`}`,
    `- **Listi CLSS:** ${r.sheets.map((s) => `${s.name} (leto ${s.leto ?? DASH}; DMR ustvarjen ${s.dmrCreated ?? DASH})`).join(", ")}`,
    `- **Zahteva:** ${r.requirement}`,
    "",
    "| km | asfalt (m) | rob L / D od osi (m) | sredina asfalta (m) | ravnina (m) | prečni nagib | skok zunaj roba L / D (m) | cest. zemljišče L / D od osi (m) | cest. zemljišče (m) | rezerva L / D (m) | parcele cest. zemljišča | opombe |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    "**Metoda:** prerez vsakih 0,2 m, povprečje petih vzporednih črt (1 m vzdolž osi). Rob asfalta: NDVI iz POFI (NIR, R) pod pragom, svetlost (R+G)/2 blizu asfalta ob osi, " +
      "odstopanje od ravnine DMR ≤ 0,2 m in NDMP < 0,4 m; rob je začetek vsaj 0,8 m dolgega neasfaltnega niza (talne označbe se premostijo). " +
      "Ravnina: teren od roba navzven do 0,25 m od ravnine vozišča, naklon < 15 %, brez ovir. Rezerva = razdalja od roba asfalta do meje cestnega zemljišča.",
    "",
    `**Pozor:** ${r.note}`,
    "",
    "**Viri:**",
    ...r.sources.map((s) => `- ${s}`),
  ].join("\n");
}
