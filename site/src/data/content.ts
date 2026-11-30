// Vsebina strani. Orodja in opisi so iz ../../manifest.json in ../../README.md.
// Datoteke out-*.md so dejanski izpisi CLI z dne 9. 10. 2026. Skrajšane so le z izpuščanjem vrstic.
import type { ImageMetadata } from "astro";
import bledImg from "@/assets/primeri/bled-otok-kataster.png";
import vvoImg from "@/assets/primeri/vvo-ljubljansko-polje.png";
import cerknicaImg from "@/assets/primeri/cerknisko-jezero-narava.png";
import piranImg from "@/assets/primeri/piran-javni-lastniki.png";
import dofStaroImg from "@/assets/primeri/stozice-dof-1997_2000.png";
import dofNovoImg from "@/assets/primeri/stozice-dof-2022_2023_2024.png";
import outBled from "./out-bled.md?raw";
import outVrsic from "./out-vrsic.md?raw";
import outVvo from "./out-vvo.md?raw";
import outCerknica from "./out-cerknica.md?raw";
import outPiran from "./out-piran.md?raw";
import outDof from "./out-dof.md?raw";

export type Capability = {
	title: string;
	summary: string;
	tools: string[];
	layout: string;
	source: string;
};

export const capabilities: Capability[] = [
	{
		title: "Kataster nepremičnin GURS",
		summary:
			"Katastrske občine, parcele (površina, status, boniteta, geometrija), dejanska in namenska raba, posebni režimi, lastniki in upravljavci, naslovi, parcela na točki in surove WFS poizvedbe.",
		tools: [
			"eprostor_find_ko",
			"eprostor_parcel",
			"eprostor_parcel_land_use",
			"eprostor_parcel_owners",
			"eprostor_parcel_managers",
			"eprostor_parcel_at_point",
			"eprostor_address",
			"eprostor_list_parcels",
			"eprostor_wfs_query",
		],
		layout: "md:col-span-2 lg:row-span-2",
		source: "ipi.eprostor.gov.si",
	},
	{
		title: "Slika karte z viri",
		summary:
			"PNG iz ortofota DOF5 ali DTK50, katastra, rabe, slojev ARSO in narisanih opomb (črte, točke, poligoni, napisi). Vsaka slika ima v sebi vire, natančen klic in izračune.",
		tools: ["eprostor_map"],
		layout: "md:col-span-2",
		source: "WMS GURS + ARSO",
	},
	{
		title: "Državne ceste, km in promet",
		summary:
			"Vse javne ceste iz zbirnega katastra GJI, odseki DRSI s stacionažo, točka pri danem km, štetje prometa PLDP po letih 2008–2023 in prečni profil ceste iz LiDAR GURS 2025 (širina asfalta, prečni nagib, rezerva do meje cestnega zemljišča).",
		tools: [
			"eprostor_roads_near",
			"eprostor_road_station",
			"eprostor_road_point",
			"eprostor_road_sections",
			"eprostor_road_traffic",
			"eprostor_road_profile",
		],
		layout: "",
		source: "DRSI prek ARSO · GJI",
	},
	{
		title: "Zamaknjeno križišče",
		summary:
			"Zamik stranskih cest vzdolž glavne osi iz osi GJI: presečišča, koti, stacionaža in občutljivost; po želji slika s kotirno črto.",
		tools: ["eprostor_junction_offset"],
		layout: "",
		source: "GJI CESTE_L",
	},
	{
		title: "Javni lastniki in upravljavci",
		summary:
			"Za celo k. o.: država, občina, javno dobro, družbena lastnina, druge pravne osebe ter upravljavci (DRSI, SiDG, Sklad KZG …) s površinami in karto.",
		tools: ["eprostor_public_parcels", "eprostor_public_map"],
		layout: "",
		source: "GURS, javni del",
	},
	{
		title: "ARSO Atlas okolja in vode",
		summary:
			"Kateri sloji vsebujejo parcelo: vode, Natura 2000, zavarovana in nevarna območja. Preverjanje vode za parcelo s predlogom besedila dopisa.",
		tools: [
			"eprostor_arso_layers",
			"eprostor_arso_identify",
			"eprostor_arso_query",
			"eprostor_water_check",
		],
		layout: "",
		source: "gis.arso.gov.si",
	},
	{
		title: "Vsi servisi ARSO in DRSV GeoHub",
		summary:
			"Katalog vseh servisov, opis slojev in poizvedbe na poljubnem sloju: ortofoti po letih, lidar, DMR, kakovost voda.",
		tools: [
			"eprostor_arso_services",
			"eprostor_arso_describe",
			"eprostor_arso_any_identify",
			"eprostor_arso_any_query",
		],
		layout: "",
		source: "ArcGIS REST",
	},
	{
		title: "Vodovarstvena območja",
		summary:
			"VVO državnega in občinskega nivoja z režimom, oznako in presekom za parcelo, k. o. ali točko. Cone si nikoli ne izmisli: če vir ne odgovori, to jasno pove.",
		tools: ["eprostor_vvo"],
		layout: "",
		source: "geohub.gov.si",
	},
];

