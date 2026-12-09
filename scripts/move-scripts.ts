import { posix } from "node:path";
import type { MoveTree } from "./move-map.ts";

/** Script arguments start in the manifest's directory. A script name following `bun run` is not a path. */
export function moveScripts(file: string, text: string, { at, trackedSet, dirs }: MoveTree) {
  const manifest = JSON.parse(text);
  const from = posix.dirname(file), to = posix.dirname(at(file));
  let mentions = 0;
  const updates = new Map<string, string>();
  for (const script of Object.values(manifest.scripts ?? {})) {
    if (typeof script !== "string") continue;
    const namedDirs: string[] = [];
    const next = script.replace(/(^|[\s'"])([.\w/-]+)(?=[\s'"]|$)/g, (whole, space: string, arg: string, offset: number) => {
      if (arg.startsWith("-") || arg.startsWith("/") || /(?:^|\s)run\s*$/.test(script.slice(0, offset + space.length)) && Object.hasOwn(manifest.scripts, arg)) return whole;
      const path = posix.join(from, arg);
      if (!trackedSet.has(path) && !dirs.has(path)) return whole;
      if (dirs.has(path)) namedDirs.push(path);
      const rel = posix.relative(to, at(path)) || ".";
      const replacement = arg.startsWith("./") && !rel.startsWith(".") ? `./${rel}` : rel;
      if (replacement !== arg) mentions++;
      return space + replacement;
    });
    let command = next;
    if (script.startsWith("oxlint ") && namedDirs.length) {
      const roots = namedDirs.map(at);
      const outside = [...trackedSet].filter((file) => namedDirs.some((dir) => file.startsWith(`${dir}/`)) && !roots.some((dir) => at(file).startsWith(`${dir}/`)));
      const missing = new Set(outside.map((file) => at(file).split("/").slice(0, 2).join("/")));
      if (missing.size) { command += ` ${[...missing].map((dir) => posix.relative(to, dir)).join(" ")}`; mentions += missing.size; }
    }
    if (command !== script) updates.set(JSON.stringify(script), JSON.stringify(command));
  }
  // Replace values only in the scripts object; never rewrite dependency names or package metadata as arguments.
  const next = text.replace(/("scripts"\s*:\s*\{)((?:[^"}]|"(?:\\.|[^"\\])*")*)\}/, (_, head, body: string) =>
    head + body.replace(/(:\s*)("(?:\\.|[^"\\])*")/g, (entry, separator, value) => updates.has(value) ? separator + updates.get(value) : entry) + "}");
  return { text: next, mentions };
}
