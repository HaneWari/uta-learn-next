/**
 * 分享卡片的 canvas 渲染器。
 *
 * 设计稿宽 540 px,导出时由调用方放大成 1080 / 1620 / 2160 px 的 PNG。
 * 歌词排版沿用舞台同一套振假名分组,改过的句子也保留注音。
 */

import QRCode from "qrcode";
import {
  cardPalette,
  hexToOklch,
  resolveDark,
  syntheticAnalysis,
  toneHex,
  withAlpha,
  type CardPalette,
  type CoverAnalysis,
} from "./color";
import {
  atomsFromRuns,
  atomsFromText,
  wrapAtoms,
  type Atom,
} from "./text";
import {
  JP_FONT_STACK,
  UI_JP_FONT_STACK,
  UI_ZH_FONT_STACK,
  ZH_FONT_STACK,
} from "../fonts";
import {
  LINE_GAP_MULT,
  RATIO_HEIGHT,
  TEMPLATE_INFO,
  effectiveExtras,
  focusedIds,
  ratioFor,
  selectedLines,
} from "./model";
import type {
  ShareAssets,
  ShareCardState,
  ShareDoc,
  ShareExtras,
  ShareHit,
  ShareLine,
  ShareRenderOptions,
  ShareRenderResult,
  ShareTemplate,
} from "./types";

export const DESIGN_WIDTH = 540;
const PAD = 36;
const MIN_AUTO_HEIGHT = 540;
const MAX_AUTO_HEIGHT = 4000;
const MAX_EXPORT_AREA = 16_000_000;

/* ------------------------------------------------------------------ */
/* 字体                                                                */
/* ------------------------------------------------------------------ */

const LATIN = '"Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif';

function jpFamily(env: RenderEnv): string {
  return JP_FONT_STACK[env.jpFont];
}

function zhFamily(env: RenderEnv): string {
  return ZH_FONT_STACK[env.zhFont];
}

function uiJpFamily(): string {
  return UI_JP_FONT_STACK;
}

function uiZhFamily(): string {
  return UI_ZH_FONT_STACK;
}

function setFont(
  ctx: CanvasRenderingContext2D,
  weight: number,
  size: number,
  family: string,
): void {
  ctx.font = `${weight} ${size}px ${family}`;
}

interface LineSpec {
  size: number;
  lh: number;
  weight: number;
  rSize: number;
  rGap: number;
  band: number;
  tSize: number;
  tLh: number;
  rjSize: number;
  rjLh: number;
  gapRj: number;
  gapT: number;
}

function specFor(template: ShareTemplate, fs: number, gapMult: number): LineSpec {
  const table: Record<
    ShareTemplate,
    [number, number, number, number, number, number, number]
  > = {
    // 字号、行高、字重、译文字号/行高、罗马音字号/行高
    compact: [24, 34, 700, 15, 22, 12, 17],
    classic: [20, 29, 600, 14, 21, 11, 16],
    immersive: [26, 37, 700, 16, 24, 12, 18],
    depth: [26, 37, 700, 16, 24, 12, 18],
    quiet: [19, 31, 500, 13, 20, 10.5, 16],
    stage: [24, 38, 700, 15, 22, 12, 18],
  };
  const [size, lh, weight, tSize, tLh, rjSize, rjLh] = table[template];
  const rSize = size * fs * 0.46;
  const rGap = size * fs * 0.07;
  const scaledLh = lh * fs;
  const band = Math.max(
    0,
    Math.ceil(rSize + rGap - (scaledLh - size * fs) / 2),
  );
  return {
    size: size * fs,
    lh: scaledLh,
    weight,
    rSize,
    rGap,
    band,
    tSize: tSize * fs,
    tLh: tLh * fs,
    rjSize: rjSize * fs,
    rjLh: rjLh * fs,
    gapRj: 3 * fs,
    gapT: 5 * fs * gapMult,
  };
}

/* ------------------------------------------------------------------ */
/* 小型绘图工具                                                        */
/* ------------------------------------------------------------------ */

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawSpaced(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  spacing: number,
  align: "left" | "right" | "center",
): void {
  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total =
    widths.reduce((sum, w) => sum + w, 0) + spacing * Math.max(0, chars.length - 1);
  let cx = align === "right" ? x - total : align === "center" ? x - total / 2 : x;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  chars.forEach((ch, i) => {
    ctx.fillText(ch, cx, y);
    cx += widths[i] + spacing;
  });
}

