import { clamp01, clamp255 } from "./numbers";

// Compact CSS Color 4 named color table (lowercase name -> 6-digit hex).
const NAMED_COLOR_PAIRS =
  "aliceblue:f0f8ff|antiquewhite:faebd7|aqua:00ffff|aquamarine:7fffd4|azure:f0ffff|beige:f5f5dc|bisque:ffe4c4|black:000000|blanchedalmond:ffebcd|blue:0000ff|blueviolet:8a2be2|brown:a52a2a|burlywood:deb887|cadetblue:5f9ea0|chartreuse:7fff00|chocolate:d2691e|coral:ff7f50|cornflowerblue:6495ed|cornsilk:fff8dc|crimson:dc143c|cyan:00ffff|darkblue:00008b|darkcyan:008b8b|darkgoldenrod:b8860b|darkgray:a9a9a9|darkgreen:006400|darkgrey:a9a9a9|darkkhaki:bdb76b|darkmagenta:8b008b|darkolivegreen:556b2f|darkorange:ff8c00|darkorchid:9932cc|darkred:8b0000|darksalmon:e9967a|darkseagreen:8fbc8f|darkslateblue:483d8b|darkslategray:2f4f4f|darkslategrey:2f4f4f|darkturquoise:00ced1|darkviolet:9400d3|deeppink:ff1493|deepskyblue:00bfff|dimgray:696969|dimgrey:696969|dodgerblue:1e90ff|firebrick:b22222|floralwhite:fffaf0|forestgreen:228b22|fuchsia:ff00ff|gainsboro:dcdcdc|ghostwhite:f8f8ff|gold:ffd700|goldenrod:daa520|gray:808080|green:008000|greenyellow:adff2f|grey:808080|honeydew:f0fff0|hotpink:ff69b4|indianred:cd5c5c|indigo:4b0082|ivory:fffff0|khaki:f0e68c|lavender:e6e6fa|lavenderblush:fff0f5|lawngreen:7cfc00|lemonchiffon:fffacd|lightblue:add8e6|lightcoral:f08080|lightcyan:e0ffff|lightgoldenrodyellow:fafad2|lightgray:d3d3d3|lightgreen:90ee90|lightgrey:d3d3d3|lightpink:ffb6c1|lightsalmon:ffa07a|lightseagreen:20b2aa|lightskyblue:87cefa|lightslategray:778899|lightslategrey:778899|lightsteelblue:b0c4de|lightyellow:ffffe0|lime:00ff00|limegreen:32cd32|linen:faf0e6|magenta:ff00ff|maroon:800000|mediumaquamarine:66cdaa|mediumblue:0000cd|mediumorchid:ba55d3|mediumpurple:9370db|mediumseagreen:3cb371|mediumslateblue:7b68ee|mediumspringgreen:00fa9a|mediumturquoise:48d1cc|mediumvioletred:c71585|midnightblue:191970|mintcream:f5fffa|mistyrose:ffe4e1|moccasin:ffe4b5|navajowhite:ffdead|navy:000080|oldlace:fdf5e6|olive:808000|olivedrab:6b8e23|orange:ffa500|orangered:ff4500|orchid:da70d6|palegoldenrod:eee8aa|palegreen:98fb98|paleturquoise:afeeee|palevioletred:db7093|papayawhip:ffefd5|peachpuff:ffdab9|peru:cd853f|pink:ffc0cb|plum:dda0dd|powderblue:b0e0e6|purple:800080|rebeccapurple:663399|red:ff0000|rosybrown:bc8f8f|royalblue:4169e1|saddlebrown:8b4513|salmon:fa8072|sandybrown:f4a460|seagreen:2e8b57|seashell:fff5ee|sienna:a0522d|silver:c0c0c0|skyblue:87ceeb|slateblue:6a5acd|slategray:708090|slategrey:708090|snow:fffafa|springgreen:00ff7f|steelblue:4682b4|tan:d2b48c|teal:008080|thistle:d8bfd8|tomato:ff6347|turquoise:40e0d0|violet:ee82ee|wheat:f5deb3|white:ffffff|whitesmoke:f5f5f5|yellow:ffff00|yellowgreen:9acd32";

