import { afterEach, expect, it } from "bun:test";
import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heldToPiLookup, piRecord } from "./pi-lookup.fake.ts";
import type { PiTranscriptOptions } from "./pi.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// The shared stand-in refuses what piTranscriptPath refuses for a confirmed write check, so tests built on it cannot pass
// on a state production would hold.
function lookup(change: string) {
  const real = mkdtempSync(join(tmpdir(), "pi-fake-"));
  const linked = `${real}-alias`;
  symlinkSync(real, linked);
  roots.push(real, linked);
  const path = join(linked, "session.jsonl");
  writeFileSync(path, "{}\n");
  const report = { agent: "pi", source: "herdr:pi", kind: "path", value: change === "report names another file" ? `${path}.other` : path };
  const appears = change === "a matching report appears" || change === "another agent's report appears";
  const record = piRecord("p", { agent_session: appears ? null : report });
  if (change === "the file is gone") unlinkSync(path);
  const options: PiTranscriptOptions = {
    confirmExtensionSession: true, requireBranch: true, agent: record,
    processes: change === "no Pi in front at first" ? [{ pid: 3, argv: ["bash"] }]
      : change === "two Pis in front at first" ? [{ pid: 1, argv: ["pi"] }, { pid: 2, argv: ["pi"] }] : [{ pid: 1, argv: ["pi"] }],
    agentAfter: async () => {
      if (change === "the file is replaced meanwhile") { copyFileSync(path, `${path}.copy`); renameSync(`${path}.copy`, path); }
      if (change === "the file is deleted meanwhile") unlinkSync(path);
      return change === "no record after" ? null
        : change === "terminal after" ? { ...record, terminal_id: "q" }
        : change === "report after" ? { ...record, agent_session: { ...report, value: `${path}.other` } }
        : change === "another agent's report appears" ? { ...record, agent_session: { ...report, agent: "claude" } }
        : change === "a matching report appears" ? { ...record, agent_session: report } : record;
    },
    processesAfter: async () => change === "Pi left the front" ? [{ pid: 2, argv: ["bash"] }]
      : change === "another Pi in front" ? [{ pid: 2, argv: ["pi"] }]
      : change === "two Pis in front" ? [{ pid: 1, argv: ["pi"] }, { pid: 2, argv: ["pi"] }] : [{ pid: 1, argv: ["pi"] }],
  };
  const leaf = change === "empty leaf" ? " " : "A";
  return { path, real, found: heldToPiLookup(options, async () => record, { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf } }) };
}

it.each(["no record after", "terminal after", "report after", "Pi left the front", "another Pi in front", "two Pis in front", "empty leaf",
  "report names another file", "the file is gone", "the file is replaced meanwhile", "the file is deleted meanwhile", "another agent's report appears",
  "no Pi in front at first", "two Pis in front at first"])(
  "the Pi lookup fake refuses a confirmed lookup when %s", async change => {
    expect(await lookup(change).found).toBeNull();
  },
);

it.each(["stable", "a matching report appears"])("the Pi lookup fake returns the file it authorized, symlinks resolved (%s)", async change => {
  const { found, real } = lookup(change);
  expect(await found).toMatchObject({ path: join(realpathSync(real), "session.jsonl") });
});
