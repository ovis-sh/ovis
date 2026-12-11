import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "../../packages/protocol/protocol.ts";
import { herdrRpc } from "./herdr/client.ts";
import { MachineRelay } from "./services/machines/machine-relay.ts";
import type { MachineManager } from "./services/machines/machines.ts";
import { createServer, type ServerInstance } from "./index.ts";
import { FrameSocket } from "./server-test-helpers.ts";

/**
 * `pane-viewers`: how many Ovis connections a PC has attached to a pane, observers included, told to every one of them
 * as it attaches and whenever that number changes. A browser reaching a pane through another PC (MachineRelay) is one
 * connection of the pane's own PC, so the count it is told already holds it once, beside that PC's own viewers.
 */
describe("pane-viewers", () => {
  const TOKEN = "test-pane-viewers";
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-pane-viewers-"));
  const sockets: WebSocket[] = [];
  const relays: MachineRelay[] = [];
  const workspaces: string[] = [];
  let bridge: ServerInstance | undefined;
  let proxy: ReturnType<typeof Bun.serve<{ relay: MachineRelay }>> | undefined;
  let pings = 0;

  beforeAll(() => {
    bridge = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: TOKEN, machines: false, tailscaleOwner: null });
    const manager = { endpoint: () => ({ url: `http://127.0.0.1:${bridge!.port}`, token: TOKEN }), trackTerminal: () => () => {} } as unknown as MachineManager;
    proxy = Bun.serve<{ relay: MachineRelay }>({ port: 0, hostname: "127.0.0.1", async fetch(request, instance) {
      const relay = new MachineRelay(manager, "remote", false, (snapshot) => snapshot); relays.push(relay);
      await relay.ready;
      if (instance.upgrade(request, { data: { relay } })) return;
      relay.close(); return new Response(null, { status: 426 });
    }, websocket: { open(ws) { ws.data.relay.bind(ws); }, message(ws, raw) { ws.data.relay.message(raw); }, close(ws) { ws.data.relay.close(); } } });
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    for (const relay of relays) relay.close();
    await proxy?.stop(true);
    await bridge?.stop();
    for (const workspace of workspaces) await herdrRpc("workspace.close", { workspace_id: workspace });
    rmSync(stateDir, { recursive: true, force: true });
  });

  async function pane(label: string): Promise<string> {
    const created = await herdrRpc<{ workspace: { workspace_id: string }; root_pane: { pane_id: string } }>(
      "workspace.create", { label: `ovis-test-${label}`, cwd: stateDir, focus: false },
    );
    workspaces.push(created.workspace.workspace_id);
    return created.root_pane.pane_id;
  }

  async function opened(ws: WebSocket): Promise<FrameSocket> {
    const socket = new FrameSocket(ws);
    sockets.push(ws);
    await socket.opened;
    await socket.next((message) => message.type === "snapshot", "snapshot");
    return socket;
  }

  function direct(): Promise<FrameSocket> {
    const RuntimeSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
    return opened(new RuntimeSocket(`ws://127.0.0.1:${bridge!.port}/ws`, { headers: { authorization: `Bearer ${TOKEN}` } }));
  }

  const counts = (socket: FrameSocket, paneId: string, from = 0): number[] =>
    socket.seen.slice(from).flatMap((message) => message.type === "pane-viewers" && message.pane_id === paneId ? [message.viewers] : []);

  const counted = (socket: FrameSocket, paneId: string, viewers: number, label: string, from = 0): Promise<ServerMessage> =>
    socket.next((message) => message.type === "pane-viewers" && message.pane_id === paneId && message.viewers === viewers, label, from);

  /** Every frame the server had for this socket before its pong has arrived: what was not told by then is not told. */
  async function settled(socket: FrameSocket): Promise<void> {
    const id = ++pings;
    const from = socket.seen.length;
    socket.send({ type: "ping", id });
    await socket.next((message) => message.type === "pong" && message.id === id, "pong", from);
  }

  it("is listed, and tells each attached connection the count as one joins, leaves or closes, observers counted, a take-over changing nothing", async () => {
    const paneId = await pane("pane-viewers");
    const a = await direct();
    expect(a.seen.find((message) => message.type === "snapshot")).toMatchObject({ features: expect.arrayContaining(["pane-viewers"]) });
    a.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    expect(await counted(a, paneId, 1, "the first viewer's count")).toEqual({ type: "pane-viewers", pane_id: paneId, viewers: 1 });

    const b = await direct();
    b.send({ type: "role", mode: "observe" });
    await b.next((message) => message.type === "role-ack" && message.mode === "observe", "observe role");
    let fromA = a.seen.length;
    b.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await counted(b, paneId, 2, "the observer's own count");
    await counted(a, paneId, 2, "the observer joining", fromA);

    // attaching again on the same connection tells that connection again, and no one else
    fromA = a.seen.length;
    let fromB = b.seen.length;
    b.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await counted(b, paneId, 2, "the count told again", fromB);
    await settled(a);
    expect(counts(a, paneId, fromA)).toEqual([]);

    fromA = a.seen.length;
    fromB = b.seen.length;
    a.send({ type: "take-over", pane_id: paneId });
    await settled(a);
    await settled(b);
    expect([counts(a, paneId, fromA), counts(b, paneId, fromB)]).toEqual([[], []]);

    b.send({ type: "detach", pane_id: paneId });
    await counted(a, paneId, 1, "the observer leaving", fromA);
    fromA = a.seen.length;
    b.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await counted(a, paneId, 2, "the observer back", fromA);
    fromA = a.seen.length;
    b.ws.close();
    await counted(a, paneId, 1, "the observer's connection closing", fromA);
    expect(counts(a, paneId)).toEqual([1, 2, 1, 2, 1]);
  }, 30_000);

  it("counts a browser on a pane forwarded through another PC once, beside the pane's own PC's viewers", async () => {
    const paneId = await pane("pane-viewers-forwarded");
    const local = await direct();
    local.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await counted(local, paneId, 1, "the pane's own PC's viewer");

    const forwarded = await opened(new WebSocket(`ws://127.0.0.1:${proxy!.port}/ws`));
    expect(forwarded.seen.find((message) => message.type === "snapshot")).toMatchObject({ features: expect.arrayContaining(["pane-viewers"]) });
    const fromLocal = local.seen.length;
    forwarded.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    expect(await counted(forwarded, paneId, 2, "the forwarded browser's count")).toEqual({ type: "pane-viewers", pane_id: paneId, viewers: 2 });
    await counted(local, paneId, 2, "the forwarded browser joining", fromLocal);

    forwarded.ws.close();
    await counted(local, paneId, 1, "the forwarded browser leaving", fromLocal);
    expect(counts(local, paneId)).toEqual([1, 2, 1]);
  }, 30_000);
});
