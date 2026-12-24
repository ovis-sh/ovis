import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineTo } from "./core-line.ts";
import { core } from "./core.ts";

type Call = { method: string; params: Record<string, unknown> };
const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0)) end(); });

/** A herdr-core that reaches the machine `lab`, and answers each call as `answers` says. */
function hub(answers: Record<string, unknown>) {
  const folder = mkdtempSync(join(tmpdir(), "next-line-")), socket = join(folder, "core.sock"), calls: Call[] = [];
  const all = { "machine.list": { machines: [{ id: "m1", name: "lab", version: "0.1.23" }] }, ...answers } as Record<string, unknown>;
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { method, params } = JSON.parse(line.toString()) as Call;
    if (method !== "machine.list") calls.push({ method, params });
    connection.end(`${JSON.stringify({ result: all[method] })}\n`);
  } } });
  ends.push(() => { server.stop(true); rmSync(folder, { recursive: true }); });
  return { socket, calls, all };
}
const terminal = (address: string, more: object = {}) => ({ address, state: "live", cwd: "/srv", labels: {}, records: {}, ...more });

it("shows the terminals of another machine alone, by the addresses they have there, and reads nothing of them on this PC", async () => {
  const { socket, calls } = hub({ "doc.get": { version: 0 }, "server.status": { version: "9" }, "terminal.list": { terminals: [terminal("t1"), terminal("lab/t1", { name: "api" }), terminal("lab/t2", { parent: "lab/t1" }), terminal("labs/t3")] } });
  const lab = core(socket, undefined, { name: "lab", id: "m1" }), { version, panes } = await lab.read();
  expect([version, panes.map(({ id }) => id), lab.elsewhere]).toEqual(["0.1.23", ["t1", "t2"], "lab"]);
  expect(calls.every(({ params }) => params["on"] === "m1")).toBe(true);
});

it("types only into the machine it was opened for: a name may be another one's by now", async () => {
  const { socket, calls, all } = hub({ "terminal.label": terminal("lab/t1"), "terminal.kill": terminal("t1") }), line = lineTo(socket, { name: "lab", id: "m1" });
  expect(await line.ask("terminal.label", { terminal: "t1", labels: {} })).toMatchObject({ address: "t1" });
  expect(calls).toEqual([{ method: "terminal.label", params: { terminal: "m1/t1", labels: {} } }]);
  // an answer about this PC's own terminal is none
  await expect(line.ask("terminal.kill", { terminal: "t1" })).rejects.toThrow("another machine");
  all["machine.list"] = { machines: [{ id: "m2", name: "lab", version: "0.1.23" }] };
  await expect(line.ask("terminal.label", { terminal: "t1", labels: {} })).rejects.toThrow("no machine lab");
  all["machine.list"] = { machines: [{ id: "m1", name: "lab", version: "0.1.22" }] };
  await expect(line.ask("terminal.label", { terminal: "t1", labels: {} })).rejects.toThrow("too old");
  // who may not any more, while the machines are looked up, changes nothing
  all["machine.list"] = { machines: [{ id: "m1", name: "lab", version: "0.1.23" }] };
  const access = new AbortController(), late = line.ask("terminal.kill", { terminal: "t1" }, access.signal);
  access.abort();
  await expect(late).rejects.toThrow("aborted");
  expect(calls).toHaveLength(2);
});
