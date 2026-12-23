/**
 * The settings a person made in the old client, read where it keeps them. Nothing is written: the window for them is
 * still being designed. What is missing or broken there is the old client's default.
 */
function saved(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}

const record = saved("ovis:settings");
const all = typeof record === "object" && record !== null ? record as Record<string, unknown> : {};
const oneOf = <T extends string>(name: string, words: readonly T[]): T | null => words.find((word) => word === all[name]) ?? null;
const size = all["chatFontSize"];
const replies = all["quickReplies"];
// a key of its own: `true` in the record was the old default, and only `false` was somebody's choice
const enter = saved("ovis:enter-sends");

const touch = matchMedia("(pointer: coarse)").matches;

export const settings = {
  theme: oneOf("theme", ["dark", "light"]),
  language: oneOf("language", ["en", "ko", "ja", "zh"]),
  enterSends: typeof enter === "boolean" ? enter : all["enterSends"] === false ? false : !touch,
  /** Texts one tap sends. Shown to everybody: the record's `false` is the old default, no choice to respect. */
  quickReplies: Array.isArray(replies) ? replies.filter((text): text is string => typeof text === "string" && text.trim() !== "") : null,
  chatFontSize: typeof size === "number" && size >= 9 && size <= 40 ? size : null,
};

/** Light or dark, as chosen or as the device is. */
export function followTheme(): void {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const paint = (): void => { document.documentElement.dataset["theme"] = settings.theme ?? (dark.matches ? "dark" : "light"); };
  dark.addEventListener?.("change", paint);
  paint();
  if (settings.chatFontSize) document.documentElement.style.setProperty("--chat-size", `${settings.chatFontSize}px`);
}
