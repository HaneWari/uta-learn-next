import type { WordTiming } from "../types";
import { rubyGroupTiming, rubyGroups } from "../furigana";

/** Furigana sits above a kanji run only; kana runs reserve the same height. */
export function RubySurface({
  word,
  renderChar,
  showFurigana = true,
  highlight,
}: {
  word: WordTiming;
  renderChar: (ch: string, index: number) => React.ReactNode;
  /** the 注音 layer can be switched off per song; the glyphs stay put */
  showFurigana?: boolean;
  /** 已唱/当前词让注音跟着字幕一起变色 */
  highlight?: "sung" | "active";
}) {
  // The glyph offset of each ruby group, computed without a mutable counter —
  // the compiler rejects a variable reassigned during render because children
  // callbacks are deferred. Groups are tiny, so the quadratic prefix sum is
  // irrelevant next to the clarity of staying immutable.
  const groups = rubyGroups(word);
  const offsets = groups.map((_, i) =>
    groups.slice(0, i).reduce((n, g) => n + g.chars.length, 0),
  );
  return (
    <span className={`surface${showFurigana ? "" : " no-furi"}`}>
      {groups.map((group, gi) => {
        const readable = Boolean(group.reading && showFurigana);
        const timing = rubyGroupTiming(group, word);
        return (
          <span className="ruby-group" key={gi}>
            <span
              className={`furi${readable ? "" : " blank"}${
                highlight ? ` ${highlight}` : ""
              }`}
              data-rs={readable ? timing.start.toFixed(3) : undefined}
              data-re={readable ? timing.end.toFixed(3) : undefined}
            >
              {group.reading ?? ""}
            </span>
            <span className="ruby-chars">
              {group.chars.map((c, k) => renderChar(c.ch, offsets[gi] + k))}
            </span>
          </span>
        );
      })}
    </span>
  );
}
