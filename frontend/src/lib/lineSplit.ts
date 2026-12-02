import type { WordTiming } from "../types";

/**
 * 卡拉OK分句的纯逻辑:只在词组边界切,不把一个词拆到两行。
 *
 * 歌词本身就带分词结果,助词再粘到前一个词上组成词组;中文翻译没有
 * 空格,优先交给浏览器的 `Intl.Segmenter` 按词切,失败时才退回标点。
 */

const ZH_BREAKS = "，。！？；、,.!?;";

/**
 * 分句预算按“全角字宽”计。日文假名/汉字约占 1em,拉丁字母只有
 * 0.56em 左右;如果一律按字数算,英文歌词会在还很宽的时候就提前
 * 拆成上下两句,进而频繁触发双工位切换。
 */
function glyphCount(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (ch.trim() === "") continue;
    const code = ch.codePointAt(0) ?? 0;
    width += code < 0x2e80 ? 0.56 : 1;
  }
  return width;
}

function isParticle(word: WordTiming): boolean {
  return (word.pos ?? "").startsWith("助词") || word.pos1 === "particle";
}

export function splitKaraokeWords(
  words: WordTiming[],
  maxChars: number,
): WordTiming[][] {
  const chunks: { to: number; size: number }[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const size = Math.max(0.5, glyphCount(words[i].text ?? ""));
    const last = chunks[chunks.length - 1];
    if (last && isParticle(words[i])) {
      last.to = i + 1;
      last.size += size;
    } else {
      chunks.push({ to: i + 1, size });
    }
  }
  const total = chunks.reduce((n, c) => n + c.size, 0);
  if (total <= maxChars || chunks.length < 2) return [words];

  let acc = 0;
  let best = 1;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let i = 1; i < chunks.length; i += 1) {
    acc += chunks[i - 1].size;
    const other = total - acc;
    const overflow = (acc > maxChars ? 1 : 0) + (other > maxChars ? 1 : 0);
    const cost = overflow * 10000 + Math.max(acc, other);
    if (cost < bestCost) {
      best = chunks[i - 1].to;
      bestCost = cost;
    }
  }
  return [words.slice(0, best), words.slice(best)];
}

export function splitKaraokeZh(text: string): string[] {
  const chars = [...text];
  if (chars.length < 4) return text ? [text] : [];
  const half = chars.length / 2;
  let cut = Math.ceil(half);

  try {
    const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
    let acc = 0;
    let best = cut;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const part of segmenter.segment(text)) {
      acc += [...part.segment].length;
      if (acc >= chars.length) continue;
      const dist = Math.abs(acc - half);
      if (dist < bestDist) {
        best = acc;
        bestDist = dist;
      }
    }
    cut = best;
  } catch {
    cut = Math.ceil(half);
    for (let d = 0; d <= 8; d += 1) {
      const left = half - d;
      const right = half + d;
      if (left > 0 && ZH_BREAKS.includes(chars[left] ?? "")) {
        cut = left + 1;
        break;
      }
      if (right < chars.length - 1 && ZH_BREAKS.includes(chars[right] ?? "")) {
        cut = right + 1;
        break;
      }
    }
  }
  const first = chars.slice(0, cut).join("").trim();
  const second = chars.slice(cut).join("").trim();
  return [first, second].filter(Boolean);
}