function imageSize(src: CanvasImageSource): [number, number] {
  const s = src as {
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

function drawCoverFit(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  fx = 0.5,
  fy = 0.5,
): void {
  const [sw, sh] = imageSize(src);
  if (!sw || !sh) return;
  const scale = Math.max(dw / sw, dh / sh);
  const cw = dw / scale;
  const ch = dh / scale;
  ctx.drawImage(src, (sw - cw) * fx, (sh - ch) * fy, cw, ch, dx, dy, dw, dh);
}

function drawRoundCover(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.clip();
  drawCoverFit(ctx, src, x, y, w, h);
  ctx.restore();
}

function ellipsize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
): string {
  if (ctx.measureText(text).width <= maxW) return text;
  const chars = Array.from(text);
  while (chars.length && ctx.measureText(chars.join("") + "…").width > maxW) {
    chars.pop();
  }
  return chars.join("") + "…";
}

/* ------------------------------------------------------------------ */
/* 文字排版                                                            */
/* ------------------------------------------------------------------ */

interface MeasuredLine {
  line: ShareLine;
  orig: Atom[][];
  trans: Atom[][];
  romaji: Atom[][];
  total: number;
}

function atomWidths(
  ctx: CanvasRenderingContext2D,
  atoms: Atom[],
  spec: LineSpec,
  family: string,
  withRuby: boolean,
): Map<Atom, number> {
  const widths = new Map<Atom, number>();
  for (const atom of atoms) {
    if (atom.break) {
      widths.set(atom, 0);
      continue;
    }
    setFont(ctx, spec.weight, spec.size, family);
    const base = ctx.measureText(atom.text).width;
    if (withRuby && atom.reading) {
      setFont(ctx, 500, spec.rSize, family);
      const ruby = ctx.measureText(atom.reading).width;
      widths.set(atom, Math.max(base, ruby));
    } else {
      widths.set(atom, base);
    }
  }
  return widths;
}

function wrapMeasure(
  ctx: CanvasRenderingContext2D,
  spec: LineSpec,
  family: string,
  withRuby: boolean,
): (atom: Atom) => number {
  return (atom) => {
    if (atom.break) return 0;
    setFont(ctx, spec.weight, spec.size, family);
    const base = ctx.measureText(atom.text).width;
    if (withRuby && atom.reading) {
      setFont(ctx, 500, spec.rSize, family);
      return Math.max(base, ctx.measureText(atom.reading).width);
    }
    return base;
  };
}

function measureLine(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  line: ShareLine,
  spec: LineSpec,
  showRuby: boolean,
  showTrans: boolean,
  showRomaji: boolean,
  maxW: number,
): MeasuredLine {
  const family = jpFamily(env);
  const origAtoms = showRuby ? atomsFromRuns(line.runs) : atomsFromText(line.plain);
  const hasRuby = showRuby && origAtoms.some((a) => a.reading);
  const orig = wrapAtoms(wrapMeasure(ctx, spec, family, hasRuby), origAtoms, maxW);
  const band = hasRuby ? spec.band : 0;
  const origH = orig.length * (spec.lh + band);

  const transAtoms =
    showTrans && line.translation ? atomsFromText(line.translation) : [];
  const trans = transAtoms.length
    ? wrapAtoms(
        wrapMeasure(ctx, spec, zhFamily(env), false),
        transAtoms,
        maxW,
      )
    : [];
  const transH = trans.length * spec.tLh;

  const rjAtoms = showRomaji && line.romaji ? atomsFromText(line.romaji) : [];
  const romaji = rjAtoms.length
    ? wrapAtoms(wrapMeasure(ctx, spec, LATIN, false), rjAtoms, maxW)
    : [];
  const rjH = romaji.length * spec.rjLh;

  const total =
    origH +
    (romaji.length ? spec.gapRj + rjH : 0) +
    (trans.length ? spec.gapT + transH : 0);
  return {
    line,
    orig,
    trans,
    romaji,
    total,
  };
}

interface DrawLineColors {
  orig: string;
  trans: string;
  romaji?: string;
}

function drawAtomLine(
  ctx: CanvasRenderingContext2D,
  atoms: Atom[],
  spec: LineSpec,
  family: string,
  x: number,
  yTop: number,
  lh: number,
  align: "left" | "center",
  color: string,
  withRuby: boolean,
  rubyColor?: string,
): void {
  const widths = atomWidths(ctx, atoms, spec, family, withRuby);
  const total = atoms.reduce((sum, atom) => sum + (widths.get(atom) ?? 0), 0);
  let cx = align === "center" ? x - total / 2 : x;
  const band = withRuby && atoms.some((a) => a.reading) ? spec.band : 0;
  const baseY = yTop + band + lh / 2;
  const rubyY =
    yTop + band + lh / 2 - spec.size / 2 - spec.rGap - spec.rSize / 2;
  for (const atom of atoms) {
    const w = widths.get(atom) ?? 0;
    if (!atom.space) {
      setFont(ctx, spec.weight, spec.size, family);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const baseW = ctx.measureText(atom.text).width;
      ctx.fillText(atom.text, cx, baseY);
      if (withRuby && atom.reading) {
        setFont(ctx, 500, spec.rSize, family);
        ctx.fillStyle = rubyColor ?? color;
        ctx.textAlign = "center";
        ctx.fillText(atom.reading, cx + baseW / 2, rubyY);
      }
    }
    cx += w;
  }
}

function drawMeasured(
  ctx: CanvasRenderingContext2D,
  m: MeasuredLine,
  env: RenderEnv,
  spec: LineSpec,
  x: number,
  y: number,
  maxW: number,
  align: "left" | "center",
  colors: DrawLineColors,
  showRuby: boolean,
): number {
  const family = jpFamily(env);
  let cursor = y;
  const hasRuby = showRuby && m.orig.some((line) => line.some((a) => a.reading));
  m.orig.forEach((line) => {
    drawAtomLine(
      ctx,
      line,
      spec,
      family,
      align === "center" ? x + maxW / 2 : x,
      cursor,
      spec.lh,
      align,
      colors.orig,
      hasRuby,
      colors.orig,
    );
    cursor += spec.lh + (hasRuby ? spec.band : 0);
  });
  if (m.romaji.length) {
    cursor += spec.gapRj;
    const rjFamily = LATIN;
    m.romaji.forEach((line) => {
      drawAtomLine(
        ctx,
        line,
        { ...spec, size: spec.rjSize, lh: spec.rjLh, weight: 400, rSize: 0, rGap: 0, band: 0 },
        rjFamily,
        align === "center" ? x + maxW / 2 : x,
        cursor,
        spec.rjLh,
        align,
        colors.romaji ?? colors.trans,
        false,
      );
      cursor += spec.rjLh;
    });
  }
  if (m.trans.length) {
    cursor += spec.gapT;
    const tFamily = zhFamily(env);
    m.trans.forEach((line) => {
      drawAtomLine(
        ctx,
        line,
        { ...spec, size: spec.tSize, lh: spec.tLh, weight: 400, rSize: 0, rGap: 0, band: 0 },
        tFamily,
        align === "center" ? x + maxW / 2 : x,
        cursor,
        spec.tLh,
        align,
        colors.trans,
        false,
      );
      cursor += spec.tLh;
    });
  }
  return cursor - y;
}

/* ------------------------------------------------------------------ */
/* 感言                                                                */
/* ------------------------------------------------------------------ */

interface NoteMetrics {
  lines: Atom[][];
  size: number;
  lh: number;
  sign: string;
  signSize: number;
  height: number;
}

function measureNote(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  spec: LineSpec,
  maxW: number,
): NoteMetrics | null {
  const text = env.extras.noteText.trim();
  if (!env.extras.note || !text) return null;
  const size = Math.max(12.5, spec.size * 0.6);
  const lh = size * 1.55;
  const noteSpec: LineSpec = {
    ...spec,
    size,
    lh,
    weight: 400,
    rSize: 0,
    rGap: 0,
    band: 0,
  };
  const family = uiZhFamily();
  const atoms = atomsFromText(`\u201C${text}\u201D`);
  const lines = wrapAtoms(
    wrapMeasure(ctx, noteSpec, family, false),
    atoms,
    maxW,
  );
  if (!lines.length) return null;
  const sign = env.extras.noteSign.trim();
  const signSize = Math.max(10.5, size * 0.86);
  const signBlock = sign ? 4 + signSize * 1.7 : 0;
  return {
    lines,
    size,
    lh,
    sign,
    signSize,
    height: lines.length * lh + signBlock,
  };
}

function drawNote(
  ctx: CanvasRenderingContext2D,
  colors: ExtraColors,
  metrics: NoteMetrics,
  x: number,
  y: number,
  maxW: number,
  align: "left" | "center",
  draw: boolean,
): number {
  if (!draw) return metrics.height;
  const family = uiZhFamily();
  const noteSpec: LineSpec = {
    size: metrics.size,
    lh: metrics.lh,
    weight: 400,
    rSize: 0,
    rGap: 0,
    band: 0,
    tSize: metrics.size,
    tLh: metrics.lh,
    rjSize: metrics.size,
    rjLh: metrics.lh,
    gapRj: 0,
    gapT: 0,
  };
  let cursor = y;
  metrics.lines.forEach((line) => {
    drawAtomLine(
      ctx,
      line,
      noteSpec,
      family,
      align === "center" ? x + maxW / 2 : x,
      cursor,
      metrics.lh,
      align,
      colors.sub,
      false,
    );
    cursor += metrics.lh;
  });
  if (metrics.sign) {
    cursor += 4;
    setFont(ctx, 500, metrics.signSize, uiZhFamily());
    ctx.fillStyle = colors.sub;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `—— ${metrics.sign}`,
      x + maxW,
      cursor + metrics.signSize * 0.85,
    );
  }
  return metrics.height;
}

/* ------------------------------------------------------------------ */
/* 附加项                                                              */
/* ------------------------------------------------------------------ */

function parseTime(text: string): number {
  const m = String(text ?? "")
    .trim()
    .match(/^(\d{1,3})(?::(\d{1,2}))?$/);
  if (!m) return Number.NaN;
  return m[2] === undefined ? Number(m[1]) : Number(m[1]) * 60 + Number(m[2]);
}

function progressFraction(extras: ShareExtras): number {
  const cur = parseTime(extras.cur);
  const dur = parseTime(extras.dur);
  if (!(dur > 0) || !(cur >= 0)) return 0.44;
  return Math.max(0, Math.min(1, cur / dur));
}

interface ExtraColors {
  text: string;
  sub: string;
  accent: string;
  track: string;
  qrBg: string;
  qrFg: string;
  signature: string;
}

