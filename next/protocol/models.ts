import type { Models, Runs } from "./v1.ts";

type Listed = Models["models"][number];

/** The one of `models` that runs. Some programs write its name where they list an id. */
export const listedAs = (models: readonly Listed[], { model }: Runs): Listed | undefined =>
  model && (models.find(({ id }) => id === model.id) ?? models.find(({ name }) => name === model.name));

/** The efforts that can be picked now: where nobody knows what runs, those that every model has. */
export function effortsNow(models: readonly Listed[], runs: Runs): string[] {
  if (runs.model) return listedAs(models, runs)?.efforts ?? [];
  const [first, ...others] = models;
  return first?.efforts.filter((effort) => others.every(({ efforts }) => efforts.includes(effort))) ?? [];
}
