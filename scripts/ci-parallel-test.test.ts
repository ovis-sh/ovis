import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

  it("caps concurrency at --workers and preserves input order and failure aggregation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-parallel-test-"));
    try {
      const log = join(dir, "events.log");
      const files = ["one", "two", "three", "four", "five"];
      const script = [
        'import { appendFileSync } from "node:fs";',
        "const [file, log] = process.argv.slice(2);",
        'appendFileSync(log, `+${file}\\n`);',
        "let acc = 0; for (let i = 0; i < 500_000; i++) acc += i;",
        'appendFileSync(log, `-${file}:${acc}\\n`);',
        'if (file === "three") { console.error("boom-three"); process.exit(7); }',
        'console.log(`ok-${file}`);',
      ].join("\n");
      const results = await runParallelTests(files, {
        workers: 2,
        command: (file) => [process.execPath, "-e", script, "--", file, log],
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
      expect(peak).toBeLessThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
