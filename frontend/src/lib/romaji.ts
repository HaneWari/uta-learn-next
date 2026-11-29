import type { AppSettings } from "../types";

/**
 * Romaji is generated in the browser, never baked into a dataset.
 *
 * The backend stores both readings of a word (`romaji` = how it is sung,
 * `romaji_literal` = how it is spelled), so switching 助词读法 or 长音写法
 * takes effect immediately for every song, including ones generated before
 * the setting existed. Baking a single form into `song_data.json` would force
 * a regeneration per preference.
 */

const MACRONS: Record<string, string> = {
  a: "ā",
  i: "ī",
  u: "ū",
  e: "ē",
  o: "ō",
};

/** Rewrite long vowels: `toukyou` → `tōkyō` / `tookyoo`. */
export function restyleLongVowel(
  romaji: string,
  style: AppSettings["long_vowel"] = "ou",
): string {
  if (style === "ou" || !romaji) return romaji;
  let out = "";
  for (let i = 0; i < romaji.length; i += 1) {
    const ch = romaji[i];
    const next = romaji[i + 1];
    if ("aeiou".includes(ch) && next === "u") {
      if (style === "macron") out += MACRONS[ch] ?? ch;
      else out += ch === "o" ? "oo" : ch + ch;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

interface RomajiWord {
  romaji?: string;
  romaji_literal?: string;
  text?: string;
  kana?: string;
  pos1?: string;
}

/**
 * は / へ / を 作助词时读 wa / e / o,但写作 ha / he / wo。
 *
 * 旧数据集只存了 `romaji`,而它常常直接来自假名拼写,于是「按发音」也会显示
 * ha / he。这里按同一规则补出两只读音;仅在缺少 `romaji_literal` 时兜底,
 * 不会覆盖后端已写入的正确值。
 */
const PARTICLE_PRON: Record<string, { literal: string; pron: string }> = {
  は: { literal: "ha", pron: "wa" },
  へ: { literal: "he", pron: "e" },
  を: { literal: "wo", pron: "o" },
};

function particleReadings(word: RomajiWord) {
  const surface = (word.text ?? "").replace(/[\s、。,.!?！？]/g, "");
  if (surface.length !== 1) return null;
  const pair = PARTICLE_PRON[surface];
  if (!pair) return null;
  // 词性缺失的旧数据也可能把「は」当名词(端/葉);只在本行读音确实是该假名
  // (或没有 kana)时才当作助词,避免误改实词。
  const kana = word.kana ?? surface;
  if (kana !== surface) return null;
  if (word.pos1 && word.pos1 !== "助詞") return null;
  return pair;
}

/** Pick the reading the user's settings ask for, then restyle its vowels. */
export function displayRomaji(
  word: RomajiWord,
  settings: Pick<AppSettings, "particle_reading" | "long_vowel">,
): string {
  const particle = particleReadings(word);
  const base =
    (settings.particle_reading === "literal"
      ? word.romaji_literal ?? particle?.literal ?? word.romaji
      : word.romaji) ?? "";
  // 旧数据里 `romaji` 存的是字面拼写(ha),按发音时需要换成 wa/e/o
  const pron =
    settings.particle_reading === "pron" &&
    particle &&
    base === particle.literal
      ? particle.pron
      : base;
  return restyleLongVowel(pron, settings.long_vowel);
}

/** A whole line's romaji, one space per word, empty words dropped. */
export function lineRomaji(
  words: RomajiWord[],
  settings: Pick<AppSettings, "particle_reading" | "long_vowel">,
): string {
  return words
    .map((w) => displayRomaji(w, settings))
    .filter(Boolean)
    .join(" ");
}
