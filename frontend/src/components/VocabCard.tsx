import type { GrammarHit, WordTiming } from "../types";
import type { GrammarEdit, VocabEdit } from "./cardEdit";

/**
 * Font size for a card's headword, as a share of the card's base size.
 *
 * The card is a fixed size, so a long word has to give somewhere: the glyphs
 * shrink first, and only a word that is still too long at the floor gets an
 * ellipsis. Counting in `em` of the card's own width keeps this independent
 * of the actual pixel size, which changes with the window and the page zoom.
 */
function headScale(text: string): string {
  // roughly how many full-width glyphs fit beside the reading and the JLPT tag
  const budget = 9;
  const len = [...text].length;
  if (len <= budget) return "1";
  // never below ~62%: below that the word stops being readable at a glance
  return `${Math.max(0.62, budget / len).toFixed(3)}`;
}

/* ---------- editable card model ----------

 * The generated picks are only the starting point. Every card on the row can
 * be edited, hidden or added by hand; those choices live in
 * `segment.vocab_override` / `segment.grammar_extra` and are written back to
 * the dataset file, so the video export sees exactly what the stage shows.
 */

export function VocabCard({
  w,
  i,
  cardKey,
  editing,
  draft,
  onEdit,
  onChange,
  onContext,
  dragging,
  dropTarget,
  onDragStart,
  onDragOver,
  onDragEnd,
  romaji,
}: {
  w: WordTiming;
  i: number;
  cardKey: string;
  editing: boolean;
  draft: VocabEdit;
  onEdit: () => void;
  onChange: (v: VocabEdit) => void;
  onContext: (e: React.MouseEvent) => void;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  /** settings-aware romaji: particles + long-vowel style already applied */
  romaji: string;
}) {
  // Headline the dictionary form when the line uses an inflected one, so the
  // card matches what a learner would look up (逃げる, not 逃げ).
  const isLemma = !!w.lemma && w.lemma !== w.text;
  const head = isLemma ? w.lemma! : w.text;
  const raw = isLemma ? w.lemma_kana ?? w.kana : w.kana;
  // a word already written in kana must not repeat its reading beside itself
  const kana = raw && raw !== head ? raw : undefined;

  if (editing) {
    const edit = draft;
    const field =
      (key: keyof VocabEdit, ph: string, cls = "vedit") => (
        <input
          className={cls}
          value={edit[key]}
          placeholder={ph}
          onChange={(e) => onChange({ ...edit, [key]: e.target.value })}
        />
      );
    return (
      <article className="vcard editing">
        <header className="vhead">
          {field("text", "词条")}
          {field("kana", "读音")}
          {field("jlpt", "JLPT", "vedit tag")}
        </header>
        <div className="vbody">
          {field("pos", "词性", "vedit pos")}
          {field("zh", "中文释义")}
        </div>
        <div className="vmeta">
          {field("romaji", "罗马音", "vedit roma")}
          {field("used", "歌中形", "vedit used")}
        </div>
      </article>
    );
  }

  return (
    <article
      className={
        "vcard editable" +
        (dragging ? " dragging" : "") +
        (dropTarget ? " drop-target" : "")
      }
      style={{
        animationDelay: `${i * 70}ms`,
        ["--card-delay" as string]: (i * 0.07).toFixed(2),
        transition: "transform 0.18s var(--ease-out)",
        // a long headword shrinks instead of growing the card
        ["--vw-size" as string]:
          `calc(clamp(22px, 1.6vw, 30px) * ${headScale(head)} * var(--vw-scale, 1))`,
      }}
      onDoubleClick={onEdit}
      onContextMenu={onContext}
      title="双击编辑"
      data-card
      data-key={cardKey}
      draggable={!editing}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
    >
      <header className="vhead">
        <span className="vw" lang="ja" title={head}>{head}</span>
        {kana && <span className="vkana" lang="ja">{kana}</span>}
        {w.jlpt && <span className="vtag">{w.jlpt}</span>}
      </header>
      <div className="vbody">
        {w.pos && <span className="vpos">{w.pos}</span>}
        <span className="vzh">{w.zh}</span>
      </div>
      <div className="vmeta">
        {romaji && <span className="vroma">{romaji}</span>}
        {isLemma && <span className="vused" lang="ja">歌中 {w.text}</span>}
      </div>
    </article>
  );
}

export function GrammarCard({
  g,
  i,
  cardKey,
  editing,
  draft,
  onEdit,
  onChange,
  onContext,
  dragging,
  dropTarget,
  onDragStart,
  onDragOver,
  onDragEnd,
}: {
  g: GrammarHit;
  i: number;
  cardKey: string;
  editing: boolean;
  draft: GrammarEdit;
  onEdit: () => void;
  onChange: (v: GrammarEdit) => void;
  onContext: (e: React.MouseEvent) => void;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  if (editing) {
    const edit = draft;
    const field =
      (key: keyof GrammarEdit, ph: string, cls = "vedit") => (
        <input
          className={cls}
          value={edit[key]}
          placeholder={ph}
          onChange={(e) => onChange({ ...edit, [key]: e.target.value })}
        />
      );
    return (
      <article className="vcard gcard editing">
        <header className="vhead">
          {field("name", "句型")}
          {field("level", "等级", "vedit tag")}
        </header>
        <div className="vbody">
          <span className="vpos">句型</span>
          {field("z", "中文释义")}
        </div>
        <div className="vmeta">
          {field("ex", "例句", "vedit used")}
        </div>
      </article>
    );
  }
  return (
    <article
      className={
        "vcard gcard editable" +
        (dragging ? " dragging" : "") +
        (dropTarget ? " drop-target" : "")
      }
      style={{
        animationDelay: `${i * 70}ms`,
        ["--card-delay" as string]: (i * 0.07).toFixed(2),
        transition: "transform 0.18s var(--ease-out)",
        ["--vw-size" as string]:
          `calc(clamp(20px, 1.5vw, 27px) * ${headScale(g.name)} * var(--vw-scale, 1))`,
      }}
      onDoubleClick={onEdit}
      onContextMenu={onContext}
      title="双击编辑"
      data-card
      data-key={cardKey}
      draggable={!editing}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
    >
      <header className="vhead">
        <span className="vw" lang="ja" title={g.name}>{g.name}</span>
        {g.level && <span className="vtag gtag">{g.level}</span>}
      </header>
      <div className="vbody">
        <span className="vpos">句型</span>
        <span className="vzh">{g.z}</span>
      </div>
      <div className="vmeta">
        <span className="vused" lang="ja">{g.ex}</span>
      </div>
    </article>
  );
}
