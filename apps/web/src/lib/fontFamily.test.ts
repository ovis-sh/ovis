import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { chatFontStack, clearSettledFonts, fontSettled, type FontWidths, HANGUL_FAMILY, isFontSettled, loadFontStack, markFontSettled, measurableFontStack, MONO_FAMILY, openingFontStack, TERMINAL_FONT_STACK, terminalFontStack } from "./fontFamily.ts";

function parseUnicodeRanges(spec: string): [number, number][] {
  return spec.split(",").map((token) => {
    const [low = "", high = low] = token.trim().replace(/^u\+/i, "").split("-");
    return [Number.parseInt(low.replace(/\?/g, "0"), 16), Number.parseInt(high.replace(/\?/g, "f"), 16)];
  });
}

describe("terminal font stack", () => {
  it("is the built-in stack when nothing is typed", () => {
    expect(terminalFontStack("")).toBe(TERMINAL_FONT_STACK);
    expect(terminalFontStack("  , ")).toBe(TERMINAL_FONT_STACK);
  });

  it("puts the typed list after the icon font and in front of the text fonts, never in place of them", () => {
    const stack = terminalFontStack('D2Coding, "Cascadia Mono"');
    expect(stack.startsWith('"Symbols Nerd Font Mono", D2Coding, "Cascadia Mono", "JetBrains Mono Web", "JetBrains Mono"')).toBe(true);
    expect(stack.replace('D2Coding, "Cascadia Mono", ', "")).toBe(TERMINAL_FONT_STACK);
    expect(stack.endsWith('monospace, "Malgun Gothic"')).toBe(true);
  });

  it("sizes its cells from the bundled code face on every device, ahead of the installed fonts, and never from the interface face", () => {
    const sheets = ["../fonts/fonts.css", "../fonts/pretendard/pretendardvariable-dynamic-subset.css"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
    const bundled = new Set([...sheets.matchAll(/font-family:\s*["']([^"']+)["']/g)].map((match) => match[1]!));
    expect([...bundled].sort()).toEqual([MONO_FAMILY, "Pretendard Variable"]);
    const named = TERMINAL_FONT_STACK.split(",").map((name) => name.trim().replace(/["']/g, ""));
    expect(named.slice(0, 2)).toEqual(["Symbols Nerd Font Mono", MONO_FAMILY]);
    expect(named).not.toContain("Pretendard Variable");
    // both weights, from the bundled files alone: a local() copy is a font Ovis for Mac's canvas cannot measure
    const faces = [...sheets.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => match[1]!).filter((face) => face.includes(`"${MONO_FAMILY}"`));
    expect(faces.map((face) => /font-weight:\s*(\d+)/.exec(face)?.[1])).toEqual(["400", "700"]);
    for (const face of faces) {
      expect(face).not.toContain("local(");
      expect(existsSync(new URL(/url\("([^"]+)"\)/.exec(face)![1]!, new URL("../fonts/", import.meta.url)))).toBe(true);
    }
    const mono = /--font-mono:\s*([^;]+);/.exec(readFileSync(new URL("../styles.css", import.meta.url), "utf8"))![1]!;
    expect(mono.startsWith('"Symbols Nerd Font Mono", "JetBrains Mono Web", ')).toBe(true);
    const monoNamed = mono.split(",").map((name) => name.trim().replace(/["']/g, ""));
    expect(monoNamed.indexOf(HANGUL_FAMILY)).toBeGreaterThan(-1);
    expect(monoNamed.indexOf(HANGUL_FAMILY)).toBeLessThan(monoNamed.indexOf("D2Coding"));
  });

  it("draws Hangul in the bundled Chat-matched face ahead of Noto Sans Mono CJK KR, D2Coding and generic monospace, while still letting a user-chosen font win", () => {
    const named = TERMINAL_FONT_STACK.split(",").map((name) => name.trim().replace(/["']/g, ""));
    expect(named.indexOf(HANGUL_FAMILY)).toBeGreaterThan(-1);
    expect(named.indexOf(HANGUL_FAMILY)).toBeLessThan(named.indexOf("Noto Sans Mono CJK KR"));
    expect(named.indexOf(HANGUL_FAMILY)).toBeLessThan(named.indexOf("D2Coding"));
    expect(named.indexOf(HANGUL_FAMILY)).toBeLessThan(named.indexOf("monospace"));
    for (const userFont of ["D2Coding", "Noto Sans Mono CJK KR"]) {
      const chosen = terminalFontStack(userFont).split(",").map((name) => name.trim().replace(/["']/g, ""));
      expect(chosen.indexOf(userFont)).toBeLessThan(chosen.indexOf(HANGUL_FAMILY));
    }
  });

  it("bundles the Hangul face from Pretendard's 86 Hangul chunks with strictly Hangul unicode-ranges and zero Latin or box-drawing leakage", () => {
    const fontsCss = readFileSync(new URL("../fonts/fonts.css", import.meta.url), "utf8");
    expect(fontsCss).toContain('@import "./pretendard/pretendard-hangul.css";');
    const paneTerminalCss = readFileSync(new URL("../components/PaneTerminal.css", import.meta.url), "utf8");
    expect(paneTerminalCss).not.toContain(`"${HANGUL_FAMILY}"`);

    const css = readFileSync(new URL("../fonts/pretendard/pretendard-hangul.css", import.meta.url), "utf8");
    const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => match[1]!);
    expect(faces).toHaveLength(86);

    const covered = new Set<number>();
    for (const face of faces) {
      expect(/font-family:\s*"([^"]+)"/.exec(face)?.[1]).toBe(HANGUL_FAMILY);
      expect(/font-weight:\s*([^;]+);/.exec(face)?.[1]?.trim()).toBe("45 920");
      expect(/font-display:\s*([^;]+);/.exec(face)?.[1]?.trim()).toBe("block");
      expect(face).not.toContain("local(");
      const file = /url\("([^"]+)"\)/.exec(face)![1]!;
      expect(file).toMatch(/^\.\/woff2-dynamic-subset\/PretendardVariable\.subset\.\d+\.woff2$/);
      expect(existsSync(new URL(file, new URL("../fonts/pretendard/", import.meta.url)))).toBe(true);
      const ranges = parseUnicodeRanges(/unicode-range:\s*([^;]+);/.exec(face)![1]!.trim());
      expect(ranges.length).toBeGreaterThan(0);
      for (const [low, high] of ranges) {
        expect(low).toBeLessThanOrEqual(high);
        const isJamo = low >= 0x3131 && high <= 0x318e;
        const isSyllable = low >= 0xac00 && high <= 0xd7a3;
        expect(isJamo || isSyllable).toBe(true);
        for (let cp = low; cp <= high; cp += 1) covered.add(cp);
      }
    }
    // Complete coverage of compatibility jamo (94) + Hangul syllables (11,172) and nothing outside
    expect(covered.size).toBe(94 + 11172);
    for (const leaked of [0x20, 0x41, 0x57, 0x7a, 0x2500, 0x2502, 0x2588, 0x3000, 0xf900]) {
      expect(covered.has(leaked)).toBe(false);
    }
  });

  it("never lets an unsanitized list through", () => {
    expect(terminalFontStack("x; } body { color: red")).toBe(TERMINAL_FONT_STACK.replace(", ", ', "x body color: red", '));
  });
});

describe("fonts the canvas cannot measure", () => {
  const page = (drawn: readonly string[], measured: readonly string[]): FontWidths => {
    const width = (has: readonly string[]) => (family: string): number => {
      const names = family.split(",").map((name) => name.trim().replace(/["']/g, ""));
      const first = names.find((name) => has.includes(name) || name === "monospace" || name === "serif");
      return first === "serif" ? 280 : first === "D2Coding" ? 270 : 300;
    };
    return { drawn: width(drawn), measured: width(measured) };
  };
  const system = ["Menlo", "Monaco"];
  const installed = ["JetBrains Mono", "D2Coding"];

  it("leaves out the installed fonts Ovis for Mac's web view draws but its canvas cannot measure", () => {
    const widths = page([...system, ...installed], system);
    expect(measurableFontStack(TERMINAL_FONT_STACK, widths)).toBe(TERMINAL_FONT_STACK.replace('"JetBrains Mono", ', "").replace('"D2Coding", ', ""));
    expect(measurableFontStack(terminalFontStack("D2Coding"), widths)).toBe(TERMINAL_FONT_STACK.replace('"JetBrains Mono", ', "").replace('"D2Coding", ', ""));
  });

  it("keeps the stack where the canvas measures what the page draws, as in Chromium and Safari", () => {
    expect(measurableFontStack(TERMINAL_FONT_STACK, page([...system, ...installed], [...system, ...installed]))).toBe(TERMINAL_FONT_STACK);
    expect(measurableFontStack(TERMINAL_FONT_STACK, page(system, system))).toBe(TERMINAL_FONT_STACK);
  });

  it("keeps the bundled icon font, which the canvas measures once it has loaded", () => {
    expect(measurableFontStack(TERMINAL_FONT_STACK, page(["Symbols Nerd Font Mono", ...system], system))).toBe(TERMINAL_FONT_STACK);
  });

  it("keeps the bundled Hangul face when it drops an installed D2Coding, so Hangul stays a coding face", () => {
    const kept = measurableFontStack(TERMINAL_FONT_STACK, page([HANGUL_FAMILY, ...system, ...installed], system));
    expect(kept).toBe(TERMINAL_FONT_STACK.replace('"JetBrains Mono", ', "").replace('"D2Coding", ', ""));
    expect(kept).toContain(`"${HANGUL_FAMILY}"`);
  });

  it("keeps the bundled code face, which the canvas measures, even where it cannot see an installed JetBrains Mono", () => {
    const kept = measurableFontStack(TERMINAL_FONT_STACK, page([MONO_FAMILY, ...system, ...installed], system));
    expect(kept.startsWith(`"Symbols Nerd Font Mono", "${MONO_FAMILY}", "Fira Code"`)).toBe(true);
  });

  it("measures nothing without a page", () => {
    expect(measurableFontStack(TERMINAL_FONT_STACK)).toBe(TERMINAL_FONT_STACK);
  });
});

describe("the stack a terminal opens with", () => {
  const fonts = (loaded: boolean) => ({ check: (font: string) => !font.includes(MONO_FAMILY) || loaded });

  it("leaves the bundled face out until it has loaded, so xterm measures it when the font effect sets it", () => {
    expect(openingFontStack(TERMINAL_FONT_STACK, fonts(false))).toBe(TERMINAL_FONT_STACK.replace(`"${MONO_FAMILY}", `, ""));
    expect(openingFontStack(TERMINAL_FONT_STACK, fonts(true))).toBe(TERMINAL_FONT_STACK);
  });

  it("keeps the stack without a font set, and a stack that does not name the face", () => {
    expect(openingFontStack(TERMINAL_FONT_STACK, undefined)).toBe(TERMINAL_FONT_STACK);
    expect(openingFontStack("Menlo, monospace", fonts(false))).toBe("Menlo, monospace");
  });
});

describe("chat font stack", () => {
  it("keeps the UI font when nothing is typed", () => {
    expect(chatFontStack("")).toBeNull();
    expect(chatFontStack(" ")).toBeNull();
  });

  it("puts the typed list in front of the UI font", () => {
    expect(chatFontStack("Pretendard, Noto Sans KR")).toBe('Pretendard, "Noto Sans KR", var(--font-ui)');
  });
});

describe("waiting for a font", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else delete (globalThis as { document?: unknown }).document;
  });
  const withFonts = (load: (font: string, text?: string) => Promise<unknown>): void => {
    Object.defineProperty(globalThis, "document", { value: { fonts: { load } }, configurable: true, writable: true });
  };

  it("asks for the stack at the terminal's size", async () => {
    const asked: string[] = [];
    withFonts(async (font) => { asked.push(font); return []; });
    await loadFontStack('D2Coding, "Cascadia Mono"', 14);
    expect(asked).toEqual(['14px D2Coding, "Cascadia Mono"']);
  });

  it("leaves the bundled Hangul face out, which never sizes the grid", async () => {
    const asked: string[] = [];
    withFonts(async (font) => { asked.push(font); return []; });
    await loadFontStack(terminalFontStack("D2Coding"), 13);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toStartWith('13px "Symbols Nerd Font Mono", D2Coding, "JetBrains Mono Web", "JetBrains Mono"');
    expect(asked[0]).not.toContain(HANGUL_FAMILY);
    expect(asked[0]).toEndWith("monospace, \"Malgun Gothic\"");
  });

  it("leaves the bundled Hangul face out whatever case it was typed in, as CSS matches it", async () => {
    const asked: string[] = [];
    withFonts(async (font) => { asked.push(font); return []; });
    await loadFontStack(terminalFontStack("ovis hangul mono, D2Coding"), 13);
    expect(asked[0]).toStartWith('13px "Symbols Nerd Font Mono", D2Coding, "JetBrains Mono Web", "JetBrains Mono"');
    expect(asked[0]!.toLowerCase()).not.toContain(HANGUL_FAMILY.toLowerCase());
  });

  it("resolves when the load fails, so the terminal goes on with its fallback", async () => {
    withFonts(() => Promise.reject(new SyntaxError("bad font")));
    await expect(loadFontStack("D2Coding", 13)).resolves.toBeUndefined();
  });

  it("stops waiting after the timeout", async () => {
    withFonts(() => new Promise(() => {}));
    const started = performance.now();
    await loadFontStack("D2Coding", 13, 20);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("does nothing without a font loading API", async () => {
    Object.defineProperty(globalThis, "document", { value: {}, configurable: true, writable: true });
    await expect(loadFontStack("D2Coding", 13)).resolves.toBeUndefined();
  });
});

describe("settled font cache", () => {
  afterEach(() => clearSettledFonts());

  it("initializes fontSettled synchronously as done on subsequent mounts for the same (family, size)", async () => {
    const stack = terminalFontStack("D2Coding");
    expect(isFontSettled(stack, 14)).toBe(false);
    const first = fontSettled(stack, 14);
    expect(first.done).toBe(false);
    first.settle();
    expect(first.done).toBe(true);
    expect(isFontSettled(stack, 14)).toBe(true);
    expect(isFontSettled(stack, 15)).toBe(false);

    const second = fontSettled(stack, 14);
    expect(second.done).toBe(true);
    await expect(second.settled).resolves.toBeUndefined();

    const otherSize = fontSettled(stack, 15);
    expect(otherSize.done).toBe(false);
    markFontSettled(stack, 15);
    expect(fontSettled(stack, 15).done).toBe(true);
  });

  it("starts unsettled when called without family/size arguments", () => {
    markFontSettled(TERMINAL_FONT_STACK, 13);
    expect(fontSettled().done).toBe(false);
  });
});
