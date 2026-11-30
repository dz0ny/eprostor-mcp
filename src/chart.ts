// Preprosto risanje grafov v PNG v čistem TS (pngjs).
// Pisava je bitna 5 × 7 (ASCII in č, š, ž, Č, Š, Ž, °, ±, ≈). Ni odvisnosti od sistemskih pisav.
// Barve so niz #rrggbb. Koordinate so v pikslih, izhodišče je zgoraj levo.
import { PNG } from "pngjs";

/** Pisava 5 × 8 po stolpcih (bit 0 = zgoraj), znaki 0x20–0x7E. */
const FONT =
  "0000000000" + "00005f0000" + "0007000700" + "147f147f14" + "242a7f2a12" + "2313086462" + "3649562050" + "0008070300" +
  "001c224100" + "0041221c00" + "2a1c7f1c2a" + "08083e0808" + "0080703000" + "0808080808" + "0000606000" + "2010080402" +
  "3e5149453e" + "00427f4000" + "7249494946" + "2141494d33" + "1814127f10" + "2745454539" + "3c4a494931" + "4121110907" +
  "3649494936" + "464949291e" + "0000140000" + "0040340000" + "0008142241" + "1414141414" + "0041221408" + "0201590906" +
  "3e415d594e" + "7c1211127c" + "7f49494936" + "3e41414122" + "7f4141413e" + "7f49494941" + "7f09090901" + "3e41415173" +
  "7f0808087f" + "00417f4100" + "2040413f01" + "7f08142241" + "7f40404040" + "7f021c027f" + "7f0408107f" + "3e4141413e" +
  "7f09090906" + "3e4151215e" + "7f09192946" + "2649494932" + "03017f0103" + "3f4040403f" + "1f2040201f" + "3f4038403f" +
  "6314081463" + "0304780403" + "6159494d43" + "007f414141" + "0204081020" + "004141417f" + "0402010204" + "4040404040" +
  "0003070800" + "2054547840" + "7f28444438" + "3844444428" + "384444287f" + "3854545418" + "00087e0902" + "18a4a49c78" +
  "7f08040478" + "00447d4000" + "2040403d00" + "7f10284400" + "00417f4000" + "7c04780478" + "7c08040478" + "3844444438" +
  "fc18242418" + "18242418fc" + "7c08040408" + "4854545424" + "04043f4424" + "3c4040207c" + "1c2040201c" + "3c4030403c" +
  "4428102844" + "4c9090907c" + "4464544c44" + "0008364100" + "0000770000" + "0041360800" + "0201020402";

const EXTRA: Record<string, string> = {
  "°": "0006090906",
  "±": "44445f4444",
  "≥": "80a2948880",
  "≤": "808894a280",
  "≈": "2412244824",
  "–": "0808080808",
  "—": "0808080808",
  "×": "2214081422",
  "·": "0000180000",
  "→": "08082a1c08",
  "←": "081c2a0808",
  "…": "4000400040",
};
/** Znaki s strešico: osnovna črka in strešica nad njo. */
const CARON: Record<string, string> = { "č": "c", "š": "s", "ž": "z", "Č": "C", "Š": "S", "Ž": "Z", "ć": "c", "Ć": "C", "đ": "d", "Đ": "D" };

function glyph(ch: string): { cols: number[]; caron: boolean; acute: boolean } {
  const base = CARON[ch];
  const c = base ?? ch;
  let hex = EXTRA[c];
  if (!hex) {
    const code = c.charCodeAt(0);
    hex = code >= 0x20 && code <= 0x7e ? FONT.slice((code - 0x20) * 10, (code - 0x20) * 10 + 10) : FONT.slice(("?".charCodeAt(0) - 0x20) * 10, ("?".charCodeAt(0) - 0x20) * 10 + 10);
  }
  const cols = [0, 1, 2, 3, 4].map((i) => parseInt(hex!.slice(i * 2, i * 2 + 2), 16));
  return { cols, caron: base !== undefined && !"ćĆ".includes(ch) && !"đĐ".includes(ch), acute: "ćĆ".includes(ch) };
}

export type Rgb = [number, number, number];

