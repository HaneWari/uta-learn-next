/**
 * 分享卡片的颜色计算:sRGB ←→ OKLab/OKLCH、色调色板、对比度保障,以及
 * 确定性的封面取色。
 *
 * 取色在 OKLab 里做聚类而不是平均 RGB,黑底上的金色头盔才会保留成独立
 * 色块,而不是糊成一团。除 `analyzeCover` 外都是纯函数;只有真正调用它时
 * 才会创建 canvas。
 */

import type { ShareDark, ShareStyle } from "./types";

export const FALLBACK_SEED = "#F2621F";

export interface Oklch {
  L: number;
  C: number;
  H: number;
}

export interface Swatch extends Oklch {
  hex: string;
  share: number;
  role: "base" | "accent" | "vivid" | "neutral";
}

export interface CoverAnalysis {
  swatches: Swatch[];
  defaultIndex: number;
  accent: string | null;
  meanL: number;
  focus: { x: number; y: number };
  edges: { top: string; bottom: string };
}

const LIN = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

const gamma = (c: number) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, n));

const angle = (rad: number) => ((rad * 180) / Math.PI + 360) % 360;

export function hexToRgb(hex: string): [number, number, number] {
  let h = String(hex).trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, "$&$&");
  if (!/^[0-9a-f]{6}$/i.test(h)) return [0, 0, 0];
  const n = Number.parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb: [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((v) =>
        Math.round(clamp(v, 0, 255))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase()
  );
}

function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = LIN[r],
    lg = LIN[g],
    lb = LIN[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear(
  L: number,
  a: number,
  b: number,
): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function linearToHex(rgb: [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((v) =>
        Math.round(clamp(gamma(clamp(v, 0, 1)), 0, 1) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase()
  );
}

export function hexToOklch(hex: string): Oklch {
  const [L, a, b] = rgbToOklab(...hexToRgb(hex));
  return { L, C: Math.hypot(a, b), H: angle(Math.atan2(b, a)) };
}

export function oklchToHex({ L, C, H }: Oklch): string {
  const rad = (H * Math.PI) / 180;
  return linearToHex(oklabToLinear(L, C * Math.cos(rad), C * Math.sin(rad)));
}

function toneLightness(tone: number): number {
  const y = tone > 8 ? ((tone + 16) / 116) ** 3 : tone / 903.3;
  return Math.cbrt(y);
}

/**
 * 在色相 `H`、色调 `tone`(CIELAB L*)上取 sRGB 色域内最鲜艳的颜色。
 * 对彩度做三十步二分,保证同一输入每次都落到同一个十六进制色。
 */
export function toneHex(H: number, C: number, tone: number): string {
  const L = toneLightness(clamp(tone, 0, 100));
  let lo = 0;
  let hi = Math.max(0, C);
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    const rgb = oklabToLinear(L, mid * Math.cos((H * Math.PI) / 180), mid * Math.sin((H * Math.PI) / 180));
    if (rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4)) lo = mid;
    else hi = mid;
  }
  return linearToHex(
    oklabToLinear(
      L,
      lo * Math.cos((H * Math.PI) / 180),
      lo * Math.sin((H * Math.PI) / 180),
    ),
  );
}

export function palette(H: number, C: number): (tone: number) => string {
  const cache = new Map<number, string>();
  return (tone) => {
    let hex = cache.get(tone);
    if (hex === undefined) {
      hex = toneHex(H, C, tone);
      cache.set(tone, hex);
    }
    return hex;
  };
}

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b];
}

export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function ensureContrast(
  pal: (tone: number) => string,
  tone: number,
  bg: string,
  min: number,
  dir: 1 | -1,
): string {
  let t = clamp(tone, 0, 100);
  let hex = pal(t);
  while (contrast(hex, bg) < min && t > 0 && t < 100) {
    t = clamp(t + dir * 2, 0, 100);
    hex = pal(t);
  }
  return hex;
}

export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
}

export function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** CIELAB L*,与 `toneHex` 使用同一套 0–100 标尺。 */
export function toneOf(hex: string): number {
  const y = luminance(hex);
  return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
}

export function resolveDark(mode: ShareDark, meanL: number): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return meanL < 0.52;
}

/* ------------------------------------------------------------------ */
/* 封面取色                                                            */
/* ------------------------------------------------------------------ */

