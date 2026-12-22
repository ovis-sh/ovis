/**
 * Another herdr session of this PC as a PC of its own (kind "session"): found, added, saved apart from machines.json,
 * served by a child server of this one (here a fake bridge), refused where it is this server's own session or not a
 * socket this account can use, and connected again once the session comes back.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FoundHerdrSession, Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { NOT_SESSION_ENV } from "../../herdr-core/machine-bridge.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import type { PushService } from "../notify/push-payload.ts";
import { LOCAL_SESSION_NO_MOVE, LOCAL_SESSION_NO_UPDATE, savedSession } from "./machines-parts.ts";
import { LocalSessionError, MachineManager } from "./machines.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const HOME = "/home/someone/.config/herdr";
const SERVED = `${HOME}/herdr.sock`;
const SECOND = `${HOME}/sessions/second/herdr.sock`;
const FOUND: FoundHerdrSession[] = [{ socket_path: SERVED, label: "Default session" }, { socket_path: SECOND, session: "second", label: "second" }];

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await Bun.sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

/** A session's server as startSessionBridge gives it: a fake that answers /api/session and the status socket. */
function fakeBridge(snapshot: SessionSnapshot) {
  const exited = Promise.withResolvers<void>();
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(request, srv) {
      if (request.headers.get("authorization") !== "Bearer session-token") return new Response(null, { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/ws") return srv.upgrade(request) ? undefined : new Response(null, { status: 400 });
      if (path === "/api/session") return Response.json({ snapshot });
      if (path === "/api/health") return Response.json({ herdr: { version: "0.9.5", protocol: 22 } });
      return new Response(null, { status: 404 });
    },
    websocket: { message() {} },
  });
  let stopped = false;
  const bridge: MachineBridge & { stopped: () => boolean; crash: () => void } = {
    endpoint: { url: `http://127.0.0.1:${server.port}`, token: "session-token" },
    exited: exited.promise,
    stop: async () => { stopped = true; await server.stop(true); exited.resolve(); },
    stopped: () => stopped,
    crash: () => { void server.stop(true).then(() => exited.resolve()); },
  };
  cleanups.push(() => server.stop(true));
  return bridge;
}

function fixture(state = mkdtempSync("/tmp/ovis-ls-"), where: { served: string; found: FoundHerdrSession[] } = { served: SERVED, found: FOUND }) {
  const statuses = new Map<string, "usable" | "gone" | "refused">([[SERVED, "usable"], [SECOND, "usable"]]);
  const snapshot: SessionSnapshot = { protocol: 22, version: "0.9.5", workspaces: [{ workspace_id: "w1", label: "second-work" }] as SessionSnapshot["workspaces"], tabs: [], panes: [], layouts: [], agents: [] };
  const bridges: ReturnType<typeof fakeBridge>[] = [];
  const starts: { id: string; name: string; socket: string }[] = [];
  const push = { seed() {}, async onStatus() {}, async onEnded() {}, async onTerminalsLost() {}, async onFailed() {}, moved() {} } as unknown as PushService;
  const local: SessionSnapshot = { protocol: 22, version: "0.9.5", workspaces: [], tabs: [], panes: [], layouts: [], agents: [] };
  const manager = new MachineManager(state, push, new CompletionTracker(null), async () => local, {
    sessions: {
      start: async (pc) => { starts.push(pc); const bridge = fakeBridge(snapshot); bridges.push(bridge); return bridge; },
      status: async (socket) => statuses.get(socket) ?? "refused",
      find: async () => where.found,
      served: () => where.served,
    },
  });
  cleanups.push(async () => { await manager.stop(); rmSync(state, { recursive: true, force: true }); });
  const session = (): Machine | undefined => manager.list().find((machine) => machine.kind === "session");
  return { manager, state, statuses, bridges, starts, session };
}

