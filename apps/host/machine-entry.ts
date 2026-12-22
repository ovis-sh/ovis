// The server of one of the core's other machines (machine-bridge.ts starts it): herdr's API answered
// from that machine's terminals through this PC's core, served on loopback to the server that
// started it, as an SSH PC's bridge serves its own (apps/host/remote-entry.ts). It also serves another herdr session of
// this PC (startSessionBridge), from that session's socket.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, herdrCoreAgents } from "./index.ts";
import { coreConnection, hcMachine, setRuntime, startRuntime } from "./herdr-core/runtime.ts";
import { ShellAgentLocator } from "./agents/shell-agents.ts";
import { AgentDetector, catalogLocator, defaultLoginProbe } from "./panes/agent-catalog-detect.ts";

// another herdr session of this PC (startSessionBridge): its own herdr's API, from its socket (HERDR_SOCKET), on loopback
const sessionState = process.env["OVIS_LOCAL_SESSION_STATE"];
if (sessionState && hcMachine() === null) {
  const token = randomBytes(32).toString("hex");
  const server = createServer({ port: 0, hostname: "127.0.0.1", token, machines: false, bridgeOnly: true, stateDir: sessionState, shellAgents: new ShellAgentLocator(), agentDetector: new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) }) });
  server.warmAgentCatalog();
  process.send?.({ type: "ready", port: server.port, token });
  for await (const _chunk of Bun.stdin.stream()) {}
  await server.stop();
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
