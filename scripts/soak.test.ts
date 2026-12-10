import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decide, HEARTBEAT_MAX_AGE_S, MIN_IDLE } from "./soak-dispatch.ts";
import { stepOf, TUI_SEEDED, uiSuites, ZOOM_SCRIPT } from "./soak-part.ts";

const repo = join(import.meta.dir, "..");
const ciYaml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
const NOW = 1_800_000_000_000;
const beat = (ageS: number, idleCi: number | null) => `${NOW / 1000 - ageS} 30 12${idleCi === null ? "" : ` ${idleCi}`}`;

describe("when a soak run starts", () => {
  it("takes half of the idle CI-only runners once at least 4 are idle", () => {
    expect(decide(beat(60, 4), NOW, 0, 0)).toMatchObject({ start: true, slots: 2 });
    expect(decide(beat(60, 9), NOW, 0, 0)).toMatchObject({ start: true, slots: 4 });
    expect(decide(beat(60, 3), NOW, 0, 0)).toMatchObject({ start: false });
    expect(MIN_IDLE).toBe(4);
  });

  it("starts nothing on a stale heartbeat, one without the CI-only count, or no heartbeat", () => {
    expect(decide(beat(HEARTBEAT_MAX_AGE_S + 1, 9), NOW, 0, 0)).toMatchObject({ start: false, why: expect.stringContaining("old") });
    expect(decide(beat(HEARTBEAT_MAX_AGE_S, 9), NOW, 0, 0)).toMatchObject({ start: true });
    expect(decide(beat(60, null), NOW, 0, 0)).toMatchObject({ start: false });
    expect(decide(null, NOW, 0, 0)).toMatchObject({ start: false });
    expect(decide("x y z w", NOW, 0, 0)).toMatchObject({ start: false });
  });

  it("waits while a merge queue run of CI or another soak run is queued or running", () => {
    expect(decide(beat(60, 9), NOW, 1, 0)).toMatchObject({ start: false, why: expect.stringContaining("merge queue") });
    expect(decide(beat(60, 9), NOW, 0, 1)).toMatchObject({ start: false, why: expect.stringContaining("soak") });
  });
});

describe("the soak's parts", () => {
  const ui = uiSuites(ciYaml);

  it("take ci.yml's UI suites as its browser-main job lists them", () => {
    expect(ui.split(",")).toContain("scripts/ui-regression.ts");
    expect(stepOf("browser ui", ui).env).toEqual({ BROWSER_SCRIPTS: ui, BROWSER_WORKERS: "2" });
    expect(stepOf("browser 3/5", ui).env).toMatchObject({ BROWSER_EXCLUDE: ui, BROWSER_SHARD: "3/5" });
  });

  it("are every part soak.yml's matrix names, and nothing else", () => {
    const yaml = Bun.YAML.parse(readFileSync(join(repo, ".github/workflows/soak.yml"), "utf8")) as { jobs: { soak: { strategy: { matrix: { part: string[] } } } } };
    const parts = yaml.jobs.soak.strategy.matrix.part;
    expect(parts.length).toBe(12);
    for (const part of parts) expect(() => stepOf(part, ui)).not.toThrow();
    expect(() => stepOf("browser 6/5", ui)).toThrow();
    expect(stepOf("integration 2/3", ui).env).toMatchObject({ INTEGRATION_SHARD: "2/3" });
  });

  it("seed each TUI property test through the variable the file reads, and zoom a script that exists", () => {
    for (const { file, variable } of TUI_SEEDED) expect(readFileSync(join(repo, file), "utf8")).toContain(`process.env["${variable}"]`);
    expect(readFileSync(join(repo, ZOOM_SCRIPT), "utf8")).toContain("zoom");
  });
});