const request = (method: string, body?: unknown) => new Request("http://localhost/api/machines/local-sessions", {
  method, headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("herdr sessions of this PC", () => {
  it("lists the sessions running here but the one this server serves, and marks one added", async () => {
    const f = fixture();
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second" }]);
    const added = await f.manager.addLocalSession(SECOND);
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second", added: added.id }]);
  });

  it("knows this server's own session through a link in its path, as discovery names it by the real path", async () => {
    const root = mkdtempSync("/tmp/ovis-ls-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "real", "herdr", "sessions", "second"), { recursive: true });
    symlinkSync(join(root, "real"), join(root, "link"));
    const real = realpathSync(join(root, "real", "herdr"));
    const found = [{ socket_path: `${real}/herdr.sock`, label: "Default session" }, { socket_path: `${real}/sessions/second/herdr.sock`, session: "second", label: "second" }];
    const f = fixture(undefined, { served: join(root, "link", "herdr", "herdr.sock"), found });
    expect(await f.manager.listLocalSessions()).toEqual([found[1]!]);
    expect(await f.manager.addLocalSession(found[0]!.socket_path).catch((error: unknown) => (error as LocalSessionError).failure)).toBe("served");
  });

  it("adds a session as a PC of its own, served by its own server, saved apart from machines.json", async () => {
    const f = fixture();
    const added = await f.manager.addLocalSession(SECOND, "ngo");
    expect(added).toMatchObject({ kind: "session", name: "ngo", local_session: { socket_path: SECOND, session: "second", label: "second" } });
    await until(() => f.session()?.state === "connected", "the session PC to connect");
    expect(f.starts).toEqual([{ id: added.id, name: "ngo", socket: SECOND }]);
    expect(f.session()?.snapshot?.workspaces.map((w) => w.label)).toEqual(["second-work"]);
    expect(f.session()?.herdr).toEqual({ version: "0.9.5", protocol: 22 });
    // nothing to update, no update offer
    expect(f.session()?.ovis_update ?? null).toBeNull();
    const saved = JSON.parse(readFileSync(join(f.state, "local-sessions.json"), "utf8")) as unknown[];
    expect(saved).toEqual([expect.objectContaining({ id: added.id, kind: "session", name: "ngo", local_session: added.local_session, enabled: true })]);
    // an older release refuses a PC it does not know in machines.json: none is written there
    expect(existsSync(join(f.state, "machines.json")) ? JSON.parse(readFileSync(join(f.state, "machines.json"), "utf8")) : []).toEqual([]);
  });

  it("names a PC added without a name after this PC and the session", async () => {
    const f = fixture();
    const added = await f.manager.addLocalSession(SECOND);
    expect(added.name).toEndWith(" · second");
  });

  it("refuses this server's own session, a session added already, one that is gone, an unsafe socket and a bad path", async () => {
    const f = fixture();
    const failure = (socket: unknown, name?: unknown) => f.manager.addLocalSession(socket, name).then(() => null, (error: unknown) => error instanceof LocalSessionError ? error.failure : String(error));
    expect(await failure("relative/herdr.sock")).toBe("invalid");
    expect(await failure(`${HOME}/sessions/x/other.sock`)).toBe("invalid");
    expect(await failure(SECOND, "")).toBe("invalid");
    expect(await failure(SERVED)).toBe("served");
    f.statuses.set(SECOND, "gone");
    expect(await failure(SECOND)).toBe("gone");
    f.statuses.set(SECOND, "refused");
    expect(await failure(SECOND)).toBe("refused");
    expect(f.manager.list().filter((machine) => machine.kind === "session")).toEqual([]);
    expect(existsSync(join(f.state, "local-sessions.json"))).toBe(false);
    f.statuses.set(SECOND, "usable");
    await f.manager.addLocalSession(SECOND);
    expect(await failure(SECOND)).toBe("added");
    expect(f.starts.length).toBeLessThanOrEqual(1);
  });

  it("goes on trying a session that stopped, starts no server while it is gone, and connects once it is back", async () => {
    const f = fixture();
    await f.manager.addLocalSession(SECOND);
    await until(() => f.session()?.state === "connected", "the first connection");
    f.statuses.set(SECOND, "gone");
    f.bridges[0]!.crash();
    await until(() => f.session()?.state === "reconnecting" && f.session()?.error?.includes("not running") === true, "the gone session to be told");
    expect(f.starts.length).toBe(1);
    f.statuses.set(SECOND, "usable");
    await until(() => f.session()?.state === "connected", "the session to connect again");
    expect(f.starts.length).toBe(2);
  }, 15_000);

  it("stops the session's server when the PC is turned off or removed, and forgets it", async () => {
    const f = fixture();
    const added = await f.manager.addLocalSession(SECOND);
    await until(() => f.session()?.state === "connected", "the connection");
    f.manager.patch(added.id, { enabled: false });
    await until(() => f.bridges[0]!.stopped(), "the server to stop on turn off");
    f.manager.patch(added.id, { enabled: true });
    await until(() => f.session()?.state === "connected" && f.bridges.length === 2, "the connection on turn on");
    f.manager.remove(added.id);
    await until(() => f.bridges[1]!.stopped(), "the server to stop on remove");
    expect(f.session()).toBeUndefined();
    expect(JSON.parse(readFileSync(join(f.state, "local-sessions.json"), "utf8"))).toEqual([]);
  });

  it("restores a saved session PC on the next start and connects it", async () => {
    const state = mkdtempSync("/tmp/ovis-ls-");
    const first = fixture(state);
    const added = await first.manager.addLocalSession(SECOND, "ngo");
    await until(() => first.session()?.state === "connected", "the first connection");
    await first.manager.stop();
    const second = fixture(state);
    await until(() => second.session()?.state === "connected", "the restored connection");
    expect(second.session()).toMatchObject({ id: added.id, name: "ngo", kind: "session", local_session: added.local_session });
  });

  it("refuses to start on a session registration it cannot read, and keeps it", async () => {
    const state = mkdtempSync("/tmp/ovis-ls-");
    cleanups.push(() => rmSync(state, { recursive: true, force: true }));
    const text = JSON.stringify([{ id: "00000000-0000-4000-8000-000000000000", kind: "session", name: "x", enabled: true, local_session: { socket_path: "not-a-socket", label: "x" } }]);
    writeFileSync(join(state, "local-sessions.json"), text);
    expect(() => new MachineManager(state, {} as PushService, new CompletionTracker(null), async () => { throw new Error("offline"); })).toThrow("Invalid machine registration");
    expect(readFileSync(join(state, "local-sessions.json"), "utf8")).toBe(text);
  });

  it("refuses setup, update and a move to herdr-core for a session PC", async () => {
    const f = fixture();
    const added = await f.manager.addLocalSession(SECOND);
    expect(() => f.manager.updateBridge(added.id)).toThrow(LOCAL_SESSION_NO_UPDATE);
    expect(() => f.manager.setup({ destination: "x", machine_id: added.id })).toThrow(LOCAL_SESSION_NO_UPDATE);
    await until(() => f.session()?.state === "connected", "the connection");
    const move = await handleMachineRequest(new Request(`http://localhost/api/machines/${added.id}/runtime/move`, { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ revision: "x" }) }), f.manager, { owner: true });
    expect(move.status).toBe(409);
    expect(await move.json()).toEqual({ error: { code: "move_unavailable", message: LOCAL_SESSION_NO_MOVE } });
    const all = await handleMachineRequest(new Request("http://localhost/api/machines/runtime/move-all", { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ plans: [{ machine_id: added.id, revision: "x" }] }) }), f.manager, { owner: true });
    expect(await all.text()).toContain(LOCAL_SESSION_NO_MOVE);
  });
});

