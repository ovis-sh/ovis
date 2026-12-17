import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { launchExcept, OFFER_KEPT_MS, STOPPED_GRACE_MS, STOPPED_SETTLE_MS, folderClaims, StoppedSessions, stoppedSessionsFile, type PaneNow, type Shown, type StoppedSessionPorts } from "./stopped-sessions.ts";

const CLAUDE = "6e5d4c3b-2a19-4807-b6a5-948372615f0e";
const CODEX = "019a0b1c-2d3e-7f40-8a5b-6c7d8e9f0a1b";

const pane = (pane_id: string, agent: string | null, cwd = `/work/${pane_id}`, extra: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id, workspace_id: "w1", tab_id: "t1", terminal_id: `term-${pane_id}`, revision: 1, focused: false, agent_status: "idle", agent, cwd, ...extra }) as HerdrPane;

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });


/** Answers kept between two servers of one runtime: what one restored or set aside, the other offers no more. */
const sharedClaims = () => {
  const taken = new Set<string>();
  return { claim: (origin: string, paneId: string) => !taken.has(`${origin}\u0000${paneId}`) && !!taken.add(`${origin}\u0000${paneId}`), answered: (origin: string, paneId: string) => taken.has(`${origin}\u0000${paneId}`), prune: () => {} };
};

/**
 * A runtime the test restarts by naming another lifetime, and the panes it shows meanwhile. A conversation given as text
 * is read with no watch on the agent's own record; `{ id, watch }` with one on that folder.
 */
function runtime(conversations: Record<string, string | Shown> = {}, claims = sharedClaims()) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-stopped-"));
  dirs.push(dir);
  const state = {
    lifetime: "life-1",
    panes: [] as HerdrPane[],
    now: 1_000_000,
    shells: new Map<string, PaneNow | null>(),
    launches: [] as { paneId: string; agent: { kind: string; args?: string[] } }[],
    answer: (): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> => Promise.resolve({ agent_started: true }),
    /** each watch armed, by folder: calling one with a file's name is the agent rewriting that record there */
    watches: new Map<string, (name: string | null) => void>(),
  };
  const file = stoppedSessionsFile(dir, "/run/herdr.sock");
  const ports: StoppedSessionPorts = {
    file: () => file,
    roster: async () => ({ lifetime: state.lifetime, panes: state.panes }),
    conversation: async (shown) => {
      const found = conversations[shown.pane_id];
      return found === undefined ? null : typeof found === "string" ? { id: found } : found;
    },
    watch: (folder, changed) => {
      state.watches.set(folder, changed);
      return () => { if (state.watches.get(folder) === changed) state.watches.delete(folder); };
    },
    claims,
    title: async (_agent, _cwd, id) => `title of ${id}`,
    pane: async (paneId) => {
      if (state.shells.has(paneId)) return state.shells.get(paneId)!;
      const shown = state.panes.find((candidate) => candidate.pane_id === paneId);
      return shown === undefined ? null : { agent: shown.agent ?? null, cwd: shown.cwd ?? null, shellInFront: !shown.agent };
    },
    launch: async (paneId, agent) => {
      state.launches.push({ paneId, agent });
      return state.answer();
    },
    current: (lifetime) => lifetime === state.lifetime ? () => lifetime === state.lifetime : null,
    now: () => state.now,
  };
  const service = () => new StoppedSessions(ports);
  /** the runtime comes back under `lifetime` with `panes`, a server finds it, and its own resume had time to settle */
  const restart = async (lifetime: string, panes: HerdrPane[]) => {
    state.lifetime = lifetime;
    state.panes = panes;
    await service().sweep();
    state.now += STOPPED_SETTLE_MS;
  };
  return { state, ports, file, service, restart };
}

/** A runtime with Claude (its conversation confirmed), Gemini (none to confirm) and a plain shell, restarted. */
async function restarted() {
  const run = runtime({ p1: { id: CLAUDE, watch: "/claude/sessions" } });
  run.state.panes = [pane("p1", "claude"), pane("p2", "gemini"), pane("p3", null)];
  await run.service().sweep();
  run.state.now += 5_000;
  await run.restart("life-2", [pane("p1", null), pane("p2", null), pane("p3", null)]);
  return run;
}

