/**
 * Builds Ovis's own extension for Chrome (apps/browser-extension) into a folder that Chrome loads as it is: `bun scripts/build-extension.ts [folder]`.
 * Its code stays readable there, as whoever looks after Chrome's store has to be able to read it.
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const FROM = resolve(import.meta.dir, "../apps/browser-extension");
/** All of it that is no code. */
const AS_IT_IS = ["manifest.json", "window.html", "window.css", "icons", "_locales"];

export async function buildExtension(to: string): Promise<string[]> {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const built = await Bun.build({ entrypoints: ["worker.ts", "window.ts"].map((file) => join(FROM, file)), outdir: to, target: "browser", format: "esm", minify: false });
  if (!built.success) throw new AggregateError(built.logs, "the extension was not built");
  for (const file of AS_IT_IS) cpSync(join(FROM, file), join(to, file), { recursive: true });
  return built.outputs.map(({ path }) => path);
}

if (import.meta.main) {
  const to = resolve(process.argv[2] ?? "dist-extension");
  await buildExtension(to);
  console.log(`Ovis's extension is in ${to}: load it at chrome://extensions with "Load unpacked"`);
}
