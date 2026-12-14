/**
 * Compiles Tailwind v4 utility CSS for raw-CSS / Bun.build Playwright fixtures without Vite.
 *
 * Uses `tailwindcss`'s `compile()` against `apps/web/src/tailwind.css` so fixture pages get the
 * same `@layer theme, base, legacy, components, utilities;` order, custom variants and Ovis theme
 * tokens as the production Vite build.
 */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const REPO = resolve(import.meta.dir, "..");
const DEFAULT_ENTRY_CSS = join(REPO, "apps", "web", "src", "tailwind.css");

// Matches potential Tailwind utility tokens (including arbitrary values `[...]` and CSS variable
// shorthands `(...)`) without crossing quotes, whitespace or JSX/JS delimiters.
const CANDIDATE_TOKEN = /(?:[^\s"'`<>{};,()[\]]|\[[^\s"'`<>{};]*\]|\([^\s"'`<>{};]*\))+/g;

type CompiledTailwind = Awaited<ReturnType<typeof compile>>;

const compilerCache = new Map<string, Promise<CompiledTailwind>>();

function resolveRepoPath(path: string): string {
  return isAbsolute(path) ? path : resolve(REPO, path);
}

async function loadStylesheet(id: string, base: string): Promise<{ path: string; base: string; content: string }> {
  const path = id.startsWith(".") ? resolve(base, id) : fileURLToPath(import.meta.resolve(id));
  return { path, base: dirname(path), content: readFileSync(path, "utf8") };
}

function getCompiler(entryCss: string): Promise<CompiledTailwind> {
  const entryPath = resolveRepoPath(entryCss);
  let pending = compilerCache.get(entryPath);
  if (pending === undefined) {
    pending = compile(readFileSync(entryPath, "utf8"), {
      base: dirname(entryPath),
      from: entryPath,
      loadStylesheet,
    });
    compilerCache.set(entryPath, pending);
  }
  return pending;
}

/** Extracts deduplicated candidate utility tokens from TSX, HTML or JS source strings. */
export function extractTailwindCandidates(sources: readonly string[]): string[] {
  const candidates = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(CANDIDATE_TOKEN)) {
      candidates.add(match[0]);
    }
  }
  return [...candidates];
}

/** Wraps a legacy stylesheet in `@layer legacy` so Tailwind utilities take cascade precedence. */
export function wrapLegacyCss(css: string): string {
  return `@layer legacy {\n${css}\n}\n`;
}

function isUnlayeredLegacyFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return /(?:^|\/)apps\/web\/src\/(?:tailwind\.css|fonts\/.+|components\/PaneTerminal\.css)$/.test(normalized);
}

export interface FixtureTailwindOptions {
  /** Absolute or repo-relative TSX/HTML/JS file paths to scan for Tailwind classes. */
  readonly files?: readonly string[];
  /** Raw TSX/HTML/JS source strings to scan for Tailwind classes. */
  readonly sources?: readonly string[];
  /** Explicit Tailwind utility class names to compile. */
  readonly candidates?: readonly string[];
  /** Path to the Tailwind entry CSS file (defaults to `apps/web/src/tailwind.css`). */
  readonly entryCss?: string;
}

/** Compiles Tailwind utilities for the given TSX/HTML inputs against Ovis's Tailwind entry CSS. */
export async function compileFixtureTailwind(options: FixtureTailwindOptions = {}): Promise<string> {
  const texts: string[] = [...(options.sources ?? [])];
  for (const file of options.files ?? []) {
    texts.push(readFileSync(resolveRepoPath(file), "utf8"));
  }
  const candidates = new Set(extractTailwindCandidates(texts));
  for (const candidate of options.candidates ?? []) {
    candidates.add(candidate);
  }
  const compiler = await getCompiler(options.entryCss ?? DEFAULT_ENTRY_CSS);
  return compiler.build([...candidates]);
}

export interface FixtureCssOptions extends FixtureTailwindOptions {
  /** Legacy CSS file paths (e.g. `apps/web/src/styles.css`) to append inside `@layer legacy`. */
  readonly legacyCssFiles?: readonly string[];
}

/**
 * Builds a complete fixture stylesheet: compiled Tailwind CSS (declaring layer order first),
 * followed by any legacy CSS files wrapped in `@layer legacy` matching `apps/web/vite.config.ts`.
 */
export async function buildFixtureCss(options: FixtureCssOptions): Promise<string> {
  const parts = [await compileFixtureTailwind(options)];
  for (const file of options.legacyCssFiles ?? []) {
    const abs = resolveRepoPath(file);
    const css = readFileSync(abs, "utf8");
    parts.push(isUnlayeredLegacyFile(abs) ? css : wrapLegacyCss(css));
  }
  return parts.join("\n");
}