// bbox is [minE, minN, maxE, maxN] in EPSG:3794, read from the PNG metadata.
type Shot = { src: ImageMetadata; alt: string; caption: string; bbox: [number, number, number, number] };

export type Case = {
	id: string;
	question: string;
	tools: string[];
	lead: string;
	image?: Shot;
	image2?: Shot;
	output?: { label: string; text: string };
	variant: "split" | "split-reverse" | "wide-code" | "wide-image" | "pair";
};

export const cases: Case[] = [
	{
		id: "bled",
		question: "Čigava je stavba na Blejskem otoku z naslovom Otok 1 in kako velika je parcela pod njo?",
		tools: ["eprostor_address", "eprostor_parcel", "eprostor_parcel_owners", "eprostor_parcel_managers", "eprostor_map"],
		lead:
			"Od naslova do lastnika v štirih klicih: naslov vrne stavbo in parcelo pod njo, nato sledijo površina, lastnik in upravljavec. Lastnike pravne osebe pokaže javni servis GURS, fizične osebe ostanejo skrite.",
		image: {
			src: bledImg,
			bbox: [429842.02, 136062.03, 430110.77, 136335.46],
			alt: "Ortofoto Blejskega otoka s katastrskimi mejami in številkami parcel; parcela 1149 na južnem delu otoka je rdeče poudarjena.",
			caption:
				"slika 2191 1149: ortofoto DOF5 in kataster GURS, parcela samodejno poudarjena. Lastnik iz javnega vpogleda GURS (9. 10. 2026).",
		},
		output: { label: "naslov Bled 1 --ulica Otok · parcela · lastniki · upravljavci 2191 1149", text: outBled },
		variant: "split",
	},
	{
		id: "vrsic",
		question: "Koliko vozil na dan pelje po Ruski cesti čez Vršič in kako se je to spreminjalo?",
		tools: ["eprostor_road_sections", "eprostor_road_traffic"],
		lead:
			"Najprej odseki državne ceste 206 s stacionažo, nato štetje prometa DRSI po letih z razčlenitvijo po vrstah vozil. Trend v enem stavku, tabela za preverjanje.",
		output: { label: "odseki 206 · promet 206 1043", text: outVrsic },
		variant: "wide-code",
	},
	{
		id: "vvo",
		question: "Ali je naslov Vodovodna cesta 90 v Ljubljani na vodovarstvenem območju?",
		tools: ["eprostor_address", "eprostor_vvo", "eprostor_map"],
		lead:
			"Naslov da točko, orodje VVO poišče cone na DRSV GeoHub (državni in občinski nivo) in zapiše vsak poskus s časom. Cone si nikoli ne izmisli: če vir ne odgovori, to jasno pove.",
		image: {
			src: vvoImg,
			bbox: [456500, 100300, 466500, 107300],
			alt: "Ortofoto severnega dela Ljubljane s pobarvanimi vodovarstvenimi območji Ljubljanskega polja; rdeča točka z napisom označuje naslov Vodovodna cesta 90.",
			caption:
				"slika --arso-servis geohub:DRSV/Varstvo_voda:5361,5362: VVO po predpisu Vlade RS in po občinskih odlokih (DRSV GeoHub, 9. 10. 2026), obseg 10 × 7 km.",
		},
		output: { label: "vvo --tocka 461682 104083", text: outVvo },
		variant: "split-reverse",
	},
	{
		id: "cerknica",
		question: "Katera varstvena območja in vode veljajo sredi Cerkniškega jezera?",
		tools: ["eprostor_arso_identify", "eprostor_map"],
		lead:
			"Identify na Atlasu okolja ARSO za eno točko: vodna telesa, vodotoki, Natura 2000, naravne vrednote, zavarovano območje s cono in odlokom. Pristojna območna enota ZRSVN je izpisana ločeno, ker ni zavarovano območje.",
		image: {
			src: cerknicaImg,
			bbox: [444500, 64000, 457000, 73000],
			alt: "Ortofoto Cerkniškega polja s šrafiranimi conami Notranjskega regijskega parka in modrimi kategoriziranimi vodotoki, med njimi Stržen.",
			caption:
				"slika --arso 458,288: cone zavarovanih območij in kategorizirani vodotoki (ARSO Atlas okolja), obseg 12,5 × 9 km.",
		},
		output: { label: "arso --tocka 45.7600 14.3650 --set vode,narava", text: outCerknica },
		variant: "split",
	},
	{
		id: "piran",
		question: "Katera zemljišča v k. o. Piran so v javni lasti in kdo jih upravlja?",
		tools: ["eprostor_public_parcels", "eprostor_public_map"],
		lead:
			"Zbirnik za celo katastrsko občino in karta po razredih lastnikov. Orodje bere le sloja pravnih oseb in upravljavcev, zato fizične osebe nikoli niso prikazane.",
		image: {
			src: piranImg,
			bbox: [387500, 43850, 388800, 44650],
			alt: "Ortofoto starega Pirana s parcelami, pobarvanimi po razredu lastnika: občina zeleno, javno dobro vijolično (tudi Tartinijev trg), druge pravne osebe oranžno; legenda s števili parcel zgoraj levo.",
			caption: "javni-karta 2630 za izrez starega mestnega jedra: razredi lastnikov iz GURS LASTNISTVO_PRAVNIH_OSEB (9. 10. 2026).",
		},
		output: { label: "javni 2630", text: outPiran },
		variant: "split-reverse",
	},
	{
		id: "ortofoto",
		question: "Kako je bilo območje stadiona Stožice videti pred letom 2000?",
		tools: ["eprostor_arso_services", "eprostor_map"],
		lead:
			"Orodje pozna vse servise ARSO, tudi ortofote po letih od 1990 naprej. Isti obseg dvakrat: posnetek 1997–2000 in 2022–2024, oba s sedanjim katastrom, zato se vidi, kako se parcele ujemajo z novo pozidavo.",
		image: {
			src: dofStaroImg,
			bbox: [462400, 104350, 463500, 105050],
			alt: "Črno-beli ortofoto 1997–2000 pri Stožicah: na mestu današnjega športnega parka so industrijski objekti in odprte izkopne površine; čez je narisan sedanji kataster.",
			caption: "slika --arso-servis DOF_D96TM_1997_2000 --basemap none (ARSO).",
		},
		image2: {
			src: dofNovoImg,
			bbox: [462400, 104350, 463500, 105050],
			alt: "Barvni ortofoto 2022–2024 istega obsega: Športni park Stožice s stadionom in dvorano, sedanji kataster se ujema z novimi objekti.",
			caption: "slika --arso-servis DOF_D96TM_2022_2023_2024 --basemap none (ARSO).",
		},
		output: { label: "arso-servisi --isci dof", text: outDof },
		variant: "pair",
	},
];
