import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HC_GENERATION } from "../../../packages/hc/connection.ts";
import { HC_UPDATE_FIRST, MIN_HC_VERSION } from "../../../packages/protocol/hc-version.ts";
import { readSavedRuntime, saveRuntime } from "./runtime-file.ts";
import { type CoreCheck, coreTooOld } from "./start-check.ts";

let cleanup = () => {};
afterEach(() => { cleanup(); cleanup = () => {}; });

const PORT = 7317;
/** a state folder whose saved choice is `runtime`, and a socket nothing listens on; short, as a socket's path must be */
function pc(runtime: "herdr" | "herdr-core"): { stateDir: string; port: number; socket: string } {
  const dir = mkdtempSync("/tmp/ovis-start-check-");
  const before = process.env["OVIS_RUNTIME"];
  delete process.env["OVIS_RUNTIME"];
  cleanup = () => {
    if (before !== undefined) process.env["OVIS_RUNTIME"] = before;
    rmSync(dir, { recursive: true, force: true });
  };
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { mode: 0o700 });
  saveRuntime(stateDir, PORT, { runtime, previous: null });
  return { stateDir, port: PORT, socket: join(dir, "core.sock") };
}
const installed = (version: string): Pick<CoreCheck, "find"> => ({ find: async () => ({ bin: "/stand-in/herdr-core", version }) });

/** a core that says hello as `version` and answers nothing after it; what it was asked, in order */
function core(socket: string, version: string): string[] {
  const asked: string[] = [];
  const listener = Bun.listen({ unix: socket, socket: { data(open, chunk) {
    if (asked.push(chunk.toString()) > 1) { open.end(); return; }
    open.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: HC_GENERATION, framed: true, version, core: { id: "c", name: "c" }, methods: [], features: [] } })}\n`);
  } } });
  const before = cleanup;
  cleanup = () => { listener.stop(true); before(); };
  return asked;
}

it.skipIf(process.platform === "win32")("names the herdr-core to update when the installed one is too old, and nothing when it is not", async () => {
  const at = pc("herdr-core");
  expect(await coreTooOld({ ...at, ...installed("0.1.17") })).toBe(HC_UPDATE_FIRST);
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBeNull();
  // none found: the server's own start says that, with where it looked
  expect(await coreTooOld({ ...at, find: async () => null })).toBeNull();
});

it.skipIf(process.platform === "win32")("asks the running core too, which an update of the file alone leaves as it was", async () => {
  const at = pc("herdr-core");
  const asked = core(at.socket, "0.1.17");
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBe(HC_UPDATE_FIRST);
  expect(asked).toHaveLength(1);
  expect(JSON.parse(asked[0]!)).toMatchObject({ method: "hello" });
});

it.skipIf(process.platform === "win32")("lets the update go on with a running core that is new enough, answering or not", async () => {
  const at = pc("herdr-core");
  core(at.socket, MIN_HC_VERSION);
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBeNull();
});

it.skipIf(process.platform === "win32")("looks for no herdr-core where Ovis serves herdr, and leaves the saved choice to the server", async () => {
  const at = pc("herdr");
  let looked = 0;
  expect(await coreTooOld({ ...at, find: async () => { looked++; return { bin: "/stand-in/herdr-core", version: "0.1.17" }; } })).toBeNull();
  expect(looked).toBe(0);
  const unsaved = { ...at, port: PORT + 1 };
  process.env["OVIS_FIRST_RUNTIME"] = "herdr-core";
  try { await coreTooOld({ ...unsaved, ...installed(MIN_HC_VERSION) }); }
  finally { delete process.env["OVIS_FIRST_RUNTIME"]; }
  expect(readSavedRuntime(unsaved.stateDir, unsaved.port)).toBeNull();
});
