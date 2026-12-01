/**
 * 字幕与分享卡使用的字体。
 *
 * 界面本身固定使用霞鹜文楷;这里只描述「日文歌词」和「中文翻译」两条
 * 独立的字体链。所有字体名都走系统字体或随包分发的 Klee One / 霞鹜文楷,
 * 避免用户机器上安装的字体不同导致排版漂移。
 */

export type JpFont = "sans" | "serif" | "round" | "hand" | "klee";
export type ZhFont = "sans" | "serif" | "round" | "hand" | "wenkai";

export const JP_FONT_ORDER: JpFont[] = [
  "klee",
  "hand",
  "round",
  "serif",
  "sans",
];

export const ZH_FONT_ORDER: ZhFont[] = [
  "wenkai",
  "hand",
  "round",
  "serif",
  "sans",
];

export const JP_FONT_LABEL: Record<JpFont, string> = {
  sans: "黑体",
  serif: "明朝",
  round: "圆体",
  hand: "手写",
  klee: "Klee One",
};

export const ZH_FONT_LABEL: Record<ZhFont, string> = {
  sans: "黑体",
  serif: "明朝",
  round: "圆体",
  hand: "手写",
  wenkai: "霞鹜文楷",
};

const SANS_JP =
  '"Yu Gothic UI", "Yu Gothic", YuGothic, "Hiragino Sans", "Noto Sans JP", Meiryo, sans-serif';
const SANS_ZH =
  '"Microsoft YaHei UI", "Microsoft YaHei", "DengXian", "PingFang SC", "Noto Sans SC", "LXGW WenKai Lite", sans-serif';
const SERIF_JP =
  '"Yu Mincho", YuMincho, "Hiragino Mincho ProN", "Noto Serif JP", "SimSun", serif';
const SERIF_ZH =
  '"SimSun", "Songti SC", "STSong", "Noto Serif SC", "LXGW WenKai Lite", serif';
const ROUND_JP =
  '"YouYuan", "幼圆", "Hiragino Maru Gothic ProN", "Yu Gothic UI", "M PLUS Rounded 1c", sans-serif';
const ROUND_ZH =
  '"YouYuan", "幼圆", "Microsoft YaHei UI", "Microsoft YaHei", "LXGW WenKai Lite", sans-serif';
const HAND_JP =
  '"KaiTi", "STKaiti", "Kaiti SC", "STXingkai", "Yu Mincho", serif';
const HAND_ZH =
  '"KaiTi", "STKaiti", "Kaiti SC", "STXingkai", "LXGW WenKai Lite", serif';
const KLEE =
  '"Klee One", "LXGW WenKai Lite", "Kaiti SC", "KaiTi", "Yu Mincho", serif';
const WENKAI =
  '"LXGW WenKai Lite", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';

export const JP_FONT_STACK: Record<JpFont, string> = {
  sans: SANS_JP,
  serif: SERIF_JP,
  round: ROUND_JP,
  hand: HAND_JP,
  klee: KLEE,
};

export const ZH_FONT_STACK: Record<ZhFont, string> = {
  sans: SANS_ZH,
  serif: SERIF_ZH,
  round: ROUND_ZH,
  hand: HAND_ZH,
  wenkai: WENKAI,
};

/**
 * 非字幕文字固定走 UI 字体:中文用随包霞鹜文楷,日文用 Klee One。
 * 分享卡 canvas 里标题、歌手、生词、感言、署名等都复用这两条字体链,
 * 不再继承用户为歌词挑选的字体。
 */
export const UI_JP_FONT_STACK = KLEE;
export const UI_ZH_FONT_STACK = WENKAI;

const fontLoads = new Map<string, Promise<void>>();

function loadFont(family: string): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) {
    return Promise.resolve();
  }
  const cached = fontLoads.get(family);
  if (cached) return cached;
  const task = document.fonts
    .load(`400 16px "${family}"`)
    .then(() => undefined)
    .catch(() => undefined);
  fontLoads.set(family, task);
  return task;
}

/** canvas 不会因为 CSS 里出现了字体名就自动加载 @font-face。 */
export function ensureKleeLoaded(): Promise<void> {
  return loadFont("Klee One");
}

export function ensureUiFontsLoaded(): Promise<void> {
  return Promise.all([loadFont("Klee One"), loadFont("LXGW WenKai Lite")]).then(
    () => undefined,
  );
}
