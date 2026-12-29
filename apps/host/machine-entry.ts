// The server of one of the core's other machines (machine-bridge.ts starts it): herdr's API answered
// from that machine's terminals through this PC's core, served on loopback to the server that
// started it. It also serves another herdr session of this PC (startSessionBridge), from that session's socket or
// herdr-core's session of that name.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, herdrCoreAgents } from "./index.ts";
import { coreConnection, hcMachine, setRuntime, startRuntime } from "./herdr-core/runtime.ts";
import { ShellAgentLocator } from "./agents/shell-agents.ts";
import { AgentDetector, catalogLocator, defaultLoginProbe } from "./panes/agent-catalog-detect.ts";
import { adapterAddress } from "./herdr-core/pipe.ts";

// another herdr session of this PC (startSessionBridge): its herdr API on loopback, from its socket (HERDR_SOCKET) or,
// with OVIS_RUNTIME=herdr-core, from herdr-core's session of that name (HC_SESSION, HC_SOCKET) through an adapter of its own
const sessionState = process.env["OVIS_LOCAL_SESSION_STATE"];
if (sessionState && hcMachine() === null) {
  // on herdr-core (OVIS_RUNTIME, else startRuntime starts nothing): the adapter's socket and the shell hooks in the
  // session's own folder, kept across starts (a kept terminal's zsh reads its hooks there again)
  const own = join(sessionState, "hc");
  // ponytail: a state folder too long for a unix socket's path gets a throwaway folder, whose hooks a terminal the core keeps loses at the next start
  const socketDir = Buffer.byteLength(adapterAddress(own)) <= 103 ? null : mkdtempSync(join(tmpdir(), "ovis-hc-"));
  let core: Awaited<ReturnType<typeof startRuntime>> = null;
  try { core = await startRuntime(socketDir ?? own, herdrCoreAgents); }
  catch (error) {
    // another Ovis holds that core (core-lock.ts), or no hc: the server that started this one shows these words
    const message = error instanceof Error ? error.message : String(error);
    await new Promise<void>((resolve) => { if (!process.send?.({ type: "refused", message }, undefined, undefined, () => resolve())) resolve(); });
    if (socketDir) rmSync(socketDir, { recursive: true, force: true });
    process.exit(1);
  }
  const token = randomBytes(32).toString("hex");
  const server = createServer({ port: 0, hostname: "127.0.0.1", token, machines: false, bridgeOnly: true, stateDir: sessionState, shellAgents: new ShellAgentLocator(), agentDetector: new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) }) });
  server.warmAgentCatalog();
  // a second Ovis that this core's lock refuses is told where this one opens (core-lock.ts ServerRecord)
  void core?.listening(`http://127.0.0.1:${server.port}`);
  process.send?.({ type: "ready", port: server.port, token });
  for await (const _chunk of Bun.stdin.stream()) {}
  await server.stop();
  await core?.stop({ drain: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
  process.exit(0);
}
const stateDir = process.env["OVIS_HC_MACHINE_STATE"];
if (hcMachine() === null || !stateDir) throw new Error("machine-entry.ts runs only as machine-bridge.ts starts it");
setRuntime("herdr-core");
// the adapter's socket in a short folder of its own: under a long state folder its path would pass a unix socket's limit
const socketDir = mkdtempSync(join(tmpdir(), "ovis-hc-"));
const core = await startRuntime(socketDir, herdrCoreAgents);
const token = randomBytes(32).toString("hex");
// that machine's files are not on this disk: nothing here reads or makes them for it, the core reads them there.
const server = createServer({ port: 0, hostname: "127.0.0.1", token, machines: false, bridgeOnly: true, localFiles: false, machineFiles: coreConnection, stateDir });
process.send?.({ type: "ready", port: server.port, token });
for await (const _chunk of Bun.stdin.stream()) {}
await server.stop();
await core?.stop({ drain: true });
rmSync(socketDir, { recursive: true, force: true });
process.exit(0);
