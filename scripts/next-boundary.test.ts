import { expect, it } from "bun:test";
import { posix } from "node:path";
import { specifiersIn } from "./ratchets/measure.ts";
import { fail, files, read, stripComments } from "./source-scan.ts";

/**
 * The new Ovis (next/) takes nothing from the code it replaces, so that code can go in one piece. It imports its own
 * folders, each only what stands here, and packages the root package.json names. The old code may import next/.
 */
const MAY_IMPORT: Record<string, readonly string[]> = { protocol: [], agents: ["protocol"], server: ["protocol", "agents"], client: ["protocol"], ways: ["protocol"] };

const { dependencies, devDependencies } = JSON.parse(read("package.json")) as Record<"dependencies" | "devDependencies", Record<string, string>>;
const PACKAGES = Object.keys({ ...dependencies, ...devDependencies });

function allowed(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return /^(?:node|bun):/.test(specifier) || PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
  const own = file.split("/")[1]!;
  const [root, folder] = posix.normalize(posix.join(posix.dirname(file), specifier)).split("/");
  return root === "next" && (folder === own || MAY_IMPORT[own]?.includes(folder!) === true);
}

it("next/ imports itself and npm packages, never the old code", () => {
  const code = files("next/**/*.{ts,tsx,css}").filter((file) => !file.includes("/node_modules/"));
  fail(code.flatMap((file) => specifiersIn(stripComments(read(file))).filter(({ specifier }) => !allowed(file, specifier)).map(({ specifier, line }) => `${file}:${line}: ${specifier}`)),
    "Code in next/ imports nothing from apps/, packages/, scripts/ or server/, and each of its folders only what scripts/next-boundary.test.ts says. Write what it needs in next/, smaller; do not reach over for it:");
});

it("tells an import that stays from one that reaches over", () => {
  const from = (specifier: string) => allowed("next/server/list.ts", specifier);
  expect(["./ask.ts", "../protocol/v1.ts", "../agents/index.ts", "node:net", "zod/mini"].map(from)).toEqual([true, true, true, true, true]);
  expect(["../../packages/protocol/protocol.ts", "../../apps/host/index.ts", "../client/main.tsx", "@ovis/protocol", "zodiac"].map(from)).toEqual([false, false, false, false, false]);
  expect(allowed("next/protocol/v1.ts", "../server/list.ts")).toBe(false);
});