const SAMPLE = 96;
const OPAQUE = 200;
const MAX_CENTRES = 10;
const KMEANS_STEPS = 9;
const MERGE_DIST = 0.055;
const VIVID_C = 0.045;
const MIN_SHARE = 0.006;
const MAX_SWATCHES = 6;

const labDist2 = (a: number[], b: number[]) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const labDist = (a: number[], b: number[]) => Math.sqrt(labDist2(a, b));

function fallbackAnalysis(): CoverAnalysis {
  const seed = hexToOklch(FALLBACK_SEED);
  return {
    swatches: [{ hex: FALLBACK_SEED, ...seed, share: 1, role: "base" }],
    defaultIndex: 0,
    accent: null,
    meanL: 0.5,
    focus: { x: 0.5, y: 0.5 },
    edges: { top: FALLBACK_SEED, bottom: FALLBACK_SEED },
  };
}

function clusterLabs(labs: number[][]): { lab: number[]; share: number }[] {
  const mean = [0, 1, 2].map(
    (k) => labs.reduce((sum, p) => sum + p[k], 0) / labs.length,
  );
  const centres: number[][] = [mean];
  const nearest = labs.map((p) => labDist2(p, mean));
  while (centres.length < MAX_CENTRES) {
    let far = 0;
    for (let i = 1; i < labs.length; i += 1) {
      if (nearest[i] > nearest[far]) far = i;
    }
    if (nearest[far] < 0.03 ** 2) break;
    centres.push(labs[far].slice());
    for (let i = 0; i < labs.length; i += 1) {
      nearest[i] = Math.min(nearest[i], labDist2(labs[i], labs[far]));
    }
  }

  const assign = new Int16Array(labs.length);
  for (let step = 0; step < KMEANS_STEPS; step += 1) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    labs.forEach((p, i) => {
      let best = 0;
      let bestD = Infinity;
      centres.forEach((c, j) => {
        const d = labDist2(p, c);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      });
      assign[i] = best;
      const s = sums[best];
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
      s[3] += 1;
    });
    for (let j = 0; j < centres.length; j += 1) {
      const [l, a, b, n] = sums[j];
      if (n) centres[j] = [l / n, a / n, b / n];
    }
  }

  const out = centres.map((lab, j) => ({
    lab,
    share: assign.reduce((n, a) => n + (a === j ? 1 : 0), 0) / labs.length,
  }));
  let alive = out.filter((c) => c.share > 0);
  for (;;) {
    let pair: [number, number] | null = null;
    for (let i = 0; i < alive.length && !pair; i += 1) {
      for (let j = i + 1; j < alive.length; j += 1) {
        if (labDist(alive[i].lab, alive[j].lab) < MERGE_DIST) {
          pair = [i, j];
          break;
        }
      }
    }
    if (!pair) break;
    const [i, j] = pair;
    const a = alive[i];
    const b = alive[j];
    const n = a.share + b.share;
    a.lab = a.lab.map((v, k) => (v * a.share + b.lab[k] * b.share) / n);
    a.share = n;
    alive = alive.filter((_, k) => k !== j);
  }
  return alive.sort((a, b) => b.share - a.share);
}

function visualFocus(
  labs: (number[] | null)[],
  size: number,
  meanL: number,
): { x: number; y: number } {
  const opaque = labs.filter((p): p is number[] => p !== null);
  const meanA = opaque.reduce((s, p) => s + p[1], 0) / opaque.length;
  const meanB = opaque.reduce((s, p) => s + p[2], 0) / opaque.length;
  const weights = new Float64Array(labs.length);
  for (let i = 0; i < labs.length; i += 1) {
    const lab = labs[i];
    if (!lab) continue;
    const x = i % size;
    const y = Math.floor(i / size);
    let sum = 0;
    let count = 0;
    for (let yy = Math.max(0, y - 3); yy <= Math.min(size - 1, y + 3); yy += 1) {
      for (let xx = Math.max(0, x - 3); xx <= Math.min(size - 1, x + 3); xx += 1) {
        const near = labs[yy * size + xx];
        if (near) {
          sum += near[0];
          count += 1;
        }
      }
    }
    const fx = (x + 0.5) / size;
    const fy = (y + 0.5) / size;
    const border = Math.min(fx, 1 - fx, fy, 1 - fy) < 0.06 ? 0.3 : 1;
    weights[i] =
      border *
      (2 * Math.abs(lab[0] - sum / Math.max(1, count)) +
        Math.hypot(lab[1] - meanA, lab[2] - meanB) +
        0.6 * Math.abs(lab[0] - meanL));
  }
  const sorted = Array.from(weights)
    .filter((_, i) => labs[i])
    .sort((a, b) => a - b);
  const cut = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  let wx = 0;
  let wy = 0;
  let total = 0;
  for (let i = 0; i < labs.length; i += 1) {
    if (!labs[i] || weights[i] < cut) continue;
    wx += weights[i] * ((i % size) + 0.5) / size;
    wy += weights[i] * (Math.floor(i / size) + 0.5) / size;
    total += weights[i];
  }
  return total > 1e-9 ? { x: wx / total, y: wy / total } : { x: 0.5, y: 0.5 };
}

