import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beside, surroundings } from "../../../../packages/agents/homes.fixture.ts";
import { agentOf } from "../../../../packages/agents/index.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { hermesLauncherArgv } from "../../fixtures/hermes-installed-launcher.ts";
import { defaultHermesHome, hermesDbPath, processHermesHome } from "./hermes.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "hermes-stores-"))), ours = surroundings(["HOME", "USERPROFILE", "HERMES_HOME"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

const store = ((): Uint8Array => {
  using store = new Database(":memory:");
  for (const table of readFileSync(new URL("../../fixtures/hermes-history/state.sql", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("CREATE TABLE"))) store.run(table);
  store.run("INSERT INTO sessions (id, source, cwd, started_at) VALUES ('one', 'cli', '/shop', 1798700000)");
  return store.serialize();
})();

test.skipIf(process.platform !== "linux")("the chat reads the store of a Hermes that its pane is held to, by HERMES_HOME or by the profile that its launcher is given (#8857)", async () => {
  const name = fc.constantFrom("work", "Play", "default", "missing"), option = fc.constantFrom(["--cli"], ["--resume", "one"], ["--resume=one"], ["-r", "one"]);
  // the terminal's own look goes by HERMES_HOME alone where there is one, and Hermes by the profile of its command all the same
  const how = fc.oneof(fc.record({ moved: fc.constantFrom("", "home/.hermes", "home/.hermes/profiles/work", "moved") }), fc.record({ profile: fc.tuple(name, fc.boolean()).map(([name, joined]) => joined ? [`--profile=${name}`] : ["-p", name]) }), fc.constant({}));
  let runs = 0;
  await fc.assert(fc.asyncProperty(how, fc.array(option, { maxLength: 2 }), async (how, options) => {
    const at = join(root, String(++runs)), home = join(at, "home"), { moved, profile = [] } = how as { moved?: string; profile?: string[] };
    for (const folder of ["home/.hermes", "home/.hermes/profiles/work", "home/.hermes/profiles/play", "moved"]) { mkdirSync(join(at, folder), { recursive: true }); writeFileSync(join(at, folder, "state.db"), store); }
    ours.give({ HOME: home });
    await beside({ HOME: home, ...moved !== undefined && { HERMES_HOME: moved && join(at, moved) } }, async (pid) => {
      const argv = [...hermesLauncherArgv, ...options.flat(), ...profile], held = hermesDbPath(await processHermesHome(pid, argv) ?? defaultHermesHome());
      expect((await agentOf("hermes")!.records!.of({ folder: "/shop", session: null, processes: [{ pid, argv }] }))[0]).toBe(`${held}#one`);
    });
  }), { numRuns: 100, examples: [[{ profile: ["-p", "work"] }, [["--cli"]]]] });
});