describe("agents a runtime restart stopped", () => {
  it("offers each agent whose pane came back with only a shell, resuming the conversation the host confirmed and nothing else", async () => {
    const { service } = await restarted();
    expect(await service().list()).toEqual({ restart: "life-2", sessions: [
      { pane_id: "p1", agent: "claude", cwd: "/work/p1", resumes: true },
      { pane_id: "p2", agent: "gemini", cwd: "/work/p2", resumes: false },
    ] });
  });

  it("offers nothing when only this server restarted under the same runtime", async () => {
    const run = runtime({ p1: CLAUDE });
    run.state.panes = [pane("p1", "claude")];
    await run.service().sweep();
    run.state.now += 5_000;
    expect(await run.service().list()).toEqual({ restart: null, sessions: [] });
  });

  it("leaves out a pane the runtime resumed itself, one that is gone, one in another folder and one it could not restore", async () => {
    const run = runtime();
    run.state.panes = ["p1", "p2", "p3", "p4"].map((id) => pane(id, "codex"));
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", "codex"), pane("p3", null, "/elsewhere"), pane("p4", null, "/work/p4", { restore_error: "no such folder" })]);
    expect((await run.service().list()).sessions).toEqual([]);
  });

  it("counts an agent that ended just before the restart, never one that ended well before it", async () => {
    const run = runtime();
    run.state.panes = [pane("early", "codex"), pane("late", "codex")];
    const service = run.service();
    await service.sweep();
    run.state.now += 1_000;
    run.state.panes = [pane("early", null), pane("late", "codex")];
    await service.sweep();
    run.state.now += STOPPED_GRACE_MS + 1;
    run.state.panes = [pane("early", null), pane("late", null)];
    await service.sweep();
    await run.restart("life-2", run.state.panes);
    expect((await service.list()).sessions.map((entry) => entry.pane_id)).toEqual(["late"]);
  });

  it("keeps the offer in the state folder across a restart of this server", async () => {
    const run = await restarted();
    await run.service().sweep();
    expect((await run.service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1", "p2"]);
  });

  it("restores each pane in its own folder: the confirmed conversation by the Earlier sessions command, the other agent fresh", async () => {
    const { state, service } = await restarted();
    const restore = service();
    expect(await restore.restore("life-2", ["p1", "p2"])).toEqual({ results: [{ pane_id: "p1", outcome: "resumed" }, { pane_id: "p2", outcome: "started" }] });
    expect(state.launches).toEqual([{ paneId: "p1", agent: { kind: "claude", args: ["--resume", CLAUDE] } }, { paneId: "p2", agent: { kind: "gemini" } }]);
    expect((await restore.list()).sessions).toEqual([]);
  });

  it("starts nothing in a pane that is not a bare shell in its folder now, nor after another restart, and keeps offering it", async () => {
    const { state, service } = await restarted();
    const restore = service();
    state.shells.set("p1", { agent: null, cwd: "/work/p1", shellInFront: false });
    state.shells.set("p2", { agent: null, cwd: "/tmp", shellInFront: true });
    expect((await restore.restore("life-2", ["p1", "p2"])).results.map((result) => result.error?.code)).toEqual(["pane_busy", "folder_changed"]);
    expect((await restore.restore("life-1", ["p1"])).results.map((result) => result.error?.code)).toEqual(["restart_changed"]);
    expect(state.launches).toEqual([]);
    expect((await restore.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1", "p2"]);
  });

  it("offers again a start refused before anything was typed, never one whose answer was lost", async () => {
    const { state, service } = await restarted();
    const restore = service();
    state.answer = async () => ({ agent_started: false, error: { code: "session_in_use", message: "A live pane already runs this session." } });
    expect((await restore.restore("life-2", ["p1"])).results).toEqual([{ pane_id: "p1", outcome: "refused", error: { code: "session_in_use", message: "A live pane already runs this session." } }]);
    state.answer = () => Promise.reject(new Error("the connection closed"));
    expect((await restore.restore("life-2", ["p2"])).results[0]?.outcome).toBe("unconfirmed");
    expect((await restore.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1"]);
  });

  it("starts an agent once when two restores of it arrive together", async () => {
    const { state, service } = await restarted();
    const restore = service();
    const [first, second] = await Promise.all([restore.restore("life-2", ["p1"]), restore.restore("life-2", ["p1"])]);
    expect([first.results[0]?.outcome, second.results[0]?.error?.code]).toEqual(["resumed", "not_offered"]);
    expect(state.launches).toHaveLength(1);
  });

  it("claims a pane in the state file before its start, so a server that stops during the start never offers it again", async () => {
    const run = await restarted();
    const claimed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{ agent_started: true }>();
    run.state.answer = () => { claimed.resolve(); return release.promise; };
    const restoring = run.service().restore("life-2", ["p1"]);
    await claimed.promise;
    expect((await run.service().list()).sessions.map((entry) => entry.pane_id)).toEqual(["p2"]);
    release.resolve({ agent_started: true });
    await restoring;
  });

  it("sets panes aside on dismiss without starting anything", async () => {
    const { state, service } = await restarted();
    const restore = service();
    await restore.dismiss("life-2", ["p2"]);
    expect((await restore.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p1"]);
    expect(state.launches).toEqual([]);
  });

  it("writes nothing to the state folder while no agent ran, and nothing again while the agents stay as recorded", async () => {
    const run = runtime();
    run.state.panes = [pane("p1", null)];
    await run.service().sweep();
    expect(existsSync(run.file)).toBe(false);
    run.state.panes = [pane("p1", "codex")];
    const service = run.service();
    await service.sweep();
    const written = statSync(run.file).mtimeMs;
    const text = readFileSync(run.file, "utf8");
    run.state.now += 60_000;
    await service.sweep();
    expect([readFileSync(run.file, "utf8"), statSync(run.file).mtimeMs]).toEqual([text, written]);
  });

  it("never writes over a file a newer Ovis wrote, and offers nothing from it", async () => {
    const run = runtime();
    const newer = JSON.stringify({ v: 2, lifetime: "life-0", seen_at: 0, agents: [] });
    writeFileSync(run.file, newer);
    run.state.panes = [pane("p1", "codex")];
    expect(await run.service().list()).toEqual({ restart: null, sessions: [] });
    expect(readFileSync(run.file, "utf8")).toBe(newer);
  });

  it("starts a Codex fresh in its pane, naming the thread it last showed for Earlier sessions, though herdr reported the same thread", async () => {
    const run = runtime({ p1: CODEX });
    run.state.panes = [pane("p1", "codex", "/work/p1", { agent_session: { agent: "codex", kind: "id", source: "herdr:codex", value: CODEX } })];
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", null)]);
    expect((await run.service().list()).sessions).toEqual([{ pane_id: "p1", agent: "codex", cwd: "/work/p1", resumes: false, last_seen: { id: CODEX, title: `title of ${CODEX}` } }]);
    expect((await run.service().restore("life-2", ["p1"])).results).toEqual([{ pane_id: "p1", outcome: "started" }]);
    expect(run.state.launches).toEqual([{ paneId: "p1", agent: { kind: "codex" } }]);
  });

  it("starts a Claude attach client fresh: its conversation is kept where no watch is armed", async () => {
    const run = runtime({ p1: CLAUDE });
    run.state.panes = [pane("p1", "claude")];
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", null)]);
    expect((await run.service().list()).sessions).toEqual([{ pane_id: "p1", agent: "claude", cwd: "/work/p1", resumes: false, last_seen: { id: CLAUDE, title: `title of ${CLAUDE}` } }]);
  });

  it("drops an offer nobody answered for a week, across any number of restarts", async () => {
    const { state, service, restart } = await restarted();
    state.now += OFFER_KEPT_MS + 1;
    await restart("life-3", state.panes);
    expect((await service().list()).sessions).toEqual([]);
  });
});

describe("a conversation that changed before the restart", () => {
  const OLD = "bbbbbbbb-0000-4000-8000-000000000002";
  const NEW = "ffffffff-0000-4000-8000-00000000000f";

  it("starts the agent fresh, and says so, when it rewrote its own record after the last look and the runtime stopped before the next", async () => {
    const conversations: Record<string, Shown> = { p1: { id: OLD, watch: "/claude/sessions" } };
    const run = runtime(conversations);
    run.state.panes = [pane("p1", "claude")];
    await run.service().sweep();
    // its /clear or /resume rewrites the PID record; the runtime stops before a look reads it
    conversations["p1"] = { id: NEW, watch: "/claude/sessions" };
    run.state.watches.get("/claude/sessions")!("41.json");
    await run.restart("life-2", [pane("p1", null)]);
    const after = run.service();
    expect((await after.list()).sessions).toEqual([{ pane_id: "p1", agent: "claude", cwd: "/work/p1", resumes: false }]);
    expect((await after.restore("life-2", ["p1"])).results).toEqual([{ pane_id: "p1", outcome: "started" }]);
    expect(run.state.launches).toEqual([{ paneId: "p1", agent: { kind: "claude" } }]);
  });

  it("records the new conversation as soon as the agent's record or herdr's report says it changed, not at the next timed look", async () => {
    const conversations: Record<string, Shown> = { p1: { id: OLD, watch: "/claude/sessions" } };
    const run = runtime(conversations);
    run.state.panes = [pane("p1", "claude")];
    const service = run.service();
    await service.sweep();
    conversations["p1"] = { id: NEW, watch: "/claude/sessions" };
    run.state.watches.get("/claude/sessions")!("41.json");
    await service.settled();
    await run.restart("life-2", [pane("p1", null)]);
    await run.service().restore("life-2", ["p1"]);
    expect(run.state.launches).toEqual([{ paneId: "p1", agent: { kind: "claude", args: ["--resume", NEW] } }]);
  });

  it("leaves sure the agents of the same folder whose own record was not the one rewritten", async () => {
    const run = runtime({ p1: { id: OLD, watch: "/claude/sessions", record: "41.json" }, p2: { id: CLAUDE, watch: "/claude/sessions", record: "42.json" } });
    run.state.panes = [pane("p1", "claude", "/work"), pane("p2", "claude", "/work")];
    await run.service().sweep();
    run.state.watches.get("/claude/sessions")!("41.json");
    await run.restart("life-2", [pane("p1", null, "/work"), pane("p2", null, "/work")]);
    expect((await run.service().list()).sessions.map((entry) => [entry.pane_id, entry.resumes])).toEqual([["p1", false], ["p2", true]]);
  });

  it("never says it resumes a conversation nothing but its last timed look named", async () => {
    const run = runtime({ p1: CODEX });
    run.state.panes = [pane("p1", "codex")];
    await run.service().sweep();
    await run.restart("life-2", [pane("p1", null)]);
    expect((await run.service().list()).sessions).toEqual([{ pane_id: "p1", agent: "codex", cwd: "/work/p1", resumes: false, last_seen: { id: CODEX, title: `title of ${CODEX}` } }]);
  });

  it("offers a Codex that switched threads without telling herdr fresh, never on the thread it left", async () => {
    const reported = { agent_session: { agent: "codex", kind: "id", source: "herdr:codex", value: CODEX } };
    const run = runtime({ p1: CODEX });
    run.state.panes = [pane("p1", "codex", "/work/p1", reported)];
    await run.service().sweep();
    // its /resume to another thread, which herdr is not told about, and the runtime stops before the next look
    await run.restart("life-2", [pane("p1", null, "/work/p1", reported)]);
    const restore = run.service();
    expect((await restore.list()).sessions.map((entry) => entry.resumes)).toEqual([false]);
    await restore.restore("life-2", ["p1"]);
    expect(run.state.launches).toEqual([{ paneId: "p1", agent: { kind: "codex" } }]);
  });
});

describe("the start a restore makes", () => {
  const S = "8d8f7d39-6788-49f3-b071-e3ba985c163c";
  const named = (pane_id: string) => pane(pane_id, null, "/work", { agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value: S } });

  it("does not count the pane it restores, which herdr still names the conversation in, as a live pane showing it", async () => {
    const launched: string[] = [];
    const answer = await launchExcept("p1", { kind: "claude", args: ["--resume", S] }, () => true, {
      panes: async () => [named("p1"), pane("p2", null)],
      launch: async (paneId) => { launched.push(paneId); return { agent_started: true }; },
    });
    expect([answer, launched]).toEqual([{ agent_started: true }, ["p1"]]);
  });

  it("refuses it where another pane names that conversation", async () => {
    const launched: string[] = [];
    const answer = await launchExcept("p1", { kind: "claude", args: ["--resume", S] }, () => true, {
      panes: async () => [named("p2"), pane("p1", null)],
      launch: async (paneId) => { launched.push(paneId); return { agent_started: true }; },
    });
    expect([answer.agent_started, !answer.agent_started && answer.error.code, launched]).toEqual([false, "session_in_use", []]);
  });
});

describe("the claims every server of a runtime shares", () => {
  it("takes a pane once, and lets go of claims older than an offer is kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-claims-"));
    dirs.push(dir);
    const claims = folderClaims(() => join(dir, "claims"));
    expect([claims.claim("r1", "p1"), claims.claim("r1", "p1"), claims.answered("r1", "p1")]).toEqual([true, false, true]);
    mkdirSync(join(dir, "claims"), { recursive: true });
    for (const name of readdirSync(join(dir, "claims"))) utimesSync(join(dir, "claims", name), new Date(0), new Date(0));
    claims.prune(OFFER_KEPT_MS);
    expect(claims.answered("r1", "p1")).toBe(false);
  });
});

describe("offers across restarts and servers", () => {
  it("keeps the agents still offered when the runtime restarts again before anyone answered", async () => {
    const { state, service, restart } = await restarted();
    await service().list();
    await restart("life-3", state.panes);
    expect((await service().list()).sessions.map((entry) => [entry.pane_id, entry.resumes])).toEqual([["p1", true], ["p2", false]]);
  });

  it("never offers again a start herdr-core may have typed before it answered agent_start_failed", async () => {
    const { state, service } = await restarted();
    const restore = service();
    state.answer = async () => ({ agent_started: false, error: { code: "agent_start_failed", message: "claude did not start within 10 seconds" } });
    expect((await restore.restore("life-2", ["p1"])).results[0]?.outcome).toBe("unconfirmed");
    expect((await restore.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p2"]);
  });

  it("offers nothing until the runtime's own resume had time to fill its panes, then leaves out the ones it filled", async () => {
    const run = runtime({ p1: { id: CLAUDE, watch: "/claude/sessions" } });
    run.state.panes = [pane("p1", "claude"), pane("p2", "gemini")];
    await run.service().sweep();
    run.state.lifetime = "life-2";
    run.state.panes = [pane("p1", null), pane("p2", null)];
    const service = run.service();
    expect(await service.list()).toEqual({ restart: null, sessions: [], ready_in_ms: STOPPED_SETTLE_MS });
    expect((await service.restore("life-2", ["p2"])).results[0]?.error?.code).toBe("restart_changed");
    run.state.now += STOPPED_SETTLE_MS;
    run.state.panes = [pane("p1", "claude"), pane("p2", null)];
    expect((await service.list()).sessions.map((entry) => entry.pane_id)).toEqual(["p2"]);
    expect(run.state.launches).toEqual([]);
  });

  it("lets one of two servers on the same runtime answer each pane, and the other offers it no more", async () => {
    const claims = sharedClaims();
    const one = runtime({ p1: { id: CLAUDE, watch: "/claude/sessions" } }, claims);
    const two = runtime({ p1: { id: CLAUDE, watch: "/claude/sessions" } }, claims);
    for (const run of [one, two]) {
      run.state.panes = [pane("p1", "claude"), pane("p2", "gemini")];
      await run.service().sweep();
      await run.restart("life-2", [pane("p1", null), pane("p2", null)]);
    }
    expect((await one.service().restore("life-2", ["p1"])).results[0]?.outcome).toBe("resumed");
    await two.service().dismiss("life-2", ["p2"]);
    expect((await two.service().restore("life-2", ["p1"])).results[0]?.error?.code).toBe("not_offered");
    expect([(await one.service().list()).sessions, (await two.service().list()).sessions]).toEqual([[], []]);
    expect([one.state.launches.length, two.state.launches.length]).toEqual([1, 0]);
  });
});