function drawQR(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  fg: string,
  bg: string,
  logo: CanvasImageSource | null,
): boolean {
  if (!text.trim()) return false;
  try {
    // H 级容错给中心音符留出遮挡空间;圆形码仍保留三只定位角。
    // 很长的链接才降一档容错;H/Q 在这个圆形点阵里实测最稳,
    // 继续降到 M/L 反而会因为中心音符而不易解码。
    const bytes = new TextEncoder().encode(text).length;
    const qr = QRCode.create(text, {
      errorCorrectionLevel: bytes > 130 ? "Q" : "H",
    });
    const n = qr.modules.size;
    const data = qr.modules.data;
    const cx = x + size / 2;
    const cy = y + size / 2;
    // 链接越长,模块数越多。固定正方形会让模块越缩越小,所以给长码
    // 一点额外面积(上限 0.70,仍保证四角落在圆内),让短码和长码的
    // 真实模块直径不要差得太夸张。
    const side = Math.min(
      size * 0.7,
      Math.max(size * 0.66, n * size * 0.0175),
    );
    const cell = side / n;
    const ox = cx - side / 2;
    const oy = cy - side / 2;
    const inFinder = (r: number, c: number) =>
      (r < 7 && c < 7) ||
      (r < 7 && c >= n - 7) ||
      (r >= n - 7 && c < 7);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();

    // 逆时针旋转 90°:标准二维码缺失的右下定位角转到大图右上方。
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.translate(-cx, -cy);

    ctx.fillStyle = fg;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!data[r * n + c] || inFinder(r, c)) continue;
        ctx.beginPath();
        ctx.arc(
          ox + (c + 0.5) * cell,
          oy + (r + 0.5) * cell,
          cell * 0.46,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }

    const finder = (row: number, col: number) => {
      const fx = ox + col * cell;
      const fy = oy + row * cell;
      ctx.fillStyle = fg;
      ctx.beginPath();
      roundRect(ctx, fx, fy, 7 * cell, 7 * cell, cell * 1.35);
      ctx.fill();
      ctx.fillStyle = bg;
      ctx.beginPath();
      roundRect(
        ctx,
        fx + cell,
        fy + cell,
        5 * cell,
        5 * cell,
        cell * 0.9,
      );
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.beginPath();
      roundRect(
        ctx,
        fx + 2 * cell,
        fy + 2 * cell,
        3 * cell,
        3 * cell,
        cell * 0.55,
      );
      ctx.fill();
    };
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);
    ctx.restore();

    /*
     * 真码只占圆心的正方形。外圈装饰点直接沿用真码的模块网格:
     * 相同的格距、相同的点径,像二维码自然长满整个圆,而不是另铺
     * 一层大小不同的点。这样链接变长、模块变密时,外圈不会突然
     * 变得粗大;圆内四个斜角也能填满,不会留下大块空白。
     *
     * 静区用“到正方形的距离”判断而不是方框判断,否则方框的四个
     * 角会伸到圆外,在斜向留下四条空白带。格点再按固定散列随机
     * 舍弃一部分并轻微抖动,避免出现规整的环状点阵。
     */
    const noise = (row: number, col: number) => {
      const v = Math.sin(row * 12.9898 + col * 78.233) * 43758.5453;
      return v - Math.floor(v);
    };
    const quiet = cell * 2.2;
    const rings = Math.ceil(size / 2 / cell) + 2;
    const edge = size / 2;
    ctx.fillStyle = fg;
    for (let row = -rings; row <= n + rings; row += 1) {
      for (let col = -rings; col <= n + rings; col += 1) {
        if (row >= 0 && row < n && col >= 0 && col < n) continue;
        const jx = (noise(row + 17, col - 9) - 0.5) * cell * 0.24;
        const jy = (noise(row - 41, col + 23) - 0.5) * cell * 0.24;
        const px = ox + (col + 0.5) * cell + jx;
        const py = oy + (row + 0.5) * cell + jy;
        // 距真实码正方形边缘的距离;圆角静区能顺着正方形转角铺满。
        const gapX = Math.max(0, Math.abs(px - cx) - side / 2);
        const gapY = Math.max(0, Math.abs(py - cy) - side / 2);
        if (Math.hypot(gapX, gapY) < quiet) continue;
        const radius = cell * (0.38 + noise(row + 71, col + 53) * 0.1);
        if (Math.hypot(px - cx, py - cy) + radius > edge - cell * 0.15) {
          continue;
        }
        if (noise(row + 5, col + 89) < 0.34) continue;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 中心音符保持正向;白底圆环让图案不会压住关键模块的视觉边界。
    const badge = size * 0.13;
    ctx.save();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, badge, 0, Math.PI * 2);
    ctx.fill();
    if (logo) {
      const logoSize = badge * 1.34;
      ctx.drawImage(
        logo,
        cx - logoSize / 2,
        cy - logoSize / 2,
        logoSize,
        logoSize,
      );
    } else {
      ctx.fillStyle = fg;
      ctx.font = `${Math.round(badge * 1.25)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("♪", cx, cy + badge * 0.04);
    }
    ctx.restore();
    return true;
  } catch {
    return false;
  }
}

function drawProgress(
  ctx: CanvasRenderingContext2D,
  extras: ShareExtras,
  colors: ExtraColors,
  x: number,
  right: number,
  y: number,
  draw: boolean,
): number {
  const w = right - x;
  const frac = progressFraction(extras);
  if (draw) {
    ctx.lineCap = "round";
    const wave = extras.progressStyle === "wave";
    const usable = w - 4;
    const baseY = y + 8;
    const amp = 2.7;
    // 让波形正好停在「起点最低、终点最高」:半个周期的数量取奇数,
    // 再用 cos 把相位固定在波谷。周期仍保持在 14px 左右,视觉上够密。
    const targetPeriod = 14;
    const halfWaves = Math.max(1, Math.round((usable * 2) / targetPeriod));
    const oddHalfWaves = halfWaves % 2 === 0 ? halfWaves + 1 : halfWaves;
    const period = usable > 0 ? (usable * 2) / oddHalfWaves : targetPeriod;
    const headX = x + 2 + usable * frac;
    const headY = wave
      ? baseY + Math.cos(((usable * frac) / period) * Math.PI * 2) * amp
      : baseY;

    ctx.lineJoin = "round";
    const trace = () => {
      ctx.beginPath();
      if (!wave) {
        ctx.moveTo(x + 2, baseY);
        ctx.lineTo(right - 2, baseY);
        return;
      }
      for (let px = 0; px <= usable; px += 1) {
        const py = baseY + Math.cos((px / period) * Math.PI * 2) * amp;
        if (px === 0) ctx.moveTo(x + 2, py);
        else ctx.lineTo(x + 2 + px, py);
      }
    };

    ctx.lineWidth = wave ? 3.2 : 4;
    ctx.strokeStyle = colors.track;
    trace();
    ctx.stroke();
    if (frac > 0) {
      ctx.strokeStyle = colors.accent;
      if (wave) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, usable * frac + 2, 22);
        ctx.clip();
        trace();
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.moveTo(x + 2, baseY);
        ctx.lineTo(headX, baseY);
        ctx.stroke();
      }
      // 波浪线只保留进度本身;直线样式保留一个小圆点,但不再发光。
      if (!wave) {
        ctx.fillStyle = colors.accent;
        ctx.beginPath();
        ctx.arc(headX, headY, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    setFont(ctx, 400, 10.5, uiZhFamily());
    ctx.fillStyle = colors.sub;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(extras.cur || "0:00", x, y + 26);
    ctx.textAlign = "right";
    ctx.fillText(extras.dur || "0:00", right, y + 26);
  }
  return 36;
}

const FOOTER_GAP = 20;
const FOOTER_ITEM_GAP = 12;
const QR_BOTTOM_PAD = 24;
/* 右下角水印固定贴在卡片底边。固定比例下页脚没有剩余空间,进度条右端的
   总时长和感言的署名会与水印叠在一起,所以页脚内容必须停在 SIGNATURE_BAND
   之上,放不下时交给 fitParams 继续压缩。各模板原来的基线离底边 12–22px
   不等,统一成 SIGNATURE_BASELINE,水印才和页脚保持同样的间距。 */
const SIGNATURE_SIZE = 9.5;
const SIGNATURE_BASELINE = 16;
const SIGNATURE_BAND = SIGNATURE_BASELINE + SIGNATURE_SIZE + 8;

/**
 * 链接越长,二维码版本越高、模块越多。适当放大整枚码,让模块直径
 * 尽量保持不变;否则外圈装饰点会比真实模块还大,长链接也会难扫。
 */
function qrSizeFor(base: number, link: string): number {
  const length = new TextEncoder().encode(link.trim()).length;
  const boost = length <= 48 ? 1 : length <= 80 ? 1.4 : length <= 130 ? 1.6 : 2;
  return Math.min(120, base * boost);
}

function qrEnabled(env: RenderEnv): boolean {
  return env.extras.qr && !!env.extras.link.trim();
}

/** 页脚统一顺序:进度条 → 感言/签名 → 二维码。 */
function footerFlowHeight(
  env: RenderEnv,
  note: NoteMetrics | null,
  baseSize: number,
): number {
  const qrSize = qrSizeFor(baseSize, env.extras.link);
  let h = FOOTER_GAP;
  if (env.extras.progress) h += 36 + FOOTER_ITEM_GAP;
  if (note) h += note.height + FOOTER_ITEM_GAP;
  if (qrEnabled(env)) h += qrSize + QR_BOTTOM_PAD + FOOTER_ITEM_GAP;
  /* 右下角的水印固定贴着底边,页脚要给这一条留出位置,否则照片模板会把
     歌词块压到水印上。 */
  h += SIGNATURE_BAND;
  return h;
}

/**
 * 绘制页脚并返回页脚底部坐标。固定比例时二维码贴在卡片左下角,
 * 感言/签名与二维码冲突时返回一个超出 H 的坐标,让 fitParams 继续压缩内容。
 */
function drawFooter(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  colors: ExtraColors,
  x: number,
  right: number,
  y: number,
  H: number,
  draw: boolean,
  note: NoteMetrics | null,
  noteW: number,
  align: "left" | "center",
  baseSize: number,
): number {
  const qrSize = qrSizeFor(baseSize, env.extras.link);
  let cursor = y + FOOTER_GAP;
  if (env.extras.progress) {
    cursor += drawProgress(ctx, env.extras, colors, x, right, cursor, draw);
    cursor += FOOTER_ITEM_GAP;
  }
  if (note) {
    cursor += drawNote(ctx, colors, note, x, cursor, noteW, align, draw);
    cursor += FOOTER_ITEM_GAP;
  }
  /* 没有二维码时也要避开右下角的水印:进度条右端的总时长和感言的署名
     都贴右对齐,固定比例下很容易和水印叠在一起。 */
  if (!qrEnabled(env)) {
    if (H && cursor > H - SIGNATURE_BAND) {
      return H + (cursor - (H - SIGNATURE_BAND));
    }
    return cursor;
  }

  const link = env.extras.link.trim();
  if (H) {
    const qrY = H - QR_BOTTOM_PAD - qrSize;
    /* 固定比例下右下角还压着水印:页脚(进度条的总时长、感言的署名)和
       二维码都要停在 SIGNATURE_BAND 之上,放不下就返回一个超出 H 的坐标,
       让 fitParams 继续压缩内容,而不是叠在水印上。 */
    const floor = Math.min(qrY - FOOTER_ITEM_GAP, H - SIGNATURE_BAND);
    if (cursor > floor) {
      return H + (cursor - floor);
    }
    if (draw) {
      drawQR(ctx, link, x, qrY, qrSize, colors.qrFg, colors.qrBg, env.qrLogo);
    }
    return Math.max(cursor, Math.min(qrY + qrSize + QR_BOTTOM_PAD, H));
  }

  if (draw) {
    drawQR(ctx, link, x, cursor, qrSize, colors.qrFg, colors.qrBg, env.qrLogo);
  }
  return cursor + qrSize + QR_BOTTOM_PAD;
}

function drawDate(
  ctx: CanvasRenderingContext2D,
  extras: ShareExtras,
  color: string,
  right: number,
  y: number,
  draw: boolean,
): number {
  if (!extras.date || !extras.dateText.trim()) return 0;
  if (draw) {
    setFont(ctx, 400, 10.5, uiZhFamily());
    ctx.fillStyle = color;
    drawSpaced(ctx, extras.dateText.trim(), right, y, 0.7, "right");
  }
  return 14;
}

function drawSignature(
  ctx: CanvasRenderingContext2D,
  color: string,
  right: number,
  y: number,
  draw: boolean,
): void {
  if (!draw) return;
  setFont(ctx, 500, SIGNATURE_SIZE, uiZhFamily());
  ctx.fillStyle = color;
  drawSpaced(ctx, "UTA LEARN NEXT", right, y, 1.6, "right");
}

function drawVocab(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  x: number,
  y: number,
  maxW: number,
  draw: boolean,
  colors: ExtraColors,
): number {
  if (!env.extras.vocab) return 0;
  const words = env.doc.lines
    .filter((line) => env.lines.some((picked) => picked.id === line.id))
    .filter((line) => env.focus.size === 0 || env.focus.has(line.id))
    .flatMap((line) => line.vocab);
  const picked: typeof words = [];
  const seen = new Set<string>();
  for (const word of words) {
    if (seen.has(word.text)) continue;
    seen.add(word.text);
    picked.push(word);
    if (picked.length >= 3) break;
  }
  if (!picked.length) return 0;

  const gap = 8;
  const tileW = (maxW - gap * (picked.length - 1)) / picked.length;
  const tileH = 54;
  if (draw) {
    picked.forEach((word, i) => {
      const tx = x + i * (tileW + gap);
      ctx.fillStyle = withAlpha(colors.text, 0.07);
      roundRect(ctx, tx, y, tileW, tileH, 10);
      ctx.fill();
      setFont(ctx, 600, 15, uiJpFamily());
      ctx.fillStyle = colors.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(ellipsize(ctx, word.text, tileW - 18), tx + 9, y + 17);
      setFont(ctx, 400, 9.5, uiJpFamily());
      ctx.fillStyle = colors.sub;
      if (word.kana) ctx.fillText(ellipsize(ctx, word.kana, tileW - 18), tx + 9, y + 31);
      setFont(ctx, 400, 9.5, uiZhFamily());
      ctx.fillStyle = colors.sub;
      ctx.fillText(ellipsize(ctx, word.zh, tileW - 18), tx + 9, y + 44);
      if (word.jlpt) {
        setFont(ctx, 500, 8.5, uiZhFamily());
        ctx.fillStyle = colors.accent;
        ctx.textAlign = "right";
        ctx.fillText(word.jlpt, tx + tileW - 8, y + 17);
      }
    });
  }
  return tileH;
}

/* ------------------------------------------------------------------ */
/* 默认封面画面                                                        */
/* ------------------------------------------------------------------ */

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const artCache = new Map<string, HTMLCanvasElement>();

function makeDefaultArt(
  doc: ShareDoc,
  pal: CardPalette,
  dark: boolean,
  fullBleed: boolean,
): HTMLCanvasElement {
  const cacheKey = `${doc.title}|${doc.artist}|${pal.bg}|${pal.accent}|${dark}|${fullBleed}`;
  const cached = artCache.get(cacheKey);
  if (cached) return cached;

  const size = 900;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const seed = hashString(cacheKey);
  const rand = () => {
    let t = (seed + Math.imul(seed, 0x9e3779b9)) >>> 0;
    return () => {
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const rnd = rand();

  const base = ctx.createLinearGradient(0, 0, size, size);
  const accentH = hexToOklch(pal.accent);
  const tones = fullBleed
    ? dark
      ? [28, 13, 5]
      : [82, 68, 54]
    : dark
      ? [34, 14, 6]
      : [52, 30, 22];
  base.addColorStop(0, toneHex(accentH.H, Math.max(accentH.C * 0.55, 0.05), tones[0]));
  base.addColorStop(0.55, toneHex(accentH.H, Math.max(accentH.C * 0.75, 0.08), tones[1]));
  base.addColorStop(1, toneHex(accentH.H, Math.max(accentH.C * 0.6, 0.06), tones[2]));
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  const cx = size * (0.28 + rnd() * 0.44);
  const cy = size * (0.22 + rnd() * 0.4);
  const glow = ctx.createRadialGradient(cx, cy, 10, cx, cy, size * 0.72);
  glow.addColorStop(0, withAlpha(pal.accent, dark ? 0.4 : 0.32));
  glow.addColorStop(0.45, withAlpha(pal.accent, 0.1));
  glow.addColorStop(1, withAlpha(pal.accent, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  // 一轮月亮/唱片,带细密的纹路。
  const moonX = size * (0.62 + rnd() * 0.16);
  const moonY = size * (0.3 + rnd() * 0.12);
  const moonR = size * (0.1 + rnd() * 0.05);
  ctx.fillStyle = withAlpha(
    toneHex(accentH.H, 0.03, dark ? 92 : 90),
    dark ? 0.58 : 0.62,
  );
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = withAlpha(dark ? "#FFFFFF" : pal.on, dark ? 0.1 : 0.12);
  ctx.lineWidth = 1.2;
  for (let i = 1; i < 6; i += 1) {
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR + i * 18, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 几条横穿画面的细谱线。
  ctx.strokeStyle = withAlpha(dark ? "#FFFFFF" : pal.on, dark ? 0.08 : 0.1);
  for (let i = 0; i < 9; i += 1) {
    const y = size * (0.52 + i * 0.038);
    ctx.beginPath();
    ctx.moveTo(-20, y + Math.sin(i) * 14);
    ctx.bezierCurveTo(
      size * 0.3,
      y - 18,
      size * 0.7,
      y + 22,
      size + 20,
      y - 8,
    );
    ctx.stroke();
  }

  // 半透明的波形柱。
  for (let i = 0; i < 22; i += 1) {
    const w = 3 + rnd() * 9;
    const h = size * (0.04 + rnd() * 0.3);
    const x = size * (0.08 + i * 0.04);
    ctx.fillStyle = withAlpha(dark ? "#FFFFFF" : pal.bg, 0.22 + rnd() * 0.24);
    ctx.fillRect(x, size * 0.68 - h / 2, w, h);
  }

  // 确定性颗粒:同一首歌两次渲染必须完全一致。
  for (let i = 0; i < 900; i += 1) {
    const x = rnd() * size;
    const y = rnd() * size;
    const a = 0.015 + rnd() * 0.035;
    ctx.fillStyle = dark ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(x, y, 1.4, 1.4);
  }
  // 调色板每改一次就会得到一张新画面;只留最近十几张,避免大 canvas 越积越多。
  if (artCache.size >= 12) {
    const oldest = artCache.keys().next().value;
    if (oldest) artCache.delete(oldest);
  }
  artCache.set(cacheKey, canvas);
  return canvas;
}

/* ------------------------------------------------------------------ */
/* 渲染环境与适配                                                      */
/* ------------------------------------------------------------------ */

interface RenderEnv {
  ctx: CanvasRenderingContext2D;
  doc: ShareDoc;
  state: ShareCardState;
  pal: CardPalette;
  analysis: CoverAnalysis;
  cover: CanvasImageSource;
  qrLogo: CanvasImageSource | null;
  dark: boolean;
  jpFont: ShareCardState["jpFont"];
  zhFont: ShareCardState["zhFont"];
  extras: ShareExtras;
  lines: ShareLine[];
  focus: Set<number>;
  hits: ShareHit[];
  gapMult: number;
}

interface Params {
  fs: number;
  cover: number;
  lines: ShareLine[];
  off: number;
}

type LayoutFn = (
  env: RenderEnv,
  p: Params,
  H: number,
  draw: boolean,
) => number;

const CENTERED: ShareTemplate[] = ["compact", "classic", "stage"];

function pushHit(
  env: RenderEnv,
  line: ShareLine,
  x: number,
  y: number,
  w: number,
  h: number,
  gap: number,
): void {
  env.hits.push({
    id: line.id,
    x,
    y: y - gap / 2,
    w,
    h: h + gap,
  });
}

function initialParams(
  env: RenderEnv,
  template: ShareTemplate,
  H: number,
): Params {
  let cover = 0;
  if (template === "compact") cover = 76;
  else if (template === "classic") cover = H ? Math.min(420, H * 0.46) : 420;
  else if (template === "quiet") cover = H ? Math.min(214, H * 0.3) : 214;
  else if (template === "stage") cover = 64;
  return { fs: env.state.scale, cover, lines: env.lines, off: 0 };
}

function minCover(template: ShareTemplate): number {
  if (template === "classic") return 210;
  if (template === "quiet") return 120;
  if (template === "compact" || template === "stage") return 56;
  return 0;
}

function dropOneLine(lines: ShareLine[], focus: Set<number>): ShareLine[] {
  const anchor = Math.max(
    0,
    lines.findIndex((line) => focus.has(line.id)),
  );
  let worst = 0;
  let worstScore = -Infinity;
  lines.forEach((line, i) => {
    if (focus.has(line.id)) return;
    const score = Math.abs(i - anchor) + (i > anchor ? 0.25 : 0);
    if (score > worstScore) {
      worstScore = score;
      worst = i;
    }
  });
  return lines.filter((_, i) => i !== worst);
}

function fitParams(
  env: RenderEnv,
  template: ShareTemplate,
  H: number,
): { params: Params; dropped: number } {
  const params = initialParams(env, template, H);
  if (!H) return { params, dropped: 0 };
  const baseFs = params.fs;
  let dropped = 0;
  for (let guard = 0; guard < 90; guard += 1) {
    const bottom = LAYOUTS[template](env, params, H, false);
    if (bottom <= H + 0.5) break;
    if (params.cover > minCover(template)) {
      params.cover = Math.max(
        minCover(template),
        params.cover - (template === "classic" || template === "quiet" ? 18 : 4),
      );
    } else if (params.fs > baseFs * 0.72) {
      params.fs = Math.max(baseFs * 0.72, params.fs * 0.95);
    } else if (params.lines.length > 1) {
      params.lines = dropOneLine(params.lines, env.focus);
      dropped += 1;
    } else {
      break;
    }
  }
  return { params, dropped };
}

/* ------------------------------------------------------------------ */
/* 模板                                                                */
/* ------------------------------------------------------------------ */

function drawTitleBlock(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  x: number,
  y: number,
  maxW: number,
  align: "left" | "center",
  color: string,
  subColor: string,
  draw: boolean,
): number {
  let cursor = y;
  const title = env.state.showTitle ? env.doc.title.trim() : "";
  const artist = env.state.showArtist ? env.doc.artist.trim() : "";
  if (title) {
    setFont(ctx, 700, 22, uiJpFamily());
    const lines = wrapAtoms(
      wrapMeasure(ctx, { ...specFor("compact", 1, 1), size: 22, rSize: 0, band: 0 }, uiJpFamily(), false),
      atomsFromText(title),
      maxW,
    ).slice(0, 2);
    lines.forEach((line) => {
      const total = line.reduce(
        (sum, atom) => sum + ctx.measureText(atom.text).width,
        0,
      );
      if (draw) {
        ctx.fillStyle = color;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          line.map((a) => a.text).join(""),
          align === "center" ? x + maxW / 2 - total / 2 : x,
          cursor + 15,
        );
      }
      cursor += 30;
    });
  }
  if (artist) {
    if (title) cursor += 2;
    setFont(ctx, 400, 14, uiJpFamily());
    if (draw) {
      ctx.fillStyle = subColor;
      ctx.textAlign = align === "center" ? "center" : "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        ellipsize(ctx, artist, maxW),
        align === "center" ? x + maxW / 2 : x,
        cursor + 10,
      );
    }
    cursor += 20;
  }
  return cursor - y;
}

function drawLyricsBlock(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  p: Params,
  spec: LineSpec,
  x: number,
  maxW: number,
  y: number,
  align: "left" | "center",
  colors: ExtraColors,
  draw: boolean,
  focusAccent = true,
): number {
  let cursor = y;
  const gap = 18 * p.fs * env.gapMult;
  p.lines.forEach((line, i) => {
    if (i) cursor += gap;
    const m = measureLine(
      ctx,
      env,
      line,
      spec,
      env.state.showRuby,
      env.state.showTrans,
      env.state.showRomaji,
      maxW,
    );
    const focused = env.focus.has(line.id);
    const dim = env.focus.size > 0 && !focused;
    const lineColors = {
      orig: dim
        ? withAlpha(colors.text, 0.34)
        : focused && focusAccent
          ? colors.accent
          : colors.text,
      trans: dim ? withAlpha(colors.sub, 0.34) : colors.sub,
      romaji: dim ? withAlpha(colors.sub, 0.3) : withAlpha(colors.sub, 0.86),
    };
    if (draw) {
      if (focused && focusAccent && align === "left") {
        ctx.fillStyle = colors.accent;
        roundRect(ctx, x - 12, cursor + 3, 3, Math.max(12, m.total - 6), 1.5);
        ctx.fill();
      }
      drawMeasured(
        ctx,
        m,
        env,
        spec,
        x,
        cursor,
        maxW,
        align,
        lineColors,
        env.state.showRuby,
      );
      if (focused && focusAccent && align === "center") {
        const uw = Math.min(maxW * 0.42, 96);
        ctx.fillStyle = withAlpha(colors.accent, 0.8);
        roundRect(ctx, x + maxW / 2 - uw / 2, cursor + m.total + 4, uw, 2, 1);
        ctx.fill();
      }
    }
    pushHit(env, line, x, cursor, maxW, m.total, gap);
    cursor += m.total;
  });
  return cursor - y;
}

/* ---- 紧凑 ---- */

const compact: LayoutFn = (env, p, H, draw) => {
  const { ctx, pal } = env;
  const spec = specFor("compact", p.fs, env.gapMult);
  const x = PAD;
  const maxW = DESIGN_WIDTH - PAD * 2;
  let y = 38 + p.off;

  if (draw) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, DESIGN_WIDTH, H || 2000);
    const wash = ctx.createLinearGradient(0, 0, DESIGN_WIDTH * 0.9, H || 1200);
    wash.addColorStop(0, withAlpha(pal.container, pal.isDark ? 0.5 : 0.7));
    wash.addColorStop(0.55, withAlpha(pal.bg, 0));
    wash.addColorStop(1, withAlpha(pal.accent, pal.isDark ? 0.06 : 0.05));
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, DESIGN_WIDTH, H || 2000);
  }

  const titleH = drawTitleBlock(
    ctx,
    env,
    x + p.cover + 18,
    y + 2,
    maxW - p.cover - 18,
    "left",
    pal.on,
    withAlpha(pal.on, 0.66),
    false,
  );
  const headH = Math.max(p.cover, titleH);
  if (draw) {
    drawRoundCover(
      ctx,
      env.cover,
      x,
      y + (headH - p.cover) / 2,
      p.cover,
      p.cover,
      14,
    );
    drawTitleBlock(
      ctx,
      env,
      x + p.cover + 18,
      y + (headH - titleH) / 2 + 2,
      maxW - p.cover - 18,
      "left",
      pal.on,
      withAlpha(pal.on, 0.66),
      true,
    );
  }
  y += headH + 30;

  const colors: ExtraColors = {
    text: pal.on,
    sub: pal.onVar,
    accent: pal.accent,
    track: pal.track,
    qrBg: "#FFFFFF",
    qrFg: "#15110D",
    signature: withAlpha(pal.on, 0.6),
  };
  y += drawLyricsBlock(
    ctx,
    env,
    p,
    spec,
    x,
    maxW,
    y,
    env.state.align,
    colors,
    draw,
  );
  y += 10;
  const vocabH = drawVocab(ctx, env, x, y, maxW, draw, colors);
  if (vocabH) y += vocabH + 16;
  const note = measureNote(ctx, env, spec, maxW);
  const dateH = drawDate(ctx, env.extras, colors.sub, x + maxW, y + 10, draw);
  if (dateH) y += dateH;
  y = drawFooter(
    ctx,
    env,
    colors,
    x,
    x + maxW,
    y,
    H,
    draw,
    note,
    maxW,
    env.state.align,
    68,
  );
  if (H) {
    drawSignature(ctx, colors.signature, x + maxW, H - SIGNATURE_BASELINE, draw);
    return y > H ? y + 20 : H;
  }
  if (draw) drawSignature(ctx, colors.signature, x + maxW, y + 16, draw);
  return y + 28;
};

/* ---- 经典 ---- */

const classic: LayoutFn = (env, p, H, draw) => {
  const { ctx, pal } = env;
  const spec = specFor("classic", p.fs, env.gapMult);
  const x = PAD;
  const maxW = DESIGN_WIDTH - PAD * 2;
  const coverH = Math.max(0, Math.min(p.cover, H ? H * 0.58 : p.cover));
  let y = p.off;

  if (draw) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, DESIGN_WIDTH, H || 2000);
    drawCoverFit(ctx, env.cover, 0, y, DESIGN_WIDTH, coverH, 0.5, 0.34);
    const edge = env.analysis.edges.bottom;
    const gap =
      Math.abs(hexToOklch(edge).L - hexToOklch(pal.bg).L) * 0.7 +
      Math.abs(hexToOklch(edge).C - hexToOklch(pal.bg).C);
    if (gap < 0.16) {
      const fade = gap < 0.09 ? 116 : 54;
      const g = ctx.createLinearGradient(0, y + coverH - fade, 0, y + coverH);
      g.addColorStop(0, withAlpha(pal.bg, 0));
      g.addColorStop(1, pal.bg);
      ctx.fillStyle = g;
      ctx.fillRect(0, y + coverH - fade, DESIGN_WIDTH, fade + 1);
    }
  }

  y += coverH + 24;
  const titleH = drawTitleBlock(
    ctx,
    env,
    x,
    y,
    maxW,
    env.state.align,
    pal.on,
    pal.onVar,
    draw,
  );
  y += titleH + 26;
  const colors: ExtraColors = {
    text: pal.on,
    sub: pal.onVar,
    accent: pal.accent,
    track: pal.track,
    qrBg: "#FFFFFF",
    qrFg: "#15110D",
    signature: withAlpha(pal.on, 0.58),
  };
  y += drawLyricsBlock(
    ctx,
    env,
    p,
    spec,
    x,
    maxW,
    y,
    env.state.align,
    colors,
    draw,
  );
  y += 10;
  const vocabH = drawVocab(ctx, env, x, y, maxW, draw, colors);
  if (vocabH) y += vocabH + 16;
  const note = measureNote(ctx, env, spec, maxW);
  const dateH = drawDate(ctx, env.extras, colors.sub, x + maxW, y + 10, draw);
  if (dateH) y += dateH;
  y = drawFooter(
    ctx,
    env,
    colors,
    x,
    x + maxW,
    y,
    H,
    draw,
    note,
    maxW,
    env.state.align,
    64,
  );
  if (H) {
    drawSignature(ctx, colors.signature, x + maxW, H - SIGNATURE_BASELINE, draw);
    return y > H ? y + 20 : H;
  }
  if (draw) drawSignature(ctx, colors.signature, x + maxW, y + 16, draw);
  return y + 30;
};

/* ---- 照片模板共用部分 ---- */

function photoInk(dark: boolean) {
  return dark
    ? {
        ink: "#FFFFFF",
        ink2: "rgba(255,255,255,0.8)",
        sub: "rgba(255,255,255,0.74)",
        tone: "0,0,0",
        wave: "#FFFFFF",
        track: "rgba(255,255,255,0.28)",
        signature: "rgba(255,255,255,0.62)",
      }
    : {
        ink: "#15171C",
        ink2: "rgba(21,23,28,0.8)",
        sub: "rgba(21,23,28,0.7)",
        tone: "255,255,255",
        wave: "#15171C",
        track: "rgba(21,23,28,0.24)",
        signature: "rgba(21,23,28,0.6)",
      };
}

function textShades(
  ctx: CanvasRenderingContext2D,
  H: number,
  lyricsTop: number,
  dark: boolean,
): void {
  const tone = dark ? "0,0,0" : "255,255,255";
  const top = ctx.createLinearGradient(0, 0, 0, 140);
  top.addColorStop(0, `rgba(${tone}, ${dark ? 0.46 : 0.58})`);
  top.addColorStop(1, `rgba(${tone}, 0)`);
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, DESIGN_WIDTH, 140);
  const from = Math.max(0, lyricsTop - 100);
  const bottom = ctx.createLinearGradient(0, from, 0, H);
  bottom.addColorStop(0, `rgba(${tone}, 0)`);
  bottom.addColorStop(0.36, `rgba(${tone}, ${dark ? 0.44 : 0.58})`);
  bottom.addColorStop(1, `rgba(${tone}, ${dark ? 0.72 : 0.84})`);
  ctx.fillStyle = bottom;
  ctx.fillRect(0, from, DESIGN_WIDTH, H - from);
}

function drawPhotoHeader(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  ink: ReturnType<typeof photoInk>,
  draw: boolean,
): number {
  if (draw) setFont(ctx, 400, 10.5, uiZhFamily());
  const dateW =
    env.extras.date && env.extras.dateText.trim()
      ? ctx.measureText(env.extras.dateText.trim()).width + 26
      : 0;
  if (draw) {
    drawRoundCover(ctx, env.cover, 32, 32, 64, 64, 14);
    const x = 110;
    const maxW = DESIGN_WIDTH - x - 32 - dateW;
    let y = env.doc.artist ? 58 : 64;
    if (env.state.showTitle && env.doc.title) {
      setFont(ctx, 600, 17, uiJpFamily());
      ctx.fillStyle = ink.ink;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(ellipsize(ctx, env.doc.title, maxW), x, y);
      y += 21;
    }
    if (env.state.showArtist && env.doc.artist) {
      setFont(ctx, 400, 12.5, uiJpFamily());
      ctx.fillStyle = ink.sub;
      ctx.fillText(ellipsize(ctx, env.doc.artist, maxW), x, y);
    }
    if (env.extras.date) {
      setFont(ctx, 400, 10.5, uiZhFamily());
      ctx.fillStyle = ink.sub;
      drawSpaced(ctx, env.extras.dateText.trim(), DESIGN_WIDTH - 32, 64, 0.7, "right");
    }
  }
  return 96;
}

interface PhotoBlock {
  top: number;
  height: number;
  gap: number;
  measures: MeasuredLine[];
  spec: LineSpec;
  note: NoteMetrics | null;
  footerH: number;
}

function photoBlock(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  p: Params,
  H: number,
  spec: LineSpec,
): PhotoBlock {
  const maxW = DESIGN_WIDTH - 64;
  const gap = 20 * p.fs * env.gapMult;
  const measures: MeasuredLine[] = p.lines.map((line) =>
    measureLine(
      ctx,
      env,
      line,
      spec,
      env.state.showRuby,
      env.state.showTrans,
      env.state.showRomaji,
      maxW,
    ),
  );
  const height =
    measures.reduce((sum, m) => sum + m.total, 0) +
    Math.max(0, measures.length - 1) * gap;
  const note = measureNote(ctx, env, spec, maxW);
  const footerH = footerFlowHeight(env, note, 56);
  const bottomPad = 16 + footerH;
  return {
    top: Math.max(132, H - bottomPad - height),
    height,
    gap,
    measures,
    spec,
    note,
    footerH,
  };
}

function drawPhotoLyrics(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  block: PhotoBlock,
  H: number,
  ink: ReturnType<typeof photoInk>,
  draw: boolean,
): void {
  const x = 32;
  const maxW = DESIGN_WIDTH - 64;
  let y = block.top;
  block.measures.forEach((m, i) => {
    if (i) y += block.gap;
    const focused = env.focus.has(m.line.id);
    const dim = env.focus.size > 0 && !focused;
    if (draw) {
      drawMeasured(
        ctx,
        m,
        env,
        block.spec,
        x,
        y,
        maxW,
        "left",
        {
          orig: dim ? withAlpha(ink.ink, 0.38) : ink.ink,
          trans: dim ? withAlpha(ink.ink2, 0.34) : ink.ink2,
          romaji: dim ? withAlpha(ink.ink2, 0.3) : withAlpha(ink.ink2, 0.8),
        },
        env.state.showRuby,
      );
    }
    pushHit(env, m.line, x, y, maxW, m.total, 20);
    y += m.total;
  });
  const colors: ExtraColors = {
    text: ink.ink,
    sub: ink.ink2,
    accent: ink.wave,
    track: ink.track,
    qrBg: "#FFFFFF",
    qrFg: "#15110D",
    signature: ink.signature,
  };
  drawFooter(
    ctx,
    env,
    colors,
    x,
    DESIGN_WIDTH - 32,
    y,
    H,
    draw,
    block.note,
    maxW,
    env.state.align,
    56,
  );
  drawSignature(ctx, ink.signature, DESIGN_WIDTH - 32, H - SIGNATURE_BASELINE, draw);
}

function drawPhotoBackground(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  H: number,
  sigma: number,
  draw: boolean,
): void {
  if (!draw) return;
  ctx.save();
  ctx.filter = `blur(${sigma}px)`;
  drawCoverFit(ctx, env.cover, -20, -20, DESIGN_WIDTH + 40, H + 40, 0.5, 0.5);
  ctx.restore();
}

/* ---- 沉浸 ---- */

const immersive: LayoutFn = (env, p, H, draw) => {
  const { ctx } = env;
  const ink = photoInk(env.dark);
  const spec = specFor("immersive", p.fs, env.gapMult);
  const block = photoBlock(ctx, env, p, H, spec);
  const required = 132 + block.height + block.footerH + 16;
  if (!draw) return required;
  const sigma = env.state.blur === "light" ? 4 : env.state.blur === "heavy" ? 18 : 10;
  drawPhotoBackground(ctx, env, H, sigma, draw);
  ctx.fillStyle = `rgba(${ink.tone}, ${env.dark ? 0.22 : 0.26})`;
  ctx.fillRect(0, 0, DESIGN_WIDTH, H);
  textShades(ctx, H, block.top, env.dark);
  drawPhotoHeader(ctx, env, ink, draw);
  drawPhotoLyrics(ctx, env, block, H, ink, draw);
  return required;
};

/* ---- 景深 ---- */

function croppedCover(
  ctx: CanvasRenderingContext2D,
  env: RenderEnv,
  x: number,
  y: number,
  w: number,
  h: number,
  fx: number,
  blur: number,
): void {
  const [sw, sh] = imageSize(env.cover);
  if (!sw || !sh) return;
  const scale = Math.max(w / sw, h / sh);
  const cw = w / scale;
  const ch = h / scale;
  const sx = (sw - cw) * fx;
  const sy = (sh - ch) * 0.5;
  ctx.save();
  if (blur) ctx.filter = `blur(${blur}px)`;
  ctx.drawImage(env.cover, sx, sy, cw, ch, x, y, w, h);
  ctx.restore();
}

const depth: LayoutFn = (env, p, H, draw) => {
  const { ctx } = env;
  const ink = photoInk(env.dark);
  const spec = specFor("depth", p.fs, env.gapMult);
  const block = photoBlock(ctx, env, p, H, spec);
  const required = 132 + block.height + block.footerH + 16;
  if (!draw) return required;
  const fx = env.state.cropX ?? env.analysis.focus.x ?? 0.5;
  const sigma = env.state.blur === "light" ? 12 : env.state.blur === "heavy" ? 34 : 22;
  const S = H * 1.04;
  const x0 = Math.min(0, Math.max(DESIGN_WIDTH - S, DESIGN_WIDTH / 2 - fx * S));
  const y0 = (H - S) / 2;
  croppedCover(ctx, env, x0, y0, S, S, 0.5, 0);

  // 第二层模糊副本,用竖向蒙版让画面底部渐柔。
  const layer = document.createElement("canvas");
  layer.width = Math.round(DESIGN_WIDTH);
  layer.height = Math.round(H);
  const lg = layer.getContext("2d");
  if (lg) {
    croppedCover(lg, env, x0, y0, S, S, 0.5, sigma);
    lg.globalCompositeOperation = "destination-in";
    const mask = lg.createLinearGradient(0, 0, 0, H);
    mask.addColorStop(0, "rgba(0,0,0,0)");
    mask.addColorStop(0.42, "rgba(0,0,0,0)");
    mask.addColorStop(0.7, "rgba(0,0,0,0.85)");
    mask.addColorStop(1, "rgba(0,0,0,1)");
    lg.fillStyle = mask;
    lg.fillRect(0, 0, DESIGN_WIDTH, H);
    ctx.drawImage(layer, 0, 0, DESIGN_WIDTH, H);
  }
  ctx.fillStyle = `rgba(${ink.tone}, ${env.dark ? 0.12 : 0.16})`;
  ctx.fillRect(0, 0, DESIGN_WIDTH, H);
  textShades(ctx, H, block.top, env.dark);
  drawPhotoHeader(ctx, env, ink, draw);
  drawPhotoLyrics(ctx, env, block, H, ink, draw);
  return required;
};

/* ---- 留白 ---- */

function drawVertical(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  top: number,
  size: number,
  spacing: number,
): number {
  let y = top;
  for (const ch of text) {
    if (ch === " ") {
      y += size * 0.45;
      continue;
    }
    const latin = /[A-Za-z0-9]/.test(ch);
    const adv = latin ? ctx.measureText(ch).width : size;
    ctx.save();
    ctx.translate(cx, y + adv / 2);
    if (latin) ctx.rotate(Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    y += adv + size * spacing;
  }
  return y - top;
}

function verticalHeight(
  ctx: CanvasRenderingContext2D,
  text: string,
  size: number,
  spacing: number,
): number {
  let h = 0;
  for (const ch of text) {
    if (ch === " ") {
      h += size * 0.45;
      continue;
    }
    h += (/[A-Za-z0-9]/.test(ch) ? ctx.measureText(ch).width : size) + size * spacing;
  }
  return Math.max(0, h - size * spacing);
}

const quiet: LayoutFn = (env, p, H, draw) => {
  const { ctx, pal } = env;
  const spec = specFor("quiet", p.fs, env.gapMult);
  const baseH = H || 960;
  const topY = baseH <= 640 ? 54 : baseH <= 760 ? 76 : 96;
  const x = 40;
  const maxW = DESIGN_WIDTH - 80;
  const cover = p.cover;
  const colors: ExtraColors = {
    text: pal.on,
    sub: pal.onVar,
    accent: pal.accent,
    track: pal.track,
    qrBg: "#FFFFFF",
    qrFg: "#15110D",
    signature: withAlpha(pal.on, 0.56),
  };

  if (draw) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, DESIGN_WIDTH, H || 2000);
    drawRoundCover(ctx, env.cover, x, topY + p.off, cover, cover, 6);
    if (env.extras.date) {
      setFont(ctx, 400, 10.5, uiZhFamily());
      ctx.fillStyle = pal.onVar;
      drawSpaced(ctx, env.extras.dateText.trim(), DESIGN_WIDTH - x, Math.max(28, topY / 2), 1.2, "right");
    }
  }

  let lyricTop = topY + cover + 44 + p.off;
  const maxV = Math.max(90, lyricTop - 40 - topY);
  const title = env.state.showTitle ? env.doc.title.trim() : "";
  const artist = env.state.showArtist ? env.doc.artist.trim() : "";
  if (draw && title) {
    const fam = uiJpFamily();
    let size = 22;
    setFont(ctx, 500, size, fam);
    const h0 = verticalHeight(ctx, title, size, 0.3);
    if (h0 > maxV) {
      size = Math.max(12, (size * maxV) / h0);
      setFont(ctx, 500, size, fam);
    }
    ctx.fillStyle = pal.on;
    drawVertical(ctx, title, DESIGN_WIDTH - x - 8, topY, size, 0.3);
  }
  if (draw && artist) {
    const fam = uiJpFamily();
    let size = 12;
    setFont(ctx, 400, size, fam);
    const h0 = verticalHeight(ctx, artist, size, 0.26);
    if (h0 > maxV) {
      size = Math.max(9, (size * maxV) / h0);
      setFont(ctx, 400, size, fam);
    }
    ctx.fillStyle = pal.onVar;
    drawVertical(
      ctx,
      artist,
      DESIGN_WIDTH - x - (title ? 40 : 10),
      topY,
      size,
      0.26,
    );
  }

  const lyricW = maxW - (title || artist ? 34 : 0);
  lyricTop += drawLyricsBlock(
    ctx,
    env,
    p,
    spec,
    x,
    lyricW,
    lyricTop,
    env.state.align,
    colors,
    draw,
  );
  let y = lyricTop + 18;
  const vocabH = drawVocab(ctx, env, x, y, maxW - 30, draw, colors);
  if (vocabH) y += vocabH + 14;
  const note = measureNote(ctx, env, spec, lyricW);
  y = drawFooter(
    ctx,
    env,
    colors,
    x,
    DESIGN_WIDTH - x,
    y,
    H,
    draw,
    note,
    lyricW,
    env.state.align,
    60,
  );
  if (H) {
    drawSignature(ctx, colors.signature, DESIGN_WIDTH - x, H - SIGNATURE_BASELINE, draw);
    return y > H ? y + 20 : H;
  }
  if (draw) drawSignature(ctx, colors.signature, DESIGN_WIDTH - x, y + 22, draw);
  return y + 32;
};

/* ---- 舞台 ---- */

const stage: LayoutFn = (env, p, H, draw) => {
  const { ctx } = env;
  const accent = env.pal.accent;
  const on = "#F7EEE3";
  const sub = "rgba(247,238,227,0.68)";
  const spec = specFor("stage", p.fs, env.gapMult);
  const maxW = DESIGN_WIDTH - 72;
  const x = 36;
  const colors: ExtraColors = {
    text: on,
    sub,
    accent,
    track: "rgba(247,238,227,0.18)",
    qrBg: "#FFFFFF",
    qrFg: "#15110D",
    signature: "rgba(247,238,227,0.58)",
  };

  const title = env.state.showTitle ? env.doc.title.trim() : "";
  const artist = env.state.showArtist ? env.doc.artist.trim() : "";
  const headerH = 28 + p.cover + 88;
  const gap = 22 * p.fs * env.gapMult;
  const measures = p.lines.map((line) =>
    measureLine(
      ctx,
      env,
      line,
      spec,
      env.state.showRuby,
      env.state.showTrans,
      env.state.showRomaji,
      maxW,
    ),
  );
  const blockH =
    measures.reduce((sum, m) => sum + m.total, 0) +
    Math.max(0, measures.length - 1) * gap;
  const note = measureNote(ctx, env, spec, maxW);
  const footerH = footerFlowHeight(env, note, 60);
  const bottomPad = 30;
  const natural = headerH + 24 + blockH + footerH + bottomPad;
  const totalH = H || Math.max(720, natural);
  const topLimit = headerH + 24;
  const bottomLimit = totalH - bottomPad - footerH;
  let y = H
    ? Math.max(topLimit, Math.min(bottomLimit - blockH, (topLimit + bottomLimit - blockH) / 2))
    : topLimit;

  if (draw) {
    const bg = ctx.createLinearGradient(0, 0, DESIGN_WIDTH, totalH);
    bg.addColorStop(0, "#181310");
    bg.addColorStop(0.55, "#100D0B");
    bg.addColorStop(1, "#080706");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, DESIGN_WIDTH, totalH);
    const glow = ctx.createRadialGradient(
      DESIGN_WIDTH / 2,
      40,
      10,
      DESIGN_WIDTH / 2,
      40,
      DESIGN_WIDTH * 0.8,
    );
    glow.addColorStop(0, withAlpha(accent, 0.3));
    glow.addColorStop(1, withAlpha(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, DESIGN_WIDTH, 300);
    const bottomGlow = ctx.createRadialGradient(
      DESIGN_WIDTH / 2,
      totalH,
      10,
      DESIGN_WIDTH / 2,
      totalH,
      DESIGN_WIDTH * 0.7,
    );
    bottomGlow.addColorStop(0, withAlpha(accent, 0.14));
    bottomGlow.addColorStop(1, withAlpha(accent, 0));
    ctx.fillStyle = bottomGlow;
    ctx.fillRect(0, totalH - 320, DESIGN_WIDTH, 320);

    // 巨大的半透明「唄」给深色卡片一点舞台背景。
    setFont(ctx, 700, 260, uiJpFamily());
    ctx.fillStyle = withAlpha(accent, 0.055);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("唄", DESIGN_WIDTH / 2, totalH * 0.54);

    drawRoundCover(ctx, env.cover, DESIGN_WIDTH / 2 - p.cover / 2, 28, p.cover, p.cover, 14);
    setFont(ctx, 600, 9.5, uiZhFamily());
    ctx.fillStyle = withAlpha(accent, 0.9);
    drawSpaced(ctx, "UTA LEARN NEXT", DESIGN_WIDTH / 2, 28 + p.cover + 18, 1.8, "center");
    if (title) {
      setFont(ctx, 700, 23, uiJpFamily());
      ctx.fillStyle = on;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        ellipsize(ctx, title, DESIGN_WIDTH - 80),
        DESIGN_WIDTH / 2,
        28 + p.cover + 42,
      );
    }
    if (artist) {
      setFont(ctx, 400, 12.5, uiJpFamily());
      ctx.fillStyle = sub;
      ctx.textAlign = "center";
      ctx.fillText(
        ellipsize(ctx, artist, DESIGN_WIDTH - 80),
        DESIGN_WIDTH / 2,
        28 + p.cover + 62,
      );
    }
    if (env.extras.date) {
      setFont(ctx, 400, 10.5, uiZhFamily());
      ctx.fillStyle = withAlpha(sub, 0.9);
      drawSpaced(ctx, env.extras.dateText.trim(), DESIGN_WIDTH - 30, 38, 0.7, "right");
    }
  }

  measures.forEach((m, i) => {
    if (i) y += gap;
    const focused = env.focus.has(m.line.id);
    const dim = env.focus.size > 0 && !focused;
    const align = env.state.align;
    if (draw) {
      drawMeasured(
        ctx,
        m,
        env,
        spec,
        x,
        y,
        maxW,
        align,
        {
          orig: dim ? withAlpha(on, 0.32) : focused ? accent : on,
          trans: dim ? withAlpha(sub, 0.3) : sub,
          romaji: dim ? withAlpha(sub, 0.28) : withAlpha(sub, 0.78),
        },
        env.state.showRuby,
      );
      if (focused) {
        const w = Math.min(70, maxW * 0.3);
        ctx.fillStyle = accent;
        roundRect(
          ctx,
          align === "center" ? DESIGN_WIDTH / 2 - w / 2 : x,
          y + m.total + 3,
          w,
          2.4,
          1.2,
        );
        ctx.fill();
      }
    }
    pushHit(env, m.line, x, y, maxW, m.total, gap);
    y += m.total;
  });

  drawFooter(
    ctx,
    env,
    colors,
    x,
    DESIGN_WIDTH - x,
    y,
    H,
    draw,
    note,
    maxW,
    env.state.align,
    60,
  );
  if (draw) drawSignature(ctx, colors.signature, DESIGN_WIDTH - x, totalH - SIGNATURE_BASELINE, true);
  return natural;
};

const LAYOUTS: Record<ShareTemplate, LayoutFn> = {
  compact,
  classic,
  immersive,
  depth,
  quiet,
  stage,
};

/* ------------------------------------------------------------------ */
/* 对外渲染接口                                                        */
/* ------------------------------------------------------------------ */

export function renderShareCard(
  canvas: HTMLCanvasElement,
  doc: ShareDoc,
  state: ShareCardState,
  assets: ShareAssets,
  opts: ShareRenderOptions,
): ShareRenderResult {
  const template = state.template;
  const ratio = ratioFor(template, state.ratio);
  const analysis = assets.analysis ?? syntheticAnalysis(state.seed, null);
  const info = TEMPLATE_INFO[template];
  // 自动生成的封面没有可测的亮度;照片模板会把它压暗并用白字,
  // 自动明暗必须和这个决定保持一致。
  const dark =
    template === "stage"
      ? true
      : info.photo && !assets.analysis && state.dark === "auto"
        ? true
        : resolveDark(state.dark, analysis.meanL);
  const pal = cardPalette({
    seed: state.seed,
    accent: analysis.accent,
    style: state.style,
    dark,
  });
  const cover = assets.cover ?? makeDefaultArt(doc, pal, dark, info.photo);
  const extras = effectiveExtras(template, state.extras);
  const lines = selectedLines(doc, state);
  const focus = focusedIds(doc, state);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持 Canvas 2D");
  const env: RenderEnv = {
    ctx,
    doc,
    state,
    pal,
    analysis,
    cover,
    qrLogo: assets.qrLogo ?? null,
    dark,
    jpFont: state.jpFont,
    zhFont: state.zhFont,
    extras,
    lines,
    focus,
    hits: [],
    gapMult: LINE_GAP_MULT[state.lineGap],
  };

  const fixedH = ratio === "auto" ? 0 : RATIO_HEIGHT[ratio];
  const { params, dropped } = fitParams(env, template, fixedH);
  let H = fixedH;
  if (!H) {
    const natural = LAYOUTS[template](env, params, 0, false);
    H = Math.max(MIN_AUTO_HEIGHT, Math.min(MAX_AUTO_HEIGHT, Math.ceil(natural)));
    if (H > natural && CENTERED.includes(template)) {
      params.off = (H - natural) / 2;
    }
  } else if (CENTERED.includes(template)) {
    const natural = LAYOUTS[template](env, params, fixedH, false);
    params.off = Math.max(0, (fixedH - natural) / 2);
  }

  let scale = Math.max(0.5, opts.scale);
  const maxArea = opts.maxArea ?? MAX_EXPORT_AREA;
  if (DESIGN_WIDTH * scale * H * scale > maxArea) {
    scale = Math.sqrt(maxArea / (DESIGN_WIDTH * H));
  }
  canvas.width = Math.max(1, Math.round(DESIGN_WIDTH * scale));
  canvas.height = Math.max(1, Math.round(H * scale));
  const actualScale = canvas.width / DESIGN_WIDTH;
  ctx.setTransform(actualScale, 0, 0, actualScale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  env.hits = [];
  LAYOUTS[template](env, params, H, true);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  return {
    width: DESIGN_WIDTH,
    height: H,
    pixelWidth: canvas.width,
    pixelHeight: canvas.height,
    scale: actualScale,
    ratio,
    hits: env.hits,
    dropped,
  };
}

/** 模板缩略图复用真正的渲染器,点选时看到的和导出的是同一套版式。 */
export function renderShareThumb(
  canvas: HTMLCanvasElement,
  doc: ShareDoc,
  state: ShareCardState,
  assets: ShareAssets,
  template: ShareTemplate,
): void {
  const next: ShareCardState = {
    ...state,
    template,
    ratio: "4:5",
    extras: effectiveExtras(template, state.extras),
  };
  renderShareCard(canvas, doc, next, assets, { scale: 0.34, maxArea: 260_000 });
}
