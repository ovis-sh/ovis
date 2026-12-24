/** The letters of Korean, and the syllables they make. */
const KOREAN = [[0x3131, 0x318e], [0xac00, 0xd7a3]] as const;

let added: Promise<void> | undefined;
/**
 * Gives the terminals the Korean of the font that the chat is written in, and nothing else of it: its other letters are not as
 * wide as a cell. A device fetches only the parts of it that a screen shows something of, and mostly has them from the chat.
 */
export const addKorean = (): Promise<void> => added ??= import("../fonts/pretendard/pretendardvariable-dynamic-subset.css").then(() => {
  // a stylesheet of another origin, as an extension brings one, does not tell its rules
  for (const sheet of document.styleSheets) if (!sheet.href || new URL(sheet.href).origin === location.origin) for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSFontFaceRule) || !rule.style.getPropertyValue("font-family").includes("Pretendard")) continue;
    const ranges = rule.style.getPropertyValue("unicode-range").split(",").flatMap((range) => {
      const [from = 0, to = from] = range.trim().slice("U+".length).split("-").map((digits) => parseInt(digits, 16));
      return KOREAN.flatMap(([least, most]) => from > most || to < least ? [] : [`U+${Math.max(from, least).toString(16)}-${Math.min(to, most).toString(16)}`]);
    });
    if (ranges.length === 0) continue;
    const files = rule.style.getPropertyValue("src").replace(/url\("?([^")]+)"?\)/g, (_, path: string) => `url("${new URL(path, sheet.href ?? location.href)}")`);
    document.fonts.add(new FontFace("Ovis Korean", files, { unicodeRange: ranges.join(), weight: rule.style.getPropertyValue("font-weight") }));
  }
}).catch((error: unknown) => { console.warn("Korean in the terminals stays in the device's own letters", error); });
