import { marksOf } from "./marks-of.ts";

/** The signs of the kinds of files: Pierre's, the set T3 Code has, and three of Lucide's (THIRD_PARTY_NOTICES.md). */
const SIGNS = marksOf(import.meta.glob<string>("./kinds/*.svg", { query: "?raw", import: "default", eager: true }));

/** One colour, as it is on a light ground and on a dark one: the set's own, darker on the light one where it would hardly be seen (themes.test.ts). */
type Tint = Record<string, string>;
const tint = (light: string, dark: string): Tint => ({ "--light": light, "--dark": dark });
const BLUE = tint("#187cc5", "#69b1ff"), CYAN = tint("#1782a1", "#68cdf2"), TEAL = tint("#12848c", "#64d1db"), GREEN = tint("#168a3a", "#5ecc71"), YELLOW = tint("#92740b", "#ffd452"), ORANGE = tint("#b36322", "#ffa359"),
  RED = tint("#d52c36", "#ff6762"), PINK = tint("#d32a61", "#ff678d"), VIOLET = tint("#a631be", "#d568ea"), PURPLE = tint("#693acf", "#9d6afb"), GREY = tint("#77777d", "#adadb1");

/** By the ends of their names, whole names, and what people call the language of a piece of code. */
const KINDS: readonly (readonly [sign: string, tint: Tint, names: string])[] = [
  ["markdown", GREEN, "md mdx markdown"], ["typescript", BLUE, "ts mts cts typescript"], ["react", CYAN, "tsx jsx"], ["javascript", YELLOW, "js mjs cjs javascript"], ["json", ORANGE, "json jsonc json5 jsonl"],
  ["python", BLUE, "py pyi pyw python"], ["go", CYAN, "go golang"], ["rust", ORANGE, "rs rust"], ["bash", GREEN, "sh bash zsh fish shell console shellscript"], ["css", PURPLE, "css less"], ["sass", PINK, "scss sass"], ["html", ORANGE, "html htm xhtml"],
  ["yml", RED, "yml yaml"], ["svg", ORANGE, "svg"], ["image", PINK, "png jpg jpeg gif webp avif bmp ico icns tif tiff heic"], ["video", VIOLET, "mp4 webm mov mkv avi"], ["pdf", RED, "pdf"], ["table", TEAL, "csv tsv xls xlsx ods"], ["database", VIOLET, "sql sqlite sqlite3 db"],
  ["zip", ORANGE, "zip tar gz tgz bz2 xz 7z rar jar zst"], ["font", GREY, "ttf otf woff woff2 eot"], ["diff", GREEN, "diff patch"], ["docker", BLUE, "docker dockerfile containerfile dockerignore"], ["git", ORANGE, "gitignore gitattributes gitmodules"],
  ["npm", RED, "package.json package-lock.json npmrc"], ["c", BLUE, "c h"], ["cpp", BLUE, "cpp cc cxx hpp hh c++"], ["csharp", VIOLET, "cs csharp"], ["ruby", RED, "rb ruby gemfile rakefile gemspec"], ["swift", ORANGE, "swift"], ["kotlin", PINK, "kt kts kotlin"],
  ["elixir", VIOLET, "ex exs elixir"], ["zig", ORANGE, "zig"], ["vue", GREEN, "vue"], ["svelte", RED, "svelte"], ["graphql", PINK, "graphql gql"], ["terraform", PURPLE, "tf tfvars tfstate hcl terraform"], ["wasm", PURPLE, "wasm wat"],
  ["text", GREY, "txt text plaintext log rst toml ini cfg conf env editorconfig lock license changelog"],
];
export interface Sign { svg: string; tint: Tint }
const made = (sign: string, tint: Tint): Sign => ({ svg: SIGNS.get(sign)!, tint });
const BY_NAME = new Map(KINDS.flatMap(([sign, tint, names]) => names.split(" ").map((name) => [name, made(sign, tint)] as const)));
export const FOLDER = made("folder", BLUE), PLAIN = made("default", GREY);

/** The sign of a file, or of a language, by its name; null for one that is of no kind it knows. */
export function signOf(name: string): Sign | null {
  const last = name.toLowerCase().replace(/(?::\d+)+$|#l[\d-l]+$/, "").split(/[\\/]/).at(-1)!, ends = last.split(".");
  return BY_NAME.get(last) ?? BY_NAME.get(ends.at(-1)!) ?? null;
}
/** The sign of a language of code; null where others have the same one, as C++ has that of C: its word says more. */
export function languageSign(name: string): Sign | null {
  const sign = signOf(name);
  return sign && (/^(?:te?xt|plaintext|log)$/.test(name) || ![SIGNS.get("c"), SIGNS.get("text")].includes(sign.svg)) ? sign : null;
}
