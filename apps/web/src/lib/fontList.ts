import { USER_FONTS_PATH, type UserFontList } from "../../../../packages/protocol/user-fonts.ts";
import { deviceHasFont, sanitizeFontFamily } from "./fontFamily.ts";
import { apiFetch } from "./host.ts";

/** Fixed-width fonts people read terminals in: the list a device's own are looked for among, since only Chromium lists them all. */
export const CODE_FONTS = [
  "D2Coding", "D2Coding ligature", "NanumGothicCoding", "Nanum Gothic Coding", "Sarasa Mono K", "Sarasa Term K", "Sarasa Mono J", "Sarasa Mono SC", "Noto Sans Mono CJK KR", "Noto Sans Mono CJK JP", "Noto Sans Mono CJK SC",
  "HackGen", "HackGen Console", "PlemolJP", "UDEV Gothic", "BIZ UDGothic", "MS Gothic", "Osaka-Mono", "LXGW WenKai Mono", "Maple Mono", "Maple Mono NF CN",
  "SF Mono", "Menlo", "Monaco", "Courier", "Andale Mono", "Cascadia Code", "Cascadia Mono", "Consolas", "Courier New", "DejaVu Sans Mono", "Ubuntu Mono", "Liberation Mono", "Noto Sans Mono", "Droid Sans Mono",
  "JetBrains Mono", "Fira Code", "Fira Mono", "Source Code Pro", "Hack", "IBM Plex Mono", "Iosevka", "Iosevka Term", "Inconsolata", "Roboto Mono", "Geist Mono", "Monaspace Neon", "Commit Mono", "Berkeley Mono", "Input Mono", "Victor Mono", "Fantasque Sans Mono", "Anonymous Pro", "PT Mono", "Space Mono", "Martian Mono",
  "JetBrainsMono Nerd Font", "JetBrainsMono NF", "FiraCode Nerd Font", "MesloLGS NF", "MesloLGS Nerd Font", "Hack Nerd Font", "CaskaydiaCove Nerd Font", "D2CodingLigature Nerd Font",
] as const;

export const TEXT_FONTS = [
  "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", "Nanum Gothic", "NanumGothic", "NanumBarunGothic", "NanumSquare", "SUIT", "Spoqa Han Sans Neo", "IBM Plex Sans KR", "Gowun Dodum", "Noto Serif KR",
  "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", "Meiryo", "Noto Sans JP", "BIZ UDPGothic", "LINE Seed JP",
  "PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei", "Noto Sans SC", "Noto Sans TC", "Source Han Sans SC", "LXGW WenKai",
  "Inter", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "Segoe UI", "Verdana", "Tahoma", "Trebuchet MS", "Georgia", "Times New Roman", "Roboto", "Ubuntu", "Cantarell", "DejaVu Sans", "Liberation Sans", "Open Sans", "Lato", "Source Sans 3", "IBM Plex Sans", "Atkinson Hyperlegible", "OpenDyslexic", "Calibri", "Comic Sans MS",
  // an iPhone lets a web page use only what Apple ships with it
  "Avenir Next", "Avenir", "Optima", "Palatino", "Gill Sans", "Futura", "Charter", "Iowan Old Style", "Baskerville", "American Typewriter", "Hiragino Mincho ProN", "Hiragino Maru Gothic ProN",
] as const;

export function fontsHere(names: readonly string[]): string[] {
  return names.filter(deviceHasFont).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** the families of the font files this PC serves (docs/guide.md, fonts): a phone draws them though it has none of them */
export async function servedFamilies(): Promise<string[]> {
  const response = await apiFetch(USER_FONTS_PATH, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return [];
  return [...new Set(((await response.json()) as UserFontList).fonts.map(({ family }) => family))];
}

/** one family as the settings keep it, and what they keep as one: a list typed before is no single name */
export const familyValue = (name: string): string => sanitizeFontFamily(`"${name}"`);

export function sameFamily(a: string, b: string): boolean {
  const plain = (family: string): string => sanitizeFontFamily(family).replace(/"/g, "").toLowerCase();
  return plain(a) === plain(b);
}
