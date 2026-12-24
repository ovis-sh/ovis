/** Marks by the ids of the agents their files are named for. */
export const marksOf = (files: Record<string, string>): ReadonlyMap<string, string> =>
  new Map(Object.entries(files).map(([path, svg]) => [path.slice("./marks/".length, -".svg".length), svg]));
