import { posix } from "node:path";

/** Unlike source scans, tsconfig globs are relative to the project and do not take brace alternatives. */
export function moveTsconfig(file: string, text: string, at: (path: string) => string, tracked: readonly string[]): string {
  const config = JSON.parse(text);
  const from = posix.dirname(file), to = posix.dirname(at(file));
  const relative = (path: string) => posix.relative(to, path) || ".";
  const pathAt = (path: string) => {
    const absolute = posix.join(from, path);
    const next = relative(at(absolute));
    return path.startsWith("./") && !next.startsWith(".") ? `./${next}` : next;
  };
  let changed = false;
  function adjust(path: string) {
    const next = pathAt(path);
    if (next !== path) changed = true;
    return next;
  }
  if (typeof config.extends === "string" && config.extends.startsWith(".")) config.extends = adjust(config.extends);
  for (const ref of config.references ?? []) ref.path = adjust(ref.path);
  for (const key of Object.keys(config.compilerOptions?.paths ?? {})) config.compilerOptions.paths[key] = config.compilerOptions.paths[key].map(adjust);
  const matches = (pattern: string) => {
    const glob = new Bun.Glob(pattern);
    return (file: string) => file.startsWith(`${pattern}/`) || glob.match(file);
  };
  const includes = (base: string, paths: string[]) => {
    const selectors = paths.map((path) => matches(posix.join(base, path)));
    return (file: string) => selectors.some((select) => select(file));
  };
  const originalIncludes = includes(from, config.include ?? []);
  const originalExcludes = includes(from, config.exclude ?? []);
  for (const key of ["files", "include", "exclude"]) {
    const paths: string[] | undefined = config[key];
    if (!paths) continue;
    config[key] = [...new Set(paths.flatMap((path) => {
      const next = adjust(path);
      if (key === "files") return [next];
      const before = posix.join(from, path), after = posix.join(to, next);
      const old = matches(before), moved = matches(after);
      const missing = tracked.filter((file) => old(file) && !moved(at(file))).map((file) => relative(at(file)));
      if (missing.length) changed = true;
      return [next, ...missing];
    }))];
  }
  // Two old roots can become neighbours under one new include (host now contains integrations).
  // Don't silently start checking the neighbour with the wrong environment's libs.
  if (config.include) {
    const newIncludes = includes(to, config.include), newExcludes = includes(to, config.exclude ?? []);
    const extra = tracked.filter((file) => !originalIncludes(file) && !originalExcludes(file) && newIncludes(at(file)) && !newExcludes(at(file)));
    if (extra.length) {
      changed = true;
      config.exclude = [...(config.exclude ?? []), ...extra.map((file) => relative(at(file)))];
    }
  }
  return changed ? `${JSON.stringify(config, null, 2)}\n` : text;
}
