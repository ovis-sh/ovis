import { afterEach, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine, MachineEvent } from "../shared/machines.ts";
import type { CompletionTracker } from "./completion.ts";
import { MachineManager } from "./machines.ts";
import type { PushService } from "./push.ts";
import { SSH_START_MS, sshStartDeadline, TAILSCALE_CHECK_MS } from "./ssh.ts";

type Runtime = { machine: Machine; generation: number };
type Internals = { runtime(machine: Machine): Runtime; machines: Map<string, Runtime>; reconnect(runtime: Runtime): Promise<void>; lost(runtime: Runtime, generation: number, error: unknown): void };

// what Tailscale SSH in check mode sends as the ssh banner before it holds the login for an approval in a browser
const CHECK = "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/l15fd6b00309cea";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function setUp(): { manager: MachineManager; internals: Internals; root: string } {
  const root = mkdtempSync(join(tmpdir(), "ovis-tailscale-check-"));
  const manager = new MachineManager(join(root, "state"), {} as PushService, {} as CompletionTracker, async () => { throw new Error("fixture local offline"); });
  cleanups.push(() => { manager.stop(); rmSync(root, { recursive: true, force: true }); });
  return { manager, internals: manager as unknown as Internals, root };
}

it("asks for the Tailscale approval of a saved SSH PC's login with its link, never counting the wait as failed tries", () => {
  const { manager, internals } = setUp();
  const reconnect = spyOn(internals, "reconnect").mockImplementation(async () => {});
  cleanups.push(() => reconnect.mockRestore());
  const runtime = internals.runtime({ id: "pc", kind: "ssh", name: "PC", target: { destination: "pc" }, enabled: true, state: "reconnecting", snapshot: null, error: null });
  internals.machines.set("pc", runtime);
  const listed = () => manager.list().find((machine) => machine.id === "pc")!;
  let clock = 1_000;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  cleanups.push(() => now.mockRestore());

  // a try that gave up while Tailscale still held the login for an approval
  internals.lost(runtime, runtime.generation, new Error(CHECK));
  expect([listed().state, listed().action_required, listed().error, listed().failing_ms]).toEqual(["reconnecting", "tailscale_check", CHECK, undefined]);
  clock += 60_000;
  internals.lost(runtime, runtime.generation, new Error(CHECK));
  expect([listed().action_required, listed().failing_ms]).toEqual(["tailscale_check", undefined]);

  // a failure after it is a failure again, counted from then
  internals.lost(runtime, runtime.generation, new Error("Remote herdr unavailable (503)"));
  expect([listed().action_required, listed().failing_ms]).toEqual([null, 0]);
});

it("says a saved SSH PC waits on its Tailscale approval while ssh still holds the login, from what ssh printed", async () => {
  const { manager, internals, root } = setUp();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' '# Tailscale SSH requires an additional check.' '# To authenticate, visit: https://login.tailscale.com/a/check123' >&2\nexec sleep 30\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  const path = process.env["PATH"];
  process.env["PATH"] = `${bin}:${path}`;
  cleanups.push(() => { process.env["PATH"] = path; });
  const runtime = internals.runtime({ id: "pc", kind: "ssh", name: "PC", target: { destination: "check-pc" }, enabled: true, state: "reconnecting", snapshot: null, error: null });
  internals.machines.set("pc", runtime);

  const asked = Promise.withResolvers<Machine>();
  const timeout = setTimeout(() => asked.reject(new Error("no Tailscale approval was asked for within 10 s")), 10_000);
  const stop = manager.subscribe((event: MachineEvent) => {
    const pc = event.type === "machines" ? event.machines.find((machine) => machine.id === "pc") : undefined;
    if (pc?.action_required === "tailscale_check") asked.resolve(pc);
  });
  cleanups.push(() => { clearTimeout(timeout); stop(); });
  void internals.reconnect(runtime);
  const pc = await asked.promise;
  expect([pc.state, pc.error]).toEqual(["reconnecting", "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/check123"]);
});

it("holds an ssh login that waits on a Tailscale approval for as long as a person needs to give it, and no other", () => {
  expect(sshStartDeadline(5_000, "", false)).toBe(5_000 + SSH_START_MS);
  expect(sshStartDeadline(5_000, "debug1: Connecting to pc\n", false)).toBe(5_000 + SSH_START_MS);
  expect(sshStartDeadline(5_000, CHECK, false)).toBe(5_000 + TAILSCALE_CHECK_MS);
  expect(TAILSCALE_CHECK_MS).toBeGreaterThan(SSH_START_MS);
});
