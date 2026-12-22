import { fileIconKind } from "./fileIcons.ts";
import { fileLineTarget, pathParts } from "./filePaths.ts";

export type FilePresentation = "panel" | "popup";
/**
 * Where Settings opens a file: a popup, the panel beside the pane column, or `split`, a panel of the pane's own tab
 * (lib/docPanels.ts). The first two are the viewer's own presentations; a file opened in a split is not the viewer's
 * to present, so what does not go there (a folder, a file on a narrow window) is a popup.
 */
export type FileOpenTarget = FilePresentation | "split";
export const FILE_OPEN_TARGETS = ["popup", "panel", "split"] as const satisfies readonly FileOpenTarget[];

export function filePresentation(path: string): FilePresentation {
  const { extension } = pathParts(fileLineTarget(path.trim()).path);
  return /^\.(?:txt|text|md|markdown|mdx|html?|xhtml|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|json|jsonc|jsonl|ya?ml|toml|xml|csv|tsv|log|ini|conf|cfg|sh|bash|zsh|fish|py|pyi|rb|php|go|rs|c|h|cc|cpp|hpp|cs|java|kt|kts|swift|sql|vue|svelte|astro|ex|exs|erl|hrl|hs|lua|pl|r|jl|diff|patch|env|lock)$/i.test(extension) ? "panel" : "popup";
}

/** What the viewer found at a path: a file it shows as text, a file of any other kind, or a folder. */
export type ViewedKind = "text" | "file" | "folder";

/**
 * Whether a path's name alone says it is a file, so that it goes to the split at once. Any other is looked at in a popup
 * first: a folder put in the split would take the pane's room and give it back a moment later.
 */
export function namesFile(path: string): boolean {
  return filePresentation(path) === "panel" || fileIconKind(fileLineTarget(path.trim()).path) !== "file";
}

export function openPresentation(path: string, open: FileOpenTarget): FilePresentation {
  return open === "panel" ? filePresentation(path) : "popup";
}
