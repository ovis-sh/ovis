import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifySuiteRecord } from "../../../packages/crypto/suite-record.ts";
import { loadRelayIdentity } from "./identity.ts";
import { PC_SUITES, pcSuites, signedSuiteRecord, suitesPath, suitesSeq } from "./suites.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function stateDir(stored?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-relay-suites-"));
  dirs.push(dir);
  if (stored !== undefined) {
    mkdirSync(join(dir, "relay"), { recursive: true });
    writeFileSync(suitesPath(dir), stored);
  }
  return dir;
}

const saved = (dir: string): unknown => JSON.parse(readFileSync(suitesPath(dir), "utf8"));

describe("the suite record's seq file", () => {
  it("starts at the clock when there is no file, and writes it", () => {
    const dir = stateDir();
    expect(suitesSeq(dir, [1], 1_000)).toBe(1_000);
    expect(saved(dir)).toEqual({ v: 1, seq: 1_000, suites: [1] });
  });

  it("keeps the stored seq for the same set, even when the clock went back or on", () => {
    const dir = stateDir(JSON.stringify({ v: 1, seq: 5_000, suites: [1] }));
    expect(suitesSeq(dir, [1], 1_000)).toBe(5_000);
    expect(suitesSeq(dir, [1], 9_000)).toBe(5_000);
    expect(saved(dir)).toEqual({ v: 1, seq: 5_000, suites: [1] });
  });

  it("moves past the stored seq for another set: one more than it, or the clock when that is later", () => {
    const behind = stateDir(JSON.stringify({ v: 1, seq: 5_000, suites: [2, 1] }));
    expect(suitesSeq(behind, [1], 1_000)).toBe(5_001);
    expect(saved(behind)).toEqual({ v: 1, seq: 5_001, suites: [1] });
    const ahead = stateDir(JSON.stringify({ v: 1, seq: 5_000, suites: [2, 1] }));
    expect(suitesSeq(ahead, [1], 9_000)).toBe(9_000);
  });

  it.each([["not JSON", "{"], ["another version", JSON.stringify({ v: 2, seq: 5_000, suites: [1] })],
    ["a seq of 0", JSON.stringify({ v: 1, seq: 0, suites: [1] })], ["suites that are not integers", JSON.stringify({ v: 1, seq: 5_000, suites: ["1"] })]])(
    "replaces a file that cannot be read (%s) with one that starts at the clock", (_, stored) => {
      const dir = stateDir(stored);
      expect(suitesSeq(dir, [1], 1_000)).toBe(1_000);
      expect(saved(dir)).toEqual({ v: 1, seq: 1_000, suites: [1] });
    });

  it("signs the PC's suites with its identity's suite key, under the seq the file holds", () => {
    const dir = stateDir();
    const identity = loadRelayIdentity(dir);
    const record = signedSuiteRecord(dir, identity, PC_SUITES, () => 7_000);
    expect(verifySuiteRecord(record, identity.server_id)).toBe(true);
    expect(record).toMatchObject({ server_id: identity.server_id, suites: [2, 1], seq: 7_000 });
    expect(signedSuiteRecord(dir, identity, PC_SUITES, () => 8_000).seq).toBe(7_000);
    // the kill switch's reading moves the record to [1] under a new seq
    expect(signedSuiteRecord(dir, identity, [1], () => 8_000)).toMatchObject({ suites: [1], seq: 8_000 });
  });
});

describe("the kill switch", () => {
  it("accepts suite 2 then suite 1 by default, and suite 1 alone with OVIS_RELAY_SUITE2=0", () => {
    expect(pcSuites({})).toEqual([2, 1]);
    expect(pcSuites({ OVIS_RELAY_SUITE2: "1" })).toEqual([2, 1]);
    expect(pcSuites({ OVIS_RELAY_SUITE2: "0" })).toEqual([1]);
  });
});