export function hex(c: string): Rgb {
  const n = parseInt(c.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Platno za risanje. */
export class Canvas {
  readonly png: PNG;

  constructor(readonly width: number, readonly height: number, bg = "#ffffff") {
    this.png = new PNG({ width, height });
    const [r, g, b] = hex(bg);
    for (let i = 0; i < width * height * 4; i += 4) {
      this.png.data[i] = r; this.png.data[i + 1] = g; this.png.data[i + 2] = b; this.png.data[i + 3] = 255;
    }
  }

  /** Piksel z mešanjem (alfa 0–1). */
  dot(x: number, y: number, c: Rgb, a = 1): void {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4, d = this.png.data;
    d[i] = Math.round(d[i]! * (1 - a) + c[0] * a);
    d[i + 1] = Math.round(d[i + 1]! * (1 - a) + c[1] * a);
    d[i + 2] = Math.round(d[i + 2]! * (1 - a) + c[2] * a);
  }

  rect(x: number, y: number, w: number, h: number, color: string, a = 1): void {
    const c = hex(color);
    for (let j = Math.round(y); j < Math.round(y + h); j++) for (let i = Math.round(x); i < Math.round(x + w); i++) this.dot(i, j, c, a);
  }

  /** Daljica z debelino w; dash = [črta, presledek] v px. */
  line(x0: number, y0: number, x1: number, y1: number, color: string, w = 1, dash?: [number, number]): void {
    const c = hex(color);
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len * 2));
    const r = (w - 1) / 2;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (dash) {
        const d = (t * len) % (dash[0] + dash[1]);
        if (d > dash[0]) continue;
      }
      const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
      for (let j = -Math.ceil(r); j <= Math.ceil(r); j++) for (let i = -Math.ceil(r); i <= Math.ceil(r); i++) if (i * i + j * j <= r * r + 0.5) this.dot(x + i, y + j, c);
    }
  }

  circle(x: number, y: number, rad: number, color: string, a = 1): void {
    const c = hex(color);
    for (let j = -Math.ceil(rad); j <= Math.ceil(rad); j++) for (let i = -Math.ceil(rad); i <= Math.ceil(rad); i++) if (i * i + j * j <= rad * rad) this.dot(x + i, y + j, c, a);
  }

  /** Širina besedila v px pri merilu s. */
  static textWidth(s: string, scale = 2): number {
    return [...s].length * 6 * scale - scale;
  }

  /** Besedilo; y je zgornji rob vrstice (višina vrstice 10 × merilo). align: levo, sredina, desno. */
  text(s: string, x: number, y: number, color = "#000000", scale = 2, align: "left" | "center" | "right" = "left", halo?: string): void {
    const w = Canvas.textWidth(s, scale);
    let cx = align === "left" ? x : align === "center" ? x - w / 2 : x - w;
    cx = Math.round(cx);
    const draw = (ox: number, oy: number, col: Rgb) => {
      let px = cx + ox;
      for (const ch of s) {
        const g = glyph(ch);
        for (let i = 0; i < 5; i++) {
          let bits = g.cols[i]!;
          for (let b = 0; b < 8; b++) if (bits & (1 << b)) this.block(px + i * scale, y + oy + (b + 2) * scale, scale, col);
          // Strešica (v) ali ostrivec nad črko: vrstici 0–1.
          if (g.caron && (i === 1 || i === 3)) this.block(px + i * scale, y + oy, scale, col);
          if (g.caron && i === 2) this.block(px + i * scale, y + oy + scale, scale, col);
          if (g.acute && i === 3) this.block(px + i * scale, y + oy, scale, col);
          if (g.acute && i === 2) this.block(px + i * scale, y + oy + scale, scale, col);
          bits = 0;
        }
        px += 6 * scale;
      }
    };
    if (halo) {
      const h = hex(halo);
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) draw(dx * Math.max(1, scale / 2), dy * Math.max(1, scale / 2), h);
    }
    draw(0, 0, hex(color));
  }

  private block(x: number, y: number, s: number, c: Rgb): void {
    for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) this.dot(x + i, y + j, c);
  }

  toBuffer(): Buffer {
    return PNG.sync.write(this.png);
  }
}

/** Lepi koraki osi: 1, 2, 5 × 10^k. */
export function niceStep(range: number, target = 6): number {
  const raw = range / Math.max(1, target);
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** Število z decimalno vejico. */
export function fmtNum(x: number, d = 1): string {
  return x.toFixed(d).replace(".", ",").replace(/^-(0(,0+)?)$/, "$1");
}
