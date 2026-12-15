/**
 * Frame driver shared by the export page.
 *
 * During interactive playback every component runs its own rAF loop. In
 * `?render=1` the exporter seeks time by hand, so leaving those loops running
 * burns CPU while the screenshot and encoder are busy — with several parallel
 * pages that is exactly what saturates the machine. Instead each animation
 * registers a paint callback and `__utaSeek` triggers one synchronous pass per
 * frame.
 */
export const IS_RENDER_PAGE =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("render") === "1";

const painters = new Set<() => void>();
let revision = 0;

export function paintRenderFrame(): void {
  // A paint can mount/unmount nodes (the karaoke slot swaps lines while
  // painting), which changes the subscriber set during the pass. Run again
  // until that set settles, with a hard cap so a faulty painter can't loop.
  let seen = -1;
  for (let pass = 0; pass < 4 && revision !== seen; pass += 1) {
    seen = revision;
    for (const paint of Array.from(painters)) {
      if (painters.has(paint)) paint();
    }
  }
}

export function startFrameLoop(paint: () => void): () => void {
  if (IS_RENDER_PAGE) {
    painters.add(paint);
    revision += 1;
    return () => {
      painters.delete(paint);
      revision += 1;
    };
  }
  let raf = 0;
  const loop = () => {
    paint();
    raf = requestAnimationFrame(loop);
  };
  loop();
  return () => cancelAnimationFrame(raf);
}
