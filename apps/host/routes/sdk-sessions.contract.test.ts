import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeClient } from "../../../packages/sdk/core.ts";
import { closeTestWorkspaces } from "../../../scripts/test-herdr.ts";
import { createServer } from "../index.ts";
import * as fap from "../services/fap/bridge.ts";

it("native SDK sessions use the live pane and withhold a chat submit from a shell without starting FAP", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-sessions-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  const bridge = spyOn(fap, "hostBridge");
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token });
    const created = await client.workspaces.create({ cwd: stateDir, label: "ovis-test-native-sdk" });
    workspace = created.workspace_id;
    const live = client.sessions.get(created.pane_id);
    expect((await client.sessions.list()).some(s => s.paneId === live.paneId)).toBe(false);
    expect((await client.terminals.list()).some(p => p.pane_id === live.paneId)).toBe(true);
    expect(await live.commands()).toEqual([]);
    const marker = "must-not-reach-shell-" + crypto.randomUUID();
    await expect(live.send(marker, { signal: AbortSignal.timeout(8000) })).rejects.toMatchObject({ code: "agent_not_ready" });
    expect((await live.terminal.read()).text).not.toContain(marker);
    expect(bridge).not.toHaveBeenCalled();
  } finally {
    bridge.mockRestore();
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);