const NAMED_COLORS: Record<string, string> = Object.create(null);
for (const entry of NAMED_COLOR_PAIRS.split("|")) {
  const sep = entry.indexOf(":");
  if (sep !== -1) {
    NAMED_COLORS[entry.slice(0, sep)] = entry.slice(sep + 1);
  }
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseAlphaToken(raw: string): number | null {
  const token = raw.trim().toLowerCase();
  if (!token) return null;
  if (token === "none") return 0;
  if (token.endsWith("%")) {
    const pct = Number.parseFloat(token.slice(0, -1));
    return Number.isFinite(pct) ? clamp01(pct / 100) : null;
  }
  const num = Number.parseFloat(token);
  return Number.isFinite(num) ? clamp01(num) : null;
}

function parseRgbChannel(raw: string): number | null {
  const token = raw.trim().toLowerCase();
  if (!token) return null;
  if (token === "none") return 0;
  if (token.endsWith("%")) {
    const pct = Number.parseFloat(token.slice(0, -1));
    return Number.isFinite(pct) ? clamp255((pct / 100) * 255) : null;
  }
  const num = Number.parseFloat(token);
  return Number.isFinite(num) ? clamp255(num) : null;
}

function parseHexColor(hex: string): RgbaColor | null {
  const h = hex.toLowerCase();
  if (h.length === 3 || h.length === 4) {
    const r = Number.parseInt(h[0]! + h[0]!, 16);
    const g = Number.parseInt(h[1]! + h[1]!, 16);
    const b = Number.parseInt(h[2]! + h[2]!, 16);
    const a = h.length === 4 ? Number.parseInt(h[3]! + h[3]!, 16) / 255 : 1;
    if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
    return { r, g, b, a };
  }
  if (h.length === 6 || h.length === 8) {
    const r = Number.parseInt(h.slice(0, 2), 16);
    const g = Number.parseInt(h.slice(2, 4), 16);
    const b = Number.parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
    return { r, g, b, a };
  }
  return null;
}

function toSrgbChannel(linear: number): number {
  const abs = Math.abs(linear);
  const encoded = abs <= 0.0031308 ? abs * 12.92 : 1.055 * abs ** (1 / 2.4) - 0.055;
  return clamp255(Math.sign(linear) * encoded * 255);
}

function fromSrgbUnit(unit: number): number {
  const abs = Math.abs(unit);
  const linear = abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4;
  return Math.sign(unit) * linear;
}

/**
 * Color functions that browsers keep in computed styles: `oklch()`, `oklab()`, `lch()`, `lab()`
 * and `color(srgb | srgb-linear | display-p3 ...)` (`color-mix()` computes to one of these).
 * Out-of-gamut colors are clipped to sRGB. Other color spaces return `null` (unknown).
 */
function parseWideColor(value: string): RgbaColor | null {
  const match = /^(oklch|oklab|lch|lab|color)\(([^()]*)\)$/.exec(value);
  if (!match) return null;
  const fn = match[1] as string;
  const [channelPart = "", alphaPart] = (match[2] as string).split("/");
  const tokens = channelPart.trim().split(/\s+/);
  const space = fn === "color" ? tokens.shift() : fn;
  if (tokens.length !== 3) return null;
  const a = alphaPart === undefined ? 1 : parseAlphaToken(alphaPart);
  if (a === null) return null;

  /** `percentBase` is the value of `100%`. */
  const num = (index: number, percentBase: number): number => {
    const token = tokens[index] as string;
    if (token === "none") return 0;
    const parsed = Number.parseFloat(token);
    return token.endsWith("%") ? (parsed / 100) * percentBase : parsed;
  };
  const build = (r: number, g: number, b: number): RgbaColor | null =>
    [r, g, b].every(Number.isFinite)
      ? { r: toSrgbChannel(r), g: toSrgbChannel(g), b: toSrgbChannel(b), a }
      : null;

  if (fn === "color") {
    const [r, g, b] = [num(0, 1), num(1, 1), num(2, 1)];
    if (space === "srgb-linear") return build(r, g, b);
    const [lr, lg, lb] = [fromSrgbUnit(r), fromSrgbUnit(g), fromSrgbUnit(b)];
    if (space === "srgb") return build(lr, lg, lb);
    if (space !== "display-p3") return null;
    return build(
      1.2249401763 * lr - 0.2249401763 * lg,
      -0.0420569547 * lr + 1.0420569547 * lg,
      -0.0196375546 * lr - 0.0786360456 * lg + 1.0982736001 * lb,
    );
  }

  const isOk = fn.startsWith("ok");
  const lightness = num(0, isOk ? 1 : 100);
  let labA: number;
  let labB: number;
  if (fn.endsWith("lch")) {
    const chroma = num(1, isOk ? 0.4 : 150);
    const hue = (num(2, 360) * Math.PI) / 180;
    labA = chroma * Math.cos(hue);
    labB = chroma * Math.sin(hue);
  } else {
    labA = num(1, isOk ? 0.4 : 125);
    labB = num(2, isOk ? 0.4 : 125);
  }

  if (isOk) {
    const l = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
    const m = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
    const s = (lightness - 0.0894841775 * labA - 1.291485548 * labB) ** 3;
    return build(
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    );
  }

  // CIE Lab (D50) -> XYZ D50 -> linear sRGB
  const fy = (lightness + 16) / 116;
  const fInverse = (t: number): number =>
    t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27);
  const x = 0.9642956764 * fInverse(fy + labA / 500);
  const y = fInverse(fy);
  const z = 0.8251046025 * fInverse(fy - labB / 200);
  return build(
    3.134135957 * x - 1.6173863322 * y - 0.490661946 * z,
    -0.9787955029 * x + 1.9162545673 * y + 0.0334427312 * z,
    0.0719553799 * x - 0.2289768264 * y + 1.4053860583 * z,
  );
}

