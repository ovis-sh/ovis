import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recordOf } from "./flake-runs.ts";
import { sightingsOf } from "./flake-ledger.ts";
import { decide, HEARTBEAT_AHEAD_S, HEARTBEAT_MAX_AGE_S, MIN_IDLE, parseHeartbeat, type Activity } from "./soak-dispatch.ts";
import { PARTS, seedRecord, stepOf, TUI_SEEDED, uiSuites, ZOOM_COPIES, zoomDir, ZOOM_SCRIPT } from "./soak-part.ts";
import { recordLines } from "./queue-flakes.ts";

const repo = join(import.meta.dir, "..");
const ciYaml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
const NOW = 1_800_000_000_000;
const beat = (ageS: number, idleCi: number, idle = 12, online = 30) => parseHeartbeat(`${NOW / 1000 - ageS} ${online} ${idle} ${idleCi}`);
const quiet: Activity = { ciQueued: 0, ciStartedSince: 0, queueRuns: 0, soakRuns: 0 };

describe("when a soak run starts", () => {
  it("takes half of the free CI-only runners once at least 4 are free, counting jobs queued for them or started since the heartbeat", () => {
    expect(MIN_IDLE).toBe(4);
    expect(decide(beat(60, 4), NOW, quiet)).toMatchObject({ start: true, slots: 2 });
    expect(decide(beat(60, 9), NOW, quiet)).toMatchObject({ start: true, slots: 4 });
    expect(decide(beat(60, 3), NOW, quiet)).toMatchObject({ start: false });
    expect(decide(beat(60, 9), NOW, { ...quiet, ciQueued: 2, ciStartedSince: 3 })).toMatchObject({ start: true, slots: 2 });
    expect(decide(beat(60, 9), NOW, { ...quiet, ciQueued: 4, ciStartedSince: 2 })).toMatchObject({ start: false });
  });

  it("starts nothing on a heartbeat that is stale, ahead of the clock, malformed or does not add up", () => {
    expect(decide(beat(HEARTBEAT_MAX_AGE_S, 9), NOW, quiet)).toMatchObject({ start: true });
    expect(decide(beat(HEARTBEAT_MAX_AGE_S + 1, 9), NOW, quiet)).toMatchObject({ start: false, why: expect.stringContaining("old") });
    expect(decide(parseHeartbeat(`${NOW / 1000 - HEARTBEAT_MAX_AGE_S} 30 12 9`), NOW + 1, quiet)).toMatchObject({ start: false });
    expect(decide(beat(-HEARTBEAT_AHEAD_S, 9), NOW, quiet)).toMatchObject({ start: true });
    expect(decide(beat(-HEARTBEAT_AHEAD_S - 1, 9), NOW, quiet)).toMatchObject({ start: false, why: expect.stringContaining("ahead") });
    for (const text of [null, "", "1 2 3", "1 2 3 4 5", "1e9 30 12 9", "0x10 30 12 9", "1.5 30 12 9", "-1 30 12 9", " 1 30 12 9 x"]) {
      expect(decide(parseHeartbeat(text), NOW, quiet)).toMatchObject({ start: false });
    }
    expect(decide(beat(60, 12, 12, 4), NOW, quiet)).toMatchObject({ start: false, why: expect.stringContaining("add up") });
    expect(decide(beat(60, 9, 4), NOW, quiet)).toMatchObject({ start: false, why: expect.stringContaining("add up") });
  });

  it("waits while a merge queue run of CI or another soak run is queued or running", () => {
    expect(decide(beat(60, 9), NOW, { ...quiet, queueRuns: 1 })).toMatchObject({ start: false, why: expect.stringContaining("merge queue") });
    expect(decide(beat(60, 9), NOW, { ...quiet, soakRuns: 1 })).toMatchObject({ start: false, why: expect.stringContaining("soak") });
  });
});

describe("the soak's parts", () => {
  const ui = uiSuites(ciYaml);

  it("are exactly unit, the three integration shards, the UI suites and the five other browser shards, the seeds and the zoom card", () => {
    const yaml = Bun.YAML.parse(readFileSync(join(repo, ".github/workflows/soak.yml"), "utf8")) as { jobs: { soak: { strategy: { matrix: { part: string[] } } } } };
    expect(yaml.jobs.soak.strategy.matrix.part).toEqual([...PARTS]);
    expect(new Set(PARTS).size).toBe(PARTS.length);
    for (const part of PARTS) expect(() => stepOf(part, ui)).not.toThrow();
    expect(() => stepOf("browser 6/5", ui)).toThrow();
    expect(PARTS.filter((part) => part.startsWith("integration ")).map((part) => stepOf(part, ui).env["INTEGRATION_SHARD"])).toEqual(["1/3", "2/3", "3/3"]);
    expect(PARTS.filter((part) => /^browser \d/.test(part)).map((part) => stepOf(part, ui).env["BROWSER_SHARD"])).toEqual(["1/5", "2/5", "3/5", "4/5", "5/5"]);
  });

  it("take ci.yml's UI suites as its browser-main job lists them, and leave them out of the other browser shards", () => {
    expect(ui.split(",")).toContain("scripts/ui-regression.ts");
    expect(stepOf("browser ui", ui).env).toEqual({ BROWSER_SCRIPTS: ui, BROWSER_WORKERS: "2" });
    expect(stepOf("browser 3/5", ui).env).toMatchObject({ BROWSER_EXCLUDE: ui, BROWSER_SHARD: "3/5" });
  });

  it("seed each TUI property test through the variable the file reads, and record a failing seed with the file as its key", () => {
    for (const { file, variable } of TUI_SEEDED) expect(readFileSync(join(repo, file), "utf8")).toContain(`process.env["${variable}"]`);
    const record = seedRecord("apps/tui/model/keymap.property.test.ts", "MODEL_SEED", "1234", "(fail) keymap > a binding holds [seed 1234] [2.0ms]\n", {}, null);
    expect(record).toMatchObject({ retry: "not-rerun", seed: "MODEL_SEED=1234", tests: ["keymap > a binding holds [seed 1234]"] });
    const read = recordLines(record).map(recordOf);
    expect(read).toEqual([record]);
    const origin = { run: null, attempt: 1, event: "workflow_dispatch", sha: null, runner: null, at: "2026-12-11T00:00:00Z" };
    const twoSeeds = [read[0]!, { ...read[0]!, seed: "MODEL_SEED=99" }].flatMap((one) => sightingsOf(one, "soak", origin));
    expect(twoSeeds.map(({ test, seed }) => [test, seed])).toEqual([["apps/tui/model/keymap.property.test.ts", "MODEL_SEED=1234"], ["apps/tui/model/keymap.property.test.ts", "MODEL_SEED=99"]]);
  });

  it("run the zoom card in four copies, each round of each in a folder of its own", () => {
    expect(readFileSync(join(repo, ZOOM_SCRIPT), "utf8")).toContain("zoom");
    const dirs = Array.from({ length: ZOOM_COPIES }, (_, copy) => [1, 2, 3].map((round) => zoomDir("/ci", copy + 1, round))).flat();
    expect(ZOOM_COPIES).toBe(4);
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});
