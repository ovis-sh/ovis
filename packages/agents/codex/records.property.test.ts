import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { codex } from "./agent.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-records-"))), before = process.env["CODEX_HOME"];
afterAll(() => {
  if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
  rmSync(root, { recursive: true, force: true });
});
const uuid = (n: number): string => `01a2a8d5-814c-7e90-9128-${String(n).padStart(12, "0")}`;
/** Codex's list with an old conversation in it and so many newer ones elsewhere that only its folder or its ID leads there. */
const OLD = uuid(1), path = (id: string): string => join(root, "sessions", `rollout-2026-12-30T10-00-00-${id}.jsonl`), list = new Database(join(root, "state_5.sqlite"));
// nothing of it is to last
list.run("PRAGMA synchronous = OFF");
list.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
mkdirSync(join(root, "sessions"));
for (let n = 1; n <= 46; n++) {
  writeFileSync(path(uuid(n)), "{}\n");
  list.query("INSERT INTO threads VALUES (?, ?, ?, 'cli', 0, ?)").run(uuid(n), path(uuid(n)), `/srv/other${n}`, n);
}
afterAll(() => list.close());
async function found(folder: string, argv: readonly string[]): Promise<string[]> {
  process.env["CODEX_HOME"] = root;
  return (await codex.records!.of({ folder, processes: [{ pid: 2 ** 30, argv }], session: null })).map((one) => one.slice(-42, -6));
}

const option = fc.constantFrom(
  ["-s", "danger-full-access"], ["--sandbox=read-only"], ["-m", "gpt-6"], ["-c", "model_reasoning_effort=high"], ["-c", `notes="${uuid(7)}"`], ["-C", `/srv/${uuid(8)}/shop`], ["-p", "work"], ["-a", "never"],
  ["--full-auto"], ["--yolo"], ["--no-alt-screen"], ["--search"], ["-i", `/srv/${uuid(9)}.png`], ["--add-dir", "/srv/resume"],
);
it("a Codex that goes on with a conversation has it among its own, wherever the ID stands among the options (#6715)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(option, { maxLength: 3 }), fc.array(option, { maxLength: 4 }), fc.array(option, { maxLength: 2 }), fc.boolean(), fc.boolean(), async (first, between, then, asks, launched) => {
    const argv = [...launched ? ["node", "/usr/local/bin/codex.js"] : ["codex"], ...first.flat(), "resume", ...between.flat(), OLD, ...then.flat(), ...asks ? [`Look at ${uuid(9)} too`] : []];
    expect((await found("/srv/shop", argv))[0]).toBe(OLD);
    expect(await found("/srv/shop", argv.filter((word) => word !== OLD))).not.toContain(OLD);
  }), { examples: [[[], [["-s", "danger-full-access"]], [], false, false], [[["-m", "gpt-6"]], [["--full-auto"]], [], false, false]] });
});