function rowMean(
  rgba: Uint8ClampedArray | Uint8Array,
  size: number,
  from: number,
  to: number,
  fallback: string,
): string {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = from * size; i < to * size; i += 1) {
    if (rgba[i * 4 + 3] < OPAQUE) continue;
    r += rgba[i * 4];
    g += rgba[i * 4 + 1];
    b += rgba[i * 4 + 2];
    n += 1;
  }
  return n ? rgbToHex([r / n, g / n, b / n]) : fallback;
}

/**
 * 确定性的像素分析:透明像素完全不参与统计;一个有效像素都没有时返回
 * 品牌兜底色,而不是抛错。
 */
export function analyzePixels(
  rgba: Uint8ClampedArray | Uint8Array,
  size = SAMPLE,
): CoverAnalysis {
  const labs: (number[] | null)[] = Array.from({ length: size * size }, (_, i) => {
    if (rgba[i * 4 + 3] < OPAQUE) return null;
    return rgbToOklab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  });
  const opaque = labs.filter((p): p is number[] => p !== null);
  if (!opaque.length) return fallbackAnalysis();

  const clusters = clusterLabs(opaque).map(({ lab, share }) => ({
    lab,
    share,
    hex: linearToHex(oklabToLinear(lab[0], lab[1], lab[2])),
    L: lab[0],
    C: Math.hypot(lab[1], lab[2]),
    H: angle(Math.atan2(lab[2], lab[1])),
  }));
  const base = clusters[0];
  const score = (c: (typeof clusters)[number]) =>
    Math.sqrt(c.share) * c.C * 100;
  const vivid = clusters
    .filter((c) => c.C >= VIVID_C && c.share >= MIN_SHARE)
    .sort((a, b) => score(b) - score(a));
  const accent =
    vivid.find((c) => labDist(c.lab, base.lab) >= 0.15) ?? null;

  const picked: { cluster: (typeof clusters)[number]; role: Swatch["role"] }[] =
    [{ cluster: base, role: "base" }];
  const add = (
    cluster: (typeof clusters)[number],
    role: Swatch["role"],
  ) => {
    if (
      picked.length < MAX_SWATCHES &&
      picked.every((p) => labDist(p.cluster.lab, cluster.lab) >= 0.12)
    ) {
      picked.push({ cluster, role });
    }
  };
  for (const c of vivid) add(c, c === accent ? "accent" : "vivid");
  for (const c of clusters) {
    if (
      c.C < VIVID_C &&
      c.share >= 0.05 &&
      labDist(c.lab, base.lab) >= 0.25
    ) {
      add(c, "neutral");
    }
  }
  const swatches: Swatch[] = picked.map(({ cluster, role }) => ({
    hex: cluster.hex,
    L: cluster.L,
    C: cluster.C,
    H: cluster.H,
    share: cluster.share,
    role,
  }));

  const vividShare = vivid.reduce((sum, c) => sum + c.share, 0);
  const isGround =
    (base.L < 0.25 || base.L > 0.92) && base.share >= 0.25;
  const defaultIndex =
    base.C < VIVID_C && !isGround && vividShare >= 0.2 && swatches.length > 1
      ? 1
      : 0;
  const meanL = opaque.reduce((sum, p) => sum + p[0], 0) / opaque.length;
  const edgeRows = Math.max(1, Math.round(size * 0.06));
  return {
    swatches,
    defaultIndex,
    accent: accent ? accent.hex : null,
    meanL,
    focus: visualFocus(labs, size, meanL),
    edges: {
      top: rowMean(rgba, size, 0, edgeRows, base.hex),
      bottom: rowMean(rgba, size, size - edgeRows, size, base.hex),
    },
  };
}

