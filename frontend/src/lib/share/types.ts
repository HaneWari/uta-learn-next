import type { CoverAnalysis } from "./color";
import type { JpFont, ZhFont } from "../fonts";

/** 一段要绘制的歌词文本;带 `reading` 时就是一组振假名。 */
export interface ShareRun {
  text: string;
  reading?: string;
}

/** 可选页脚生词条里的一项。 */
export interface ShareVocab {
  text: string;
  kana?: string;
  zh: string;
  jlpt?: string;
}

/** 一行歌词,已经合并过数据集的覆盖字段。 */
export interface ShareLine {
  id: number;
  index: number;
  plain: string;
  runs: ShareRun[];
  translation?: string;
  romaji?: string;
  vocab: ShareVocab[];
}

export interface ShareDoc {
  title: string;
  artist: string;
  lines: ShareLine[];
  youtubeUrl: string;
  duration: number;
}

export type ShareTemplate =
  | "compact"
  | "classic"
  | "immersive"
  | "depth"
  | "quiet"
  | "stage";

/** 分享图只做竖图和方图:它最终是在手机上看。 */
export type ShareRatio = "auto" | "1:1" | "4:5" | "3:4" | "9:16";
export type ShareStyle = "content" | "tonal" | "vibrant" | "mono" | "paper";
export type ShareDark = "auto" | "light" | "dark";
export type ShareAlign = "left" | "center";
export type ShareBlur = "light" | "mid" | "heavy";
export type ShareLineGap = "tight" | "normal" | "loose";
export type ShareProgressStyle = "wave" | "line";

export interface ShareExtras {
  date: boolean;
  dateText: string;
  note: boolean;
  noteText: string;
  noteSign: string;
  progress: boolean;
  progressStyle: ShareProgressStyle;
  cur: string;
  dur: string;
  qr: boolean;
  link: string;
  source: string;
  vocab: boolean;
}

/**
 * 编辑器持有的全部状态。`pick` / `focus` 存的是 segment id 而不是数组下标,
 * 这样改过歌词、重新打开后不会把重点标到别的行上。
 */
export interface ShareCardState {
  template: ShareTemplate;
  ratio: ShareRatio;
  style: ShareStyle;
  dark: ShareDark;
  jpFont: JpFont;
  zhFont: ZhFont;
  align: ShareAlign;
  scale: number;
  lineGap: ShareLineGap;
  blur: ShareBlur;
  cropX: number | null;
  seed: string;
  showTrans: boolean;
  showRomaji: boolean;
  showRuby: boolean;
  showTitle: boolean;
  showArtist: boolean;
  watermark: boolean;
  pick: number[] | null;
  focus: number[];
  extras: ShareExtras;
}

export interface ShareAssets {
  cover: CanvasImageSource | null;
  analysis: CoverAnalysis | null;
  /** 圆形二维码中心的音符图;未加载时绘制字符兜底。 */
  qrLogo?: CanvasImageSource | null;
}

export interface ShareHit {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShareRenderResult {
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
  scale: number;
  ratio: ShareRatio;
  hits: ShareHit[];
  dropped: number;
}

export interface ShareRenderOptions {
  scale: number;
  maxArea?: number;
}