export function parseCssColor(raw: string | null | undefined): RgbaColor | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (value.startsWith("#")) return parseHexColor(value.slice(1));

  const namedHex = NAMED_COLORS[value];
  if (namedHex) return parseHexColor(namedHex);

  if ((value.startsWith("rgb(") || value.startsWith("rgba(")) && value.endsWith(")")) {
    const innerStart = value.indexOf("(") + 1;
    const inner = value.slice(innerStart, -1).trim();
    if (!inner) return null;

    let rgbPart = inner;
    let alphaPart: string | undefined;

    const slashIdx = inner.indexOf("/");
    if (slashIdx !== -1) {
      rgbPart = inner.slice(0, slashIdx).trim();
      alphaPart = inner.slice(slashIdx + 1).trim();
    }

    const tokens = rgbPart.includes(",")
      ? rgbPart
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : rgbPart.split(/\s+/).filter(Boolean);

    if (tokens.length < 3 || tokens.length > 4) return null;
    if (tokens.length === 4 && alphaPart !== undefined) return null;
    if (tokens.length === 4) alphaPart = tokens[3];

    const r = parseRgbChannel(tokens[0]!);
    const g = parseRgbChannel(tokens[1]!);
    const b = parseRgbChannel(tokens[2]!);
    const a = alphaPart !== undefined ? parseAlphaToken(alphaPart) : 1;
    if (r === null || g === null || b === null || a === null) return null;
    return { r, g, b, a };
  }

  return parseWideColor(value);
}

export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const outA = fg.a + bg.a * (1 - fg.a);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
    a: outA,
  };
}

function toHexByte(n: number): string {
  return Math.round(clamp255(n)).toString(16).padStart(2, "0");
}

export function rgbToHex(c: { r: number; g: number; b: number }): string {
  return `#${toHexByte(c.r)}${toHexByte(c.g)}${toHexByte(c.b)}`;
}

function toLinearChannel(channel: number): number {
  const s = clamp255(channel) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(c: { r: number; g: number; b: number }): number {
  return (
    0.2126 * toLinearChannel(c.r) + 0.7152 * toLinearChannel(c.g) + 0.0722 * toLinearChannel(c.b)
  );
}

export function contrastRatio(
  c1: { r: number; g: number; b: number },
  c2: { r: number; g: number; b: number },
): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function mixRgb(
  from: { r: number; g: number; b: number },
  to: { r: number; g: number; b: number },
  t: number,
): { r: number; g: number; b: number } {
  return {
    r: Math.round(from.r + (to.r - from.r) * t),
    g: Math.round(from.g + (to.g - from.g) * t),
    b: Math.round(from.b + (to.b - from.b) * t),
  };
}

/** Contrast that a candidate `color` value reaches once rendered (after opacity and layers). */
type ContrastOf = (candidate: { r: number; g: number; b: number }) => number;

function searchCompliantMix(
  fg: { r: number; g: number; b: number },
  target: { r: number; g: number; b: number },
  contrastOf: ContrastOf,
  requiredRatio: number,
): { t: number; hex: string } | null {
  if (contrastOf(target) < requiredRatio) return null;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const mixed = mixRgb(fg, target, mid);
    if (contrastOf(mixed) >= requiredRatio) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  let candidate = mixRgb(fg, target, hi);
  // Guarantee quantized integer RGB satisfies requiredRatio even across rounding boundaries.
  if (contrastOf(candidate) < requiredRatio) {
    candidate = target;
  }
  return { t: hi, hex: rgbToHex(candidate) };
}

/** Closest compliant color, or the better of black/white with `reachable: false` if none exists. */
export function suggestCompliantColor(
  fg: { r: number; g: number; b: number },
  bg: { r: number; g: number; b: number },
  contrastOf: ContrastOf,
  requiredRatio: number,
): { hex: string; reachable: boolean } {
  const black = { r: 0, g: 0, b: 0 };
  const white = { r: 255, g: 255, b: 255 };
  const dark = searchCompliantMix(fg, black, contrastOf, requiredRatio);
  const light = searchCompliantMix(fg, white, contrastOf, requiredRatio);
  if (dark && light) {
    const preferDark =
      Math.abs(dark.t - light.t) < 0.001 ? relativeLuminance(bg) > 0.5 : dark.t <= light.t;
    return { hex: preferDark ? dark.hex : light.hex, reachable: true };
  }
  const only = dark ?? light;
  if (only) return { hex: only.hex, reachable: true };
  return {
    hex: contrastOf(black) >= contrastOf(white) ? "#000000" : "#ffffff",
    reachable: false,
  };
}
