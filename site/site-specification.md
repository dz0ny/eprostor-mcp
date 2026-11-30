# Site Specification

## Configuration
- **Site Type**: General (enostranska stran za prenos in predstavitev orodja; ni SaaS)
- **Target Audience**: uporabniki Claude — občinski delavci, vaški odbori, novinarji, razvijalci
- **Primary Goal**: prenos `eprostor.mcpb` in namestitev; sekundarno prikaz zmožnosti na dejanskih primerih
- **Jezik**: slovenščina (`lang="sl"`)
- **Produkcijska domena**: še ni določena — `site` v `astro.config.mjs` ostaja `http://localhost:4321` (posodobi pred objavo)

## Design Read
»Enostranska namestitvena in predstavitvena stran za MCP strežnik javnih prostorskih podatkov Slovenije, za uporabnike Claude (občinski delavci, vaški odbori, novinarji, razvijalci), natančen kartografski občutek, technology + minimalist.«

## Design Direction
- **Direction**: »Katastrska pola« (svetla) — stran izgleda kot natisnjen katastrski/geodetski list: topel papir, modrozeleno črnilo, tanka mreža katastrskih linij kot tekstura (CSS gradienti), prave karte iz orodja v uokvirjenih ploščah s koordinatami.
- **Base Language**: Technology + Minimalist
- **Dials**: VARIANCE 6 · MOTION 4 · DENSITY 5 (tehnično orodje, a za netehnično občinstvo; jasnost pred efekti)
- **Palette** (60/30/10, OKLCH, light; papir 85° · katastrska zelena 152° · cinober 36° · črnilo 205°):
  - dominantna `paper` oklch(0.972 0.014 85) #faf5eb (topla krema, nikoli čisto bela); plošče `paper-2` #f3ede1, `paper-3` #ebe4d4; `hairline` #c8ceb8
  - sekundarna `cadastre` oklch(0.46 0.09 152) #2b663e (oznake, imena orodij); `cadastre-dim` #60946e (samo mreža, z nizko prosojnostjo)
  - poudarek `vermilion` oklch(0.53 0.19 36) #c02d00 (CTA z belim besedilom, markerji, aktivno); hover `vermilion-deep` #a81c00
  - besedilo `ink` #082c30, `ink-muted` #385659, `ink-faint` #4f686b
  - rumena (#ffdd00) ostane le v kartah (os ceste), ni v vmesniku
- **Fonts** (Astro Fonts API, Google, `latin` + `latin-ext` za č š ž):
  - Display: Bricolage Grotesque 600/800
  - Body: Instrument Sans 400/500/600
  - Mono (oznake, ukazi, izpisi): JetBrains Mono 400/500
- **Radius**: 0.25rem (ostri robovi, tehnični jezik)
- **Signature patterns**: Asimetrični split hero (besedilo 5 / karta 7 — težka stran je vizual; razmerje 7/5 ohranjeno) s koordinatnimi oznakami in kotnimi markerji; Bento za zmožnosti (8 celic = 8 področij, kataster 2×2); zloženi primeri (vprašanje → orodje → dejanski izpis/slika) v štirih postavitvah (split, split-reverse, wide-code, pair; wide-image ostane na voljo); column list za vire in omejitve.
- **Motion recipes**: Orchestrated Entrance (hero, 4 stopnje 60–380 ms) + nežen Scroll Reveal (IntersectionObserver, `data-reveal`); vse za `prefers-reduced-motion: no-preference`, brez JS je vsebina vidna (`.js` razred).

## Kontrast (WCAG, izračunano v OKLCH → sRGB)
```
na paper #faf5eb / paper-2 #f3ede1 / paper-3 #ebe4d4
  ink          #082c30   13.71 / 12.77 / 11.73   ✓
  ink-muted    #385659    7.36 /  6.85 /  6.30   ✓
  ink-faint    #4f686b    5.46 /  5.08 /  4.67   ✓
  vermilion    #c02d00    5.33 /  4.96 /  4.56   ✓ (kot besedilo; na paper-3 tik nad mejo)
  cadastre     #2b663e    6.29 /  5.86 /  5.38   ✓
  cadastre-dim #60946e    3.24 /  3.02 /  2.77   ✗ SAMO dekorativno (mreža) — nikoli besedilo
  belo na vermilion (CTA)   5.77                  ✓   · belo na vermilion-deep 7.43 ✓
```
Stock Tailwind sivine (slate/gray) se ne uporabljajo za besedilo.

## Design Evolution
- **User customizations**:
  - 2026-10-09: smer, dials in pisave vnaprej odobril uporabnik; ločen krog odobritve predogleda ni bil potreben.
  - 2026-10-09: light theme on user request (dislikes black). Temna teal-črna podlaga in rumen CTA zamenjana s toplim papirjem, modrozelenim črnilom in cinobrovim CTA; mreža ostane, a nežnejša. Brand-designer ponovno pognan (OKLCH, kontrasti zgoraj). Dials nespremenjeni.
  - 2026-10-09: splošni primeri na zahtevo uporabnika (»ne ravno Babno Polje«). Šest primerov iz vse Slovenije (Blejski otok, Ruska cesta čez Vršič, VVO Ljubljansko polje, Cerkniško jezero, javni lastniki v Piranu, ortofoto Stožic 1997–2000 proti 2022–2024), vse slike izdelane z orodjem in shranjene v `src/assets/primeri/`; hero je ortofoto s katastrom Prešernovega trga in Tromostovja. Varianta `pair` ima zdaj dva enaka stolpca (6/6) za primerjavo let. Babno Polje ostane le v nogi (kje je orodje nastalo). Stare slike `src/assets/karte/` odstranjene.
- **Current style**: Svetla, topla papirnata pola s tanko dvojno katastrsko mrežo (160 px / 32 px) in poševnimi »parcelnimi« črtami v heroju. En sam cinobrov poudarek za CTA, kotne markerje in aktivna stanja; zelena za oznake in imena orodij. Temni ortofoti stojijo v uokvirjenih papirnatih ploščah s tanko obrobo in koordinatami obsega (EPSG:3794). Izpisi CLI so v svetlih (paper-2) mono blokih z barvanjem po vlogi vrstice; ni velikih temnih površin. Gumbi ostri (radius 2–4 px), hover 150 ms.
