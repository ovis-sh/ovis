import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseParallelArgs, runParallelTests } from "./ci-parallel-test.ts";

describe("ci-parallel-test", () => {
  it("parses --workers and positional files, rejecting invalid options or empty lists", () => {
    expect(parseParallelArgs(["a.test.ts", "b.test.ts"])).toEqual({ workers: 4, files: ["a.test.ts", "b.test.ts"] });
    expect(parseParallelArgs(["--workers", "2", "a.test.ts"])).toEqual({ workers: 2, files: ["a.test.ts"] });
    expect(parseParallelArgs(["--workers=6", "--", "-weird.test.ts"])).toEqual({ workers: 6, files: ["-weird.test.ts"] });
    expect(() => parseParallelArgs([])).toThrow("Usage:");
    expect(() => parseParallelArgs(["--workers", "0", "a.test.ts"])).toThrow("positive integer");
    expect(() => parseParallelArgs(["--unknown", "a.test.ts"])).toThrow("Unknown option");
  });

  it("runs workers concurrently up to --workers, preserves input order, and aggregates failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-parallel-test-"));
    try {
      const log = join(dir, "events.log");
      const workerScript = join(dir, "worker.ts");
      // Worker "one" waits until worker "two" has started (bounded by deadline), proving genuine overlap (peak === 2)
      // without any fixed sleep call, while verifying concurrency never exceeds 2.
      writeFileSync(workerScript, [
        'import { appendFileSync, existsSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        "const [file, dir, log] = process.argv.slice(2);",
        "const startedFlag = join(dir, `started-${file}`);",
        'writeFileSync(startedFlag, "1");',
        'appendFileSync(log, `+${file}\\n`);',
        'if (file === "one") {',
        "  const deadline = Date.now() + 5_000;",
        '  const peer = join(dir, "started-two");',
        "  while (!existsSync(peer) && Date.now() < deadline) { /* wait for concurrent peer */ }",
        "}",
        'appendFileSync(log, `-${file}\\n`);',
        'if (file === "three") { console.error("boom-three"); process.exit(7); }',
        'console.log(`ok-${file}`);',
      ].join("\n"));
      const files = ["one", "two", "three", "four", "five"];
      const results = await runParallelTests(files, {
        workers: 2,
        command: (file) => [process.execPath, workerScript, file, dir, log],
      });
      expect(results.map((r) => [r.file, r.code])).toEqual([
        ["one", 0],
        ["two", 0],
        ["three", 7],
        ["four", 0],
        ["five", 0],
      ]);
      expect(results[2]!.output).toContain("boom-three");
      let active = 0;
      let peak = 0;
      for (const line of readFileSync(log, "utf8").trim().split("\n")) {
        active += line.startsWith("+") ? 1 : -1;
        if (active > peak) peak = active;
      }
      expect(peak).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