function sourceSize(source: CanvasImageSource): [number, number] {
  const s = source as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  return [
    s.naturalWidth || s.videoWidth || s.width || 0,
    s.naturalHeight || s.videoHeight || s.height || 0,
  ];
}

/** 把封面按 cover 居中裁成正方形采样后分析;永远不会抛错。 */
export function analyzeCover(source: CanvasImageSource): CoverAnalysis {
  try {
    const [sw, sh] = sourceSize(source);
    if (!(sw > 0 && sh > 0)) return fallbackAnalysis();
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return fallbackAnalysis();
    const side = Math.min(sw, sh);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      source,
      (sw - side) / 2,
      (sh - side) / 2,
      side,
      side,
      0,
      0,
      SAMPLE,
      SAMPLE,
    );
    return analyzePixels(
      ctx.getImageData(0, 0, SAMPLE, SAMPLE).data,
      SAMPLE,
    );
  } catch {
    return fallbackAnalysis();
  }
}

export function syntheticAnalysis(
  seed: string,
  accent: string | null = null,
): CoverAnalysis {
  const s = hexToOklch(seed);
  const a = accent ? hexToOklch(accent) : { ...s, H: (s.H + 175) % 360 };
  return {
    swatches: [
      { hex: seed, ...s, share: 0.72, role: "base" },
      { hex: accent ?? oklchToHex({ ...a, C: Math.max(a.C, 0.06) }), ...a, share: 0.18, role: "accent" },
      { hex: oklchToHex({ L: 0.22, C: 0.02, H: s.H }), L: 0.22, C: 0.02, H: s.H, share: 0.1, role: "neutral" },
    ],
    defaultIndex: 0,
    accent,
    meanL: s.L,
    focus: { x: 0.5, y: 0.5 },
    edges: { top: seed, bottom: seed },
  };
}

/* ------------------------------------------------------------------ */
/* 卡片配色                                                            */
/* ------------------------------------------------------------------ */

export interface CardPalette {
  bg: string;
  container: string;
  on: string;
  onVar: string;
  accent: string;
  isDark: boolean;
  track: string;
  shadow: string;
}

const VIVID_TONES = [28, 74];
const TONAL_TONES = {
  dark: [18, 22, 14, 26, 34],
  light: [88, 84, 92, 80, 76],
};

function firstSeparated(candidates: string[], others: string[]): string {
  let best = candidates[0];
  let bestGap = -Infinity;
  for (const hex of candidates) {
    const lab = rgbToOklab(...hexToRgb(hex));
    const gap = Math.min(
      ...others.map((other) => labDist(lab, rgbToOklab(...hexToRgb(other)))),
    );
    if (gap >= 0.08) return hex;
    if (gap > bestGap) {
      best = hex;
      bestGap = gap;
    }
  }
  return best;
}

function vibrantTone(pal: (tone: number) => string, dark: boolean): number {
  const [lo, hi] = VIVID_TONES;
  let peakTone = 50;
  let peak = 0;
  for (let t = lo; t <= hi; t += 2) {
    const c = hexToOklch(pal(t)).C;
    if (c > peak) {
      peak = c;
      peakTone = t;
    }
  }
  const step = dark ? -2 : 2;
  let tone = peakTone;
  while (
    tone + step >= lo &&
    tone + step <= hi &&
    hexToOklch(pal(tone + step)).C >= peak * 0.85
  ) {
    tone += step;
  }
  return tone;
}

