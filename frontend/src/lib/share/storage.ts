/**
 * 分享卡片持久化。设计状态很小,直接放 localStorage;封面先缩放再以 data
 * URL 存储,整个功能都留在浏览器里,pywebview 窗口也能用。
 */

import { normalizeState } from "./model";
import type { ShareCardState } from "./types";

const STATE_PREFIX = "uta:share-card:v1:";
const COVER_PREFIX = "uta:share-card-cover:v1:";
const MAX_COVER_EDGE = 1600;

function key(prefix: string, song: string): string {
  return prefix + encodeURIComponent(song);
}

export function loadShareState(song: string): ShareCardState {
  try {
    const raw = localStorage.getItem(key(STATE_PREFIX, song));
    return normalizeState(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeState(null);
  }
}

export function saveShareState(song: string, state: ShareCardState): void {
  try {
    localStorage.setItem(key(STATE_PREFIX, song), JSON.stringify(state));
  } catch {
    /* 无痕模式或配额用满都不应该让编辑失效 */
  }
}

export function loadShareCover(song: string): string | null {
  try {
    return localStorage.getItem(key(COVER_PREFIX, song));
  } catch {
    return null;
  }
}

export function saveShareCover(song: string, dataUrl: string | null): void {
  try {
    if (dataUrl) localStorage.setItem(key(COVER_PREFIX, song), dataUrl);
    else localStorage.removeItem(key(COVER_PREFIX, song));
  } catch {
    /* 存不下也保留内存里的封面 */
  }
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片载入失败"));
    img.src = src;
  });
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

/**
 * 规范化上传/粘贴的图片:长边缩到 1600 px,重新编码为 JPEG。
 * 一千二百万像素的手机照片大约变成 250 KB,做 2160 px 导出时在手机上看
 * 不出明显发虚。
 */
export async function imageFileToDataUrl(file: Blob): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
  const original = await readAsDataUrl(file);
  const img = await loadImage(original);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) throw new Error("图片尺寸无效");
  const scale = Math.min(1, MAX_COVER_EDGE / Math.max(w, h));
  if (scale >= 1 && file.size < 900 * 1024) return original;

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return original;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.86);
}

export async function coverFromFile(file: Blob): Promise<{
  dataUrl: string;
  image: HTMLImageElement;
}> {
  const dataUrl = await imageFileToDataUrl(file);
  return { dataUrl, image: await loadImage(dataUrl) };
}
