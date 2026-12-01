/**
 * 分享卡片的折行。保持纯函数:宽度由调用方的 `measure` 回调给出(渲染时是
 * canvas,测试里是固定宽度)。
 *
 * 规则按日文排版:句读点和小写假名不能出现在行首,开括号不能留在行尾;
 * 空格落在行宽靠后的位置时优先在那里断。振假名组永远不拆开。
 */

import type { ShareRun } from "./types";

const KANA = /[\u3041-\u3096\u30a1-\u30fa\u30fc\u31f0-\u31ff]/;
const HAN = /\p{Script=Han}/u;

export function hasKana(text: string): boolean {
  return KANA.test(text);
}

export function hasHan(text: string): boolean {
  return HAN.test(text);
}

const NO_START = new Set(
  Array.from(
    "、。,.,.!?!?:;:;・ー…‥」』）)】》〉”’]}〕〗〙〛〜~" +
      "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ",
  ),
);
const NO_END = new Set(Array.from("「『（(【《〈“‘[{〔〖〘〚"));

const SPACE = /^\s+$/;
const WORD = /[A-Za-z0-9À-ɏḀ-ỿ'’-]/;
const EXTEND = /[\p{M}\uFE00-\uFE0F]/u;

export interface Atom {
  text: string;
  reading?: string;
  space?: boolean;
  /** 源文本里的硬换行 */
  break?: boolean;
}

function splitGraphemes(text: string): string[] {
  try {
    const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
    return Array.from(seg.segment(text), (s) => s.segment);
  } catch {
    return Array.from(text);
  }
}

/** 把运行片段拆成排版原子:振假名组整体保留,其余按词或字拆。 */
export function atomsFromRuns(runs: ShareRun[]): Atom[] {
  const atoms: Atom[] = [];
  let word = "";
  let joinNext = false;
  const flushWord = () => {
    if (word) {
      atoms.push({ text: word });
      word = "";
    }
  };

  for (const run of runs) {
    if (run.reading) {
      flushWord();
      atoms.push({ text: run.text, reading: run.reading });
      continue;
    }
    for (const ch of splitGraphemes(run.text)) {
      if (ch === "\n") {
        flushWord();
        atoms.push({ break: true, text: "" });
        joinNext = false;
        continue;
      }
      if (SPACE.test(ch)) {
        flushWord();
        atoms.push({ text: ch, space: true });
        joinNext = false;
        continue;
      }
      if (WORD.test(ch) && !joinNext && !EXTEND.test(ch)) {
        word += ch;
      } else if (word && (joinNext || EXTEND.test(ch))) {
        word += ch;
      } else {
        flushWord();
        atoms.push({ text: ch });
      }
      joinNext = ch === "\u200D";
    }
  }
  flushWord();
  return atoms;
}

export function atomsFromText(text: string): Atom[] {
  return atomsFromRuns(text ? [{ text }] : []);
}

/** 一次折行内按原子对象缓存宽度,避免重复测量。 */
export function wrapAtoms(
  measure: (atom: Atom) => number,
  atoms: Atom[],
  maxWidth: number,
  repairOrphan = true,
): Atom[][] {
  const widths = new Map<Atom, number>();
  const width = (atom: Atom) => {
    if (atom.break) return 0;
    let w = widths.get(atom);
    if (w === undefined) {
      w = measure(atom);
      widths.set(atom, w);
    }
    return w;
  };
  const lineWidth = (line: Atom[]) =>
    line.reduce((sum, atom) => sum + width(atom), 0);
  const isSpace = (atom: Atom | undefined) => !!atom?.space;

  const lines: Atom[][] = [];
  let line: Atom[] = [];

  const emit = () => {
    const cleaned = line.slice();
    while (cleaned.length && isSpace(cleaned[cleaned.length - 1])) cleaned.pop();
    if (cleaned.length) lines.push(cleaned);
    line = [];
  };

  const place = (atom: Atom) => {
    if (atom.break) {
      emit();
      return;
    }
    if (atom.space && !line.length) return;

    if (lineWidth(line) + width(atom) <= maxWidth + 1e-9) {
      line.push(atom);
      return;
    }

    if (!line.length) {
      line.push(atom);
      return;
    }

    // 靠后的空格是自然的词组断点。前半行够长就在空格处断,
    // 否则继续走下面的中日文禁则。
    let spaceAt = -1;
    for (let i = line.length - 1; i >= 0; i -= 1) {
      if (isSpace(line[i])) {
        spaceAt = i;
        break;
      }
    }
    if (
      spaceAt > 0 &&
      lineWidth(line.slice(0, spaceAt)) > maxWidth * 0.35
    ) {
      const carry = line.slice(spaceAt + 1);
      line = line.slice(0, spaceAt);
      emit();
      line = carry;
      place(atom);
      return;
    }

    // 断点向前回收:句读点/小写假名带到下一行,行尾的开括号也推到下一行。
    let cut = line.length;
    let moved = true;
    while (moved) {
      moved = false;
      const nextFirst = cut < line.length ? line[cut] : atom;
      if (cut > 1 && NO_START.has(splitGraphemes(nextFirst.text).at(-1) ?? "")) {
        cut -= 1;
        moved = true;
      }
      if (
        cut > 1 &&
        NO_END.has(splitGraphemes(line[cut - 1].text)[0] ?? "")
      ) {
        cut -= 1;
        moved = true;
      }
    }
    if (cut < 1) cut = 1;
    const carry = line.slice(cut);
    line = line.slice(0, cut);
    emit();
    line = carry;
    place(atom);
  };

  for (const atom of atoms) place(atom);
  emit();

  // 防孤字:最后一行只剩一两个字会像排版事故。在不增加行数的前提下
  // 用更窄的宽度重排一次。
  if (repairOrphan && lines.length >= 2) {
    const last = lines[lines.length - 1].filter((a) => !a.space);
    const glyphs = last.reduce((n, a) => n + splitGraphemes(a.text).length, 0);
    if (glyphs <= 2) {
      const count = lines.length;
      let lo = maxWidth * 0.55;
      let hi = maxWidth;
      let best = lines;
      for (let i = 0; i < 12; i += 1) {
        const mid = (lo + hi) / 2;
        const trial = wrapAtoms(measure, atoms, mid, false);
        if (trial.length === count) {
          hi = mid;
          best = trial;
        } else {
          lo = mid;
        }
      }
      return best;
    }
  }
  return lines;
}

export function plainOfAtoms(atoms: Atom[]): string {
  return atoms.map((a) => a.text).join("");
}

/** 测试会直接引用这两个集合:它们是行为的一部分,不是装饰。 */
export const NO_START_CHARS = NO_START;
export const NO_END_CHARS = NO_END;
