import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "../shared/protocol.ts";
import { MACHINE_ACTIONS, MACHINE_ACTIONS_QUERY, type Machine } from "../shared/machines.ts";
import { expandMachine, type WireMachine, type WireMachineEvent } from "../shared/compact-agents.ts";
import { readRoster } from "../src/lib/rosterFeed.ts";
import { createServer } from "./index.ts";
import { authenticatedWebSocket } from "./remote-websocket.ts";

const CHECK = "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/check1";
const held: Machine = { id: "tsheld", name: "TsHeld", kind: "ssh", target: { destination: "qa@tsheld.example" }, enabled: true, state: "reconnecting", error: CHECK, snapshot: null, action_required: "tailscale_check", retry_in_ms: 1_000 };
const headers = { authorization: "Bearer test-token" };
const shape = (machine: Machine | WireMachine | undefined) => ({ state: machine?.state, action_required: machine?.action_required ?? null, error: machine?.error });
/** what a 0.5.15 PC sent for this wait, the only shape a 0.5.15 client words as "Reconnecting…" with ssh's lines and link */
const OLD_SHAPE: ReturnType<typeof shape> = { state: "reconnecting", action_required: null, error: CHECK };
const NEW_SHAPE: ReturnType<typeof shape> = { state: "reconnecting", action_required: "tailscale_check", error: CHECK };

async function sseRoster(url: string, signal: AbortSignal): Promise<Machine[]> {
  const reader = (await fetch(url, { headers, signal })).body!.getReader();
  const decoder = new TextDecoder(); let body = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error("stream ended before roster");
    body += decoder.decode(chunk.value, { stream: true });
    let end: number;
    while ((end = body.indexOf("\n\n")) !== -1) {
      const line = body.slice(0, end); body = body.slice(end + 2);
      if (!line.startsWith("data: ")) continue;
      const event = JSON.parse(line.slice(6)) as WireMachineEvent;
      if (event.type === "machines") return event.machines.map(expandMachine);
    }
  }
}

function wsRoster(base: string, frame: Record<string, unknown>): Promise<Machine[]> {
  const socket = authenticatedWebSocket(base.replace("http:", "ws:") + "/ws", "test-token");
  return new Promise<Machine[]>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("roster did not arrive")); }, 5_000);
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === "features") socket.send(JSON.stringify(frame));
      if (message.type !== "machine-event" || message.event.type !== "machines") return;
      clearTimeout(timer); socket.close();
      resolve((message.event as WireMachineEvent & { type: "machines" }).machines.map(expandMachine));
    };
  });
}

it("words a Tailscale-held SSH PC for a client that names no actions as the reconnecting PC with ssh's link, and as tailscale_check for one that knows it", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-machine-actions-"));
  const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "test-token", tailscaleOwner: null });
  const base = `http://127.0.0.1:${server.port}`;
  const abort = new AbortController();
  try {
    server.context.services.core.machines!.list = () => [held];
    const pick = (machines: readonly (Machine | WireMachine)[]) => shape(machines.find((machine) => machine.id === held.id));
    // the requests a 0.5.15 client makes, byte for byte: GET, its SSE fallback and its socket frame
    const old = {
      get: pick((await (await fetch(base + "/api/machines?compact_agents=1", { headers })).json()).machines),
      full: pick((await (await fetch(base + "/api/machines", { headers })).json()).machines),
      sse: pick(await sseRoster(base + "/api/machines/events?compact_agents=1", abort.signal)),
      ws: pick(await wsRoster(base, { type: "machine-events", enabled: true, compact_agents: true })),
    };
    expect(old).toEqual({ get: OLD_SHAPE, full: OLD_SHAPE, sse: OLD_SHAPE, ws: OLD_SHAPE });
    // this client's own roster read, and a stream or socket that names the action
    const ours = await readRoster({ fetch: (path) => fetch(base + path, { headers }), openEventSource: () => { throw new Error("unused"); } }) as WireMachine[];
    const current = {
      get: pick(ours),
      sse: pick(await sseRoster(base + `/api/machines/events?compact_agents=1&${MACHINE_ACTIONS_QUERY}`, abort.signal)),
      ws: pick(await wsRoster(base, { type: "machine-events", enabled: true, compact_agents: true, actions: MACHINE_ACTIONS })),
    };
    expect(current).toEqual({ get: NEW_SHAPE, sse: NEW_SHAPE, ws: NEW_SHAPE });
  } finally { abort.abort(); server.stop(); rmSync(stateDir, { recursive: true, force: true }); }
});
