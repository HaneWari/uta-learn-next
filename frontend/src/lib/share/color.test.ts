import { describe, expect, it } from "vitest";
import {
  analyzePixels,
  cardPalette,
  contrast,
  hexToOklch,
  hexToRgb,
  oklchToHex,
  resolveDark,
  syntheticAnalysis,
  toneHex,
  withAlpha,
} from "./color";

describe("colour conversion", () => {
  it("parses shorthand and full hex", () => {
    expect(hexToRgb("#fff")).toEqual([255, 255, 255]);
    expect(hexToRgb("336699")).toEqual([51, 102, 153]);
    expect(hexToRgb("not-a-colour")).toEqual([0, 0, 0]);
  });

  it("round-trips OKLCH back to the same hex for ordinary colours", () => {
    for (const hex of ["#F2621F", "#315A8C", "#F7F0E3", "#111111"]) {
      expect(oklchToHex(hexToOklch(hex))).toBe(hex);
    }
  });

  it("uses the WCAG extremes for black and white", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBe(1);
  });

  it("keeps toneHex inside the sRGB gamut", () => {
    for (const tone of [8, 18, 40, 76, 98]) {
      expect(toneHex(28, 0.4, tone)).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it("writes alpha colours as rgba", () => {
    expect(withAlpha("#FF8000", 0.5)).toBe("rgba(255, 128, 0, 0.5)");
  });
});

describe("cardPalette", () => {
  const styles = ["content", "tonal", "vibrant", "mono", "paper"] as const;

  it("guarantees readable body and secondary text in every style", () => {
    for (const style of styles) {
      for (const dark of [false, true]) {
        const pal = cardPalette({
          seed: "#D9552B",
          accent: "#315A8C",
          style,
          dark,
        });
        expect(contrast(pal.on, pal.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pal.onVar, pal.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pal.accent, pal.bg)).toBeGreaterThanOrEqual(4.5);
        expect(pal.isDark).toBe(dark);
      }
    }
  });

  it("keeps the paper palette on the app's warm tones", () => {
    const light = cardPalette({ seed: "#D9552B", style: "paper", dark: false });
    const dark = cardPalette({ seed: "#D9552B", style: "paper", dark: true });
    expect(light.bg).toBe("#F7F0E3");
    expect(dark.bg).toBe("#1C1713");
  });
});

describe("cover analysis", () => {
  const solid = (r: number, g: number, b: number) => {
    const data = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < 16; i += 1) {
      data[i * 4] = r;
      data[i * 4 + 1] = g;
      data[i * 4 + 2] = b;
      data[i * 4 + 3] = 255;
    }
    return data;
  };

  it("clusters a solid cover into one base swatch", () => {
    const analysis = analyzePixels(solid(220, 40, 50), 4);
    expect(analysis.swatches).toHaveLength(1);
    expect(analysis.swatches[0].role).toBe("base");
    expect(analysis.meanL).toBeGreaterThan(0.1);
    expect(analysis.accent).toBeNull();
  });

  it("returns the brand fallback when every pixel is transparent", () => {
    const analysis = analyzePixels(new Uint8ClampedArray(16 * 4), 4);
    expect(analysis.swatches[0].role).toBe("base");
    expect(analysis.swatches[0].share).toBe(1);
  });

  it("builds a usable synthetic analysis without an image", () => {
    const analysis = syntheticAnalysis("#315A8C", "#D9552B");
    expect(analysis.swatches.length).toBeGreaterThan(1);
    expect(analysis.swatches[0].hex).toBe("#315A8C");
    expect(analysis.accent).toBe("#D9552B");
  });

  it("resolves auto dark mode from the cover brightness", () => {
    expect(resolveDark("auto", 0.2)).toBe(true);
    expect(resolveDark("auto", 0.8)).toBe(false);
    expect(resolveDark("light", 0.1)).toBe(false);
  });
});
