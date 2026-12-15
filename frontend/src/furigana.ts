import type { KanaChar } from "./types";

/** Kanji (and the iteration marks that behave like one). */
const KANJI = /[\u3400-\u4dbf\u4e00-\u9fff々〆ヵヶ]/;

export const isKanji = (ch: string) => KANJI.test(ch);

/** One ruby unit: a run of characters sharing a single reading above them. */
export interface RubyGroup {
  /** shown above the group; absent for kana-only groups */
  reading?: string;
  chars: KanaChar[];
}

/**
 * 一个注音组真正被唱到的区间。
 *
 * 默认样式给注音单独扫色时,不能拿整个词的时间来推进:一个词可能被拆成
 * 多个 ruby 组,先唱完的组会继续被整词进度拖着走,出现“主歌词已经唱完、
 * 注音还没结束”。组内首末字的对齐时间才是它自己的时值。
 */
export function rubyGroupTiming(
  group: RubyGroup,
  word: { start: number; end: number },
): { start: number; end: number } {
  const first = group.chars[0];
  const last = group.chars[group.chars.length - 1];
  const start = first?.start ?? word.start;
  const end = last?.end ?? word.end;
  return end > start ? { start, end } : { start: word.start, end: word.end };
}

interface WordLike {
  text: string;
  kana?: string;
  chars?: KanaChar[];
}

interface Draft extends RubyGroup {
  kanji: boolean;
}

function charsOf(word: WordLike): KanaChar[] {
  if (word.chars && word.chars.length) return word.chars;
  return [...word.text].map((ch) => ({ ch, start: 0, end: 0 }));
}

/**
 * Split a word into ruby groups so only kanji carry a reading.
 *
 * Japanese lyrics spell plenty of words in kana (あきらめる, コト). Annotating
 * those with the identical kana above them is pure noise, so a kana-only word
 * gets no reading at all, and inside a mixed word the okurigana is left bare
 * while the kanji run keeps its reading.
 *
 *   逃げ / にげ        →  [逃:に] [げ]
 *   東京 / とうきょう   →  [東京:とうきょう]
 *   あきらめる         →  [あ] [き] [ら] [め] [る]   (no readings)
 */
export function rubyGroups(word: WordLike): RubyGroup[] {
  const chars = charsOf(word);
  const surface = chars.map((c) => c.ch).join("");
  const readingRaw = word.kana ?? "";

  const plain = (): RubyGroup[] => chars.map((c) => ({ chars: [c] }));

  if (!readingRaw || ![...surface].some(isKanji)) return plain();

  // 词形里常混着片假名(空きカン),读音却统一写成平假名(あきかん)。注音
  // 锚点必须按同一个假名体系比较,否则「カン」在读音里永远找不到。
  const reading = toHiragana(readingRaw);

  // Maximal runs of "kanji" and "not kanji".
  const drafts: Draft[] = [];
  let i = 0;
  while (i < chars.length) {
    const kanji = isKanji(chars[i].ch);
    let j = i + 1;
    while (j < chars.length && isKanji(chars[j].ch) === kanji) j += 1;
    drafts.push({ chars: chars.slice(i, j), kanji });
    i = j;
  }

  // 平假名/片假名是词里唯一可靠的锚点:把它们按顺序对到 reading 上,两个
  // 锚点之间的 reading 就是前一段汉字的读音。例如 投げ捨て / なげすて:
  // 「げ」对到第 1 个音、「て」对到最后一个音,于是 投=な、捨=す,而不会
  // 像旧算法那样把「て」当成共享词尾后只给 投げ捨 塞一个「なげす」。
  const anchors = new Map<number, { start: number; end: number }>();
  let cursor = 0;
  for (let ri = 0; ri < drafts.length; ri++) {
    const draft = drafts[ri];
    if (draft.kanji) continue;
    const text = toHiragana(draft.chars.map((c) => c.ch).join(""));
    if (!text) return plain();
    const at =
      ri === drafts.length - 1
        ? reading.lastIndexOf(text, reading.length - text.length)
        : reading.indexOf(text, cursor);
    if (at < cursor || at + text.length > reading.length) return plain();
    anchors.set(ri, { start: at, end: at + text.length });
    cursor = at + text.length;
  }

  const out: RubyGroup[] = [];
  let previousEnd = 0;
  for (let ri = 0; ri < drafts.length; ri++) {
    const draft = drafts[ri];
    if (!draft.kanji) {
      const anchor = anchors.get(ri);
      if (!anchor) return plain();
      out.push({ chars: draft.chars });
      previousEnd = anchor.end;
      continue;
    }
    const next = anchors.get(ri + 1);
    const end = next ? next.start : reading.length;
    const part = readingRaw.slice(previousEnd, end);
    if (!part) return plain();
    out.push({ chars: draft.chars, reading: part });
    previousEnd = end;
  }
  return out;
}

/** 片假名→平假名。读音比较时两种假名是同一个音,长度也一一对应。 */
function toHiragana(text: string): string {
  return text.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}