function buildBackground(
  seed: string,
  accent: string | null,
  style: ShareStyle,
  dark: boolean,
): string {
  const s = hexToOklch(seed);
  const T = toneOf(seed);
  const content =
    (dark ? T <= 32 : T >= 72)
      ? oklchToHex({ L: s.L, C: Math.min(s.C, 0.2), H: s.H })
      : toneHex(s.H, Math.min(s.C, 0.2), dark ? 26 : 76);
  const mono = toneHex(0, 0, dark ? 8 : 98);
  if (style === "mono") return mono;
  if (style !== "tonal" && style !== "vibrant") return content;

  const tonalPal = palette(s.H, clamp(s.C * 0.45, 0.02, 0.05));
  const tonal = firstSeparated(
    (dark ? TONAL_TONES.dark : TONAL_TONES.light).map(tonalPal),
    [content, mono],
  );
  if (style === "tonal") return tonal;

  const src =
    s.C < VIVID_C && accent ? hexToOklch(accent) : s;
  if (src.C < VIVID_C) {
    return firstSeparated(
      dark ? ["#000000", "#FFFFFF"] : ["#FFFFFF", "#000000"],
      [content, tonal, mono],
    );
  }
  const pal = palette(src.H, 0.4);
  const start = vibrantTone(pal, dark);
  const away = start >= toneOf(content) ? 2 : -2;
  const tones: number[] = [];
  for (let t = start; t >= VIVID_TONES[0] && t <= VIVID_TONES[1]; t += away) {
    tones.push(t);
  }
  for (let t = start - away; t >= VIVID_TONES[0] && t <= VIVID_TONES[1]; t -= away) {
    tones.push(t);
  }
  return firstSeparated(
    tones.map(pal),
    [content, tonal, mono],
  );
}

/**
 * 所有模板共用的一套颜色。正文尽量推到 7:1,背景处于中间明度、黑白都
 * 够不到 7:1 时取对比度更高的那个;副文字和强调色保证 4.5:1。
 */
export function cardPalette(args: {
  seed: string;
  accent?: string | null;
  style?: ShareStyle;
  dark?: boolean;
}): CardPalette {
  const style = args.style ?? "content";
  const dark = !!args.dark;
  const seed = /^#[0-9a-f]{6}$/i.test(args.seed) ? args.seed : FALLBACK_SEED;

  if (style === "paper") {
    const bg = dark ? "#1C1713" : "#F7F0E3";
    const container = dark ? "#29211A" : "#FDF8EE";
    const s = hexToOklch(seed);
    const accentTone = dark ? 78 : 40;
    return {
      bg,
      container,
      on: dark ? "#F6EBDD" : "#33291F",
      onVar: dark ? "#C9B49C" : "#7A6450",
      accent: ensureContrast(
        palette(s.H, Math.max(s.C * 0.7, 0.06)),
        accentTone,
        bg,
        4.5,
        dark ? 1 : -1,
      ),
      isDark: dark,
      track: dark ? "rgba(246, 235, 221, 0.16)" : "rgba(51, 41, 31, 0.16)",
      shadow: dark ? "rgba(0, 0, 0, 0.5)" : "rgba(51, 41, 31, 0.22)",
    };
  }

  const bg = buildBackground(seed, args.accent ?? null, style, dark);
  const b = hexToOklch(bg);
  const isDark = contrast(bg, "#FFFFFF") >= contrast(bg, "#000000");
  const dir: 1 | -1 = isDark ? 1 : -1;
  let on = ensureContrast(
    palette(b.H, Math.min(b.C * 0.25, 0.025)),
    isDark ? 97 : 12,
    bg,
    7,
    dir,
  );
  if (contrast(on, bg) < 7) {
    on = contrast("#FFFFFF", bg) >= contrast("#000000", bg) ? "#FFFFFF" : "#000000";
  }
  const onVar = ensureContrast(
    palette(b.H, clamp(Math.max(b.C * 0.5, 0.02), 0.02, 0.08)),
    isDark ? 80 : 35,
    bg,
    4.5,
    dir,
  );
  const container = palette(b.H, b.C * 0.9)(
    clamp(toneOf(bg) + (isDark ? 8 : -6), 4, 98),
  );
  const seedAccent = args.accent ? hexToOklch(args.accent) : null;
  const accentSource =
    !seedAccent ||
    (b.C >= VIVID_C && hueDistance(seedAccent.H, b.H) < 40)
      ? {
          H: (b.H + 175) % 360,
          C: clamp(b.C * 0.6, 0.06, 0.12),
        }
      : seedAccent;
  const accent = ensureContrast(
    palette(accentSource.H, Math.max(accentSource.C, 0.06)),
    isDark ? 86 : 38,
    bg,
    4.5,
    dir,
  );
  return {
    bg,
    container,
    on,
    onVar,
    accent,
    isDark,
    track: withAlpha(on, 0.16),
    shadow: isDark ? "rgba(0, 0, 0, 0.5)" : withAlpha(on, 0.25),
  };
}
