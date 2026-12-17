import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import { createServer } from "../index.ts";
import { appBuild } from "../services/updates/app-revision.ts";

const TOKEN = "agent-skills-token";

describe("/api/agent-skills", () => {
  let root: string;
  let server: ReturnType<typeof createServer>;
  const ask = (init: RequestInit = {}) => fetch(`http://127.0.0.1:${server.port}/api/agent-skills`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" } });
  const change = async (action: string) => {
    const response = await ask({ method: "POST", body: JSON.stringify({ action }) });
    return { status: response.status, body: await response.json() as AgentSkillsResponse & { error?: { code: string } } };
  };
  const home = () => join(root, "home");

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ovis-agent-skills-route-"));
    server = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: join(root, "state"), token: TOKEN, machines: false, sidecar: false, tailscaleOwner: null,
      agentSkillsUser: { home: home(), env: {} },
    });
  });
  afterAll(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("reads, installs and removes the skills in the home it was given, stamped with the running version", async () => {
    const before = await (await ask()).json() as AgentSkillsResponse;
    expect(before.app_version).toBe(appBuild.version());
    expect(before.skills.flatMap((skill) => skill.copies.map((copy) => copy.state))).toEqual(["missing", "missing", "missing", "missing"]);

    const installed = await change("install");
    expect(installed.status).toBe(200);
    expect(installed.body.skills.flatMap((skill) => skill.copies.map((copy) => copy.version))).toEqual(Array(4).fill(appBuild.version()));
    expect(existsSync(join(home(), ".agents", "skills", "ovis-workspace", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home(), ".claude", "skills", "ovis-setup", "SKILL.md"))).toBe(true);

    const removed = await change("remove");
    expect(removed.body.removed).toBe(true);
    expect(existsSync(join(home(), ".agents", "skills", "ovis-workspace"))).toBe(false);
  });

  it("refuses an action it does not know", async () => {
    const refused = await change("replace");
    expect([refused.status, refused.body.error?.code]).toEqual([400, "invalid_action"]);
  });
});