describe("GET and POST /api/machines/local-sessions", () => {
  it("are the owner's alone", async () => {
    const f = fixture();
    for (const options of [{}, { owner: true, readOnly: true }]) {
      for (const asked of [request("GET"), request("POST", { socket_path: SECOND })]) {
        const response = await handleMachineRequest(asked, f.manager, options);
        expect(response.status).toBe(403);
      }
    }
    expect(f.session()).toBeUndefined();
  });

  it("lists, adds and words each refusal", async () => {
    const f = fixture();
    const listed = await handleMachineRequest(request("GET"), f.manager, { owner: true });
    expect(await listed.json()).toEqual({ sessions: [{ socket_path: SECOND, session: "second", label: "second" }] });
    const added = await handleMachineRequest(request("POST", { socket_path: SECOND }), f.manager, { owner: true });
    expect(added.status).toBe(201);
    expect(((await added.json()) as { machine: Machine }).machine).toMatchObject({ kind: "session", local_session: { socket_path: SECOND } });
    const answers: [unknown, number, string][] = [
      [{ socket_path: SECOND }, 409, "local_session_added"],
      [{ socket_path: SERVED }, 409, "local_session_served"],
      [{ socket_path: 5 }, 400, "local_session_invalid"],
      [null, 400, "invalid_body"],
    ];
    for (const [body, status, code] of answers) {
      const response = await handleMachineRequest(request("POST", body), f.manager, { owner: true });
      expect({ status: response.status, code: ((await response.json()) as { error: { code: string } }).error.code }).toEqual({ status, code });
    }
    expect((await handleMachineRequest(request("DELETE"), f.manager, { owner: true })).status).toBe(405);
  });
});

describe("savedSession", () => {
  it("takes a saved session as written and refuses anything else", () => {
    expect(savedSession({ socket_path: SECOND, label: "second", session: "second" })).toEqual({ socket_path: SECOND, label: "second", session: "second" });
    expect(savedSession({ socket_path: SERVED, label: "Default session" })).toEqual({ socket_path: SERVED, label: "Default session" });
    for (const bad of [null, "x", { socket_path: "x", label: "x" }, { socket_path: SECOND }, { socket_path: SECOND, label: 1 }, { socket_path: SECOND, label: "x", session: "../x" }, { socket_path: SECOND, label: "x".repeat(257) }]) {
      expect(savedSession(bad)).toBeNull();
    }
  });
});

describe("a session server's environment", () => {
  it("leaves out what makes this server the one it is, and keeps the rest", () => {
    for (const name of ["PORT", "HOST", "HERDR_SOCKET", "HERDR_SOCKET_PATH", "HC_SESSION", "HC_SOCKET", "OVIS_TOKEN", "OVIS_BOOT_ID", "OVIS_STATE_DIR", "OVIS_RUNTIME", "OVIS_FIRST_RUNTIME", "OVIS_PROFILE", "OVIS_PREVIEW", "OVIS_PREVIEW_PROFILE", "OVIS_REMOTE", "OVIS_MANAGED", "OVIS_HC_MACHINE", "OVIS_HC_BIN"]) {
      expect(NOT_SESSION_ENV.test(name)).toBe(true);
    }
    for (const name of ["HOME", "PATH", "OVIS_HERDR_BIN", "OVIS_PTY_SIDECAR_BIN", "OVIS_TELEMETRY", "HERDR_TEST_SESSION", "XDG_CONFIG_HOME", "OVIS_TOKENS", "SHOST"]) {
      expect(NOT_SESSION_ENV.test(name)).toBe(false);
    }
  });
});
