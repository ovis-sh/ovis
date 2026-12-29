/**
 * Another herdr session of this PC as a PC of its own (kind "session"): found, added, saved apart from machines.json,
 * served by a child server of this one (here a fake bridge), refused where it is this server's own session or not a
 * socket this account can use, and connected again once the session comes back.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { FoundHerdrSession } from "../../herdr-host/herdr-discovery.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { NOT_SESSION_ENV, sessionEnv } from "../../herdr-core/machine-bridge.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import type { PushService } from "../notify/push-payload.ts";
import { coreSessionOf, LOCAL_SESSION_NO_MOVE, LOCAL_SESSION_NO_UPDATE, savedSession } from "./machines-parts.ts";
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

/** where herdr-core's session `name` listens, as sessionSocket would put it on macOS */
const coreSocketOf = (name: string) => `/home/someone/.local/state/herdr-core/${name}/${name}.sock`;
/** where herdr puts session `name`'s socket (herdrSessionSocket) */
const herdrSocketOf = (name: string | undefined) => name ? `${HOME}/sessions/${name}/herdr.sock` : SERVED;

function fixture(state = mkdtempSync("/tmp/ovis-ls-"), where: { served: { herdr: string | null; core: string | null }; found: FoundHerdrSession[]; cores?: string[] } = { served: { herdr: SERVED, core: null }, found: FOUND }) {
  const statuses = new Map<string, "usable" | "gone" | "refused">([[SERVED, "usable"], [SECOND, "usable"]]);
  // herdr-core's sessions by their socket: none answers unless a test says so
  const coreStatuses = new Map<string, "usable" | "gone" | { refused: string }>();
  const snapshot: SessionSnapshot = { protocol: 22, version: "0.9.5", workspaces: [{ workspace_id: "w1", label: "second-work" }] as SessionSnapshot["workspaces"], tabs: [], panes: [], layouts: [], agents: [] };
  const bridges: ReturnType<typeof fakeBridge>[] = [];
  const starts: { id: string; name: string; socket: string; core?: { session: string; socket: string } | undefined }[] = [];
  const push = { seed() {}, async onStatus() {}, async onEnded() {}, async onTerminalsLost() {}, async onFailed() {}, moved() {} } as unknown as PushService;
  const local: SessionSnapshot = { protocol: 22, version: "0.9.5", workspaces: [], tabs: [], panes: [], layouts: [], agents: [] };
  const manager = new MachineManager(state, push, new CompletionTracker(null), async () => local, {
    sessions: {
      start: async (pc) => { starts.push(pc.core ? pc : { id: pc.id, name: pc.name, socket: pc.socket }); const bridge = fakeBridge(snapshot); bridges.push(bridge); return bridge; },
      status: async (socket) => statuses.get(socket) ?? "refused",
      find: async () => where.found,
      cores: async () => where.cores ?? [],
      coreSocket: coreSocketOf,
      coreStatus: async (socket) => coreStatuses.get(socket) ?? "gone",
      herdrSocket: herdrSocketOf,
      served: () => where.served,
    },
  });
  cleanups.push(async () => { await manager.stop(); rmSync(state, { recursive: true, force: true }); });
  const session = (): Machine | undefined => manager.list().find((machine) => machine.kind === "session");
  return { manager, state, statuses, coreStatuses, bridges, starts, session };
}

const request = (method: string, body?: unknown) => new Request("http://localhost/api/machines/local-sessions", {
  method, headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("herdr sessions of this PC", () => {
  it("lists the sessions running here but the one this server serves, and marks one added", async () => {
    const f = fixture();
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second", runtime: "herdr" }]);
    const added = await f.manager.addLocalSession(SECOND);
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second", runtime: "herdr", added: added.id }]);
  });

  it("knows this server's own session through a link in its path, as discovery names it by the real path", async () => {
    const root = mkdtempSync("/tmp/ovis-ls-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "real", "herdr", "sessions", "second"), { recursive: true });
    symlinkSync(join(root, "real"), join(root, "link"));
    const real = realpathSync(join(root, "real", "herdr"));
    const found = [{ socket_path: `${real}/herdr.sock`, label: "Default session" }, { socket_path: `${real}/sessions/second/herdr.sock`, session: "second", label: "second" }];
    const f = fixture(undefined, { served: { herdr: join(root, "link", "herdr", "herdr.sock"), core: null }, found });
    expect(await f.manager.listLocalSessions()).toEqual([{ ...found[1]!, runtime: "herdr" }]);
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

  it("refuses an update and a move to herdr-core for a session PC", async () => {
    const f = fixture();
    const added = await f.manager.addLocalSession(SECOND);
    expect(() => f.manager.update(added.id)).toThrow(LOCAL_SESSION_NO_UPDATE);
    await until(() => f.session()?.state === "connected", "the connection");
    const move = await handleMachineRequest(new Request(`http://localhost/api/machines/${added.id}/runtime/move`, { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ revision: "x" }) }), f.manager, { owner: true });
    expect(move.status).toBe(409);
    expect(await move.json()).toEqual({ error: { code: "move_unavailable", message: LOCAL_SESSION_NO_MOVE } });
  });
});

describe("herdr sessions of this PC on herdr-core", () => {
  const THIRD = herdrSocketOf("third");

  it("lists a session that runs on herdr-core only, at the place herdr puts its socket, and adds it", async () => {
    const f = fixture(undefined, { served: { herdr: SERVED, core: null }, found: FOUND, cores: ["third", "ovis-test"] });
    // this app's test sessions are left out
    expect(await f.manager.listLocalSessions()).toEqual([
      { socket_path: SECOND, session: "second", label: "second", runtime: "herdr" },
      { socket_path: THIRD, session: "third", label: "third", runtime: "herdr-core" },
    ]);
    f.coreStatuses.set(coreSocketOf("third"), "usable");
    const added = await f.manager.addLocalSession(THIRD);
    expect(added.local_session).toEqual({ socket_path: THIRD, session: "third", label: "third" });
    await until(() => f.session()?.state === "connected", "the herdr-core session to connect");
    expect(f.starts).toEqual([{ id: added.id, name: added.name, socket: THIRD, core: { session: "third", socket: coreSocketOf("third") } }]);
    expect((await f.manager.listLocalSessions()).find((row) => row.session === "third")?.added).toBe(added.id);
  });

  it("offers one row for a session on both runtimes and serves herdr-core's, where the panes are after a move", async () => {
    const f = fixture(undefined, { served: { herdr: SERVED, core: null }, found: FOUND, cores: ["second"] });
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second", runtime: "herdr-core" }]);
    f.coreStatuses.set(coreSocketOf("second"), "usable");
    const added = await f.manager.addLocalSession(SECOND);
    await until(() => f.session()?.state === "connected", "the connection");
    expect(f.starts).toEqual([{ id: added.id, name: added.name, socket: SECOND, core: { session: "second", socket: coreSocketOf("second") } }]);
  });

  it("names herdr's default session's core default", () => {
    expect(coreSessionOf(undefined)).toBe("default");
    expect(coreSessionOf("ngo")).toBe("ngo");
  });

  it("hides the session this server serves on herdr-core: the core it holds, and the herdr it was started for", async () => {
    // this server was started for herdr's default session and holds herdr-core's `second`
    const f = fixture(undefined, { served: { herdr: SERVED, core: coreSocketOf("second") }, found: FOUND, cores: ["default", "second", "third"] });
    expect(await f.manager.listLocalSessions()).toEqual([{ socket_path: THIRD, session: "third", label: "third", runtime: "herdr-core" }]);
    f.coreStatuses.set(coreSocketOf("second"), "usable");
    expect(await f.manager.addLocalSession(SECOND).catch((error: unknown) => (error as LocalSessionError).failure)).toBe("served");
    expect(await f.manager.addLocalSession(SERVED).catch((error: unknown) => (error as LocalSessionError).failure)).toBe("served");
    // held as hc's default, with no herdr socket known (a server started on herdr-core): herdr's default session is it
    const g = fixture(undefined, { served: { herdr: null, core: coreSocketOf("default") }, found: FOUND, cores: ["default"] });
    expect(await g.manager.listLocalSessions()).toEqual([{ socket_path: SECOND, session: "second", label: "second", runtime: "herdr" }]);
  });

  it("refuses a core another Ovis holds with its words, and shows them on a PC added before, starting no server", async () => {
    const f = fixture(undefined, { served: { herdr: SERVED, core: null }, found: FOUND, cores: ["second"] });
    const words = "Another Ovis already serves this herdr-core (/x.sock): an Ovis server (pid 7, state folder /s). Close it to serve the core from this one, or open that one";
    f.coreStatuses.set(coreSocketOf("second"), { refused: words });
    const refused = await f.manager.addLocalSession(SECOND).then(() => { throw new Error("added"); }, (error: unknown) => error as LocalSessionError);
    expect({ failure: refused.failure, message: refused.message }).toEqual({ failure: "held", message: words });
    const answer = await handleMachineRequest(request("POST", { socket_path: SECOND }), f.manager, { owner: true });
    expect({ status: answer.status, body: await answer.json() }).toEqual({ status: 409, body: { error: { code: "local_session_held", message: words } } });
    // added while the core was free; another Ovis took it since
    f.coreStatuses.set(coreSocketOf("second"), "usable");
    await f.manager.addLocalSession(SECOND);
    await until(() => f.session()?.state === "connected", "the connection");
    f.coreStatuses.set(coreSocketOf("second"), { refused: words });
    f.bridges[0]!.crash();
    await until(() => f.session()?.state === "reconnecting" && f.session()?.error === words, "the holder to be named");
    expect(f.starts.length).toBe(1);
  }, 15_000);

  it("keeps serving herdr-core once it did: a core that stopped is started by its server again, never herdr's server in its place", async () => {
    const f = fixture(undefined, { served: { herdr: SERVED, core: null }, found: FOUND, cores: ["second"] });
    f.coreStatuses.set(coreSocketOf("second"), "usable");
    const added = await f.manager.addLocalSession(SECOND);
    await until(() => f.session()?.state === "connected", "the first connection");
    // saved as served on herdr-core, and listed so whichever runtime answers
    await until(() => f.session()?.local_session?.on_core === true, "the runtime to be saved");
    expect(JSON.parse(readFileSync(join(f.state, "local-sessions.json"), "utf8"))[0].local_session).toEqual({ socket_path: SECOND, session: "second", label: "second", on_core: true });
    f.coreStatuses.set(coreSocketOf("second"), "gone");
    expect((await f.manager.listLocalSessions())[0]).toMatchObject({ runtime: "herdr-core", added: added.id });
    // the core is gone and herdr's server for `second` answers (statuses): the PC's server is started on the core again
    f.bridges[0]!.crash();
    await until(() => f.session()?.state === "connected" && f.starts.length === 2, "the core's session to connect again");
    expect(f.starts[1]?.core).toEqual({ session: "second", socket: coreSocketOf("second") });
    // its server failed to start (no hc, say): the usual back-off, and connected once it starts
    f.bridges[1]!.crash();
    f.coreStatuses.set(coreSocketOf("second"), { refused: "Another Ovis already serves this herdr-core" });
    await until(() => f.session()?.state === "reconnecting" && f.session()?.error?.includes("Another Ovis") === true, "the refusal");
    f.coreStatuses.set(coreSocketOf("second"), "usable");
    await until(() => f.session()?.state === "connected" && f.starts.length === 3, "the connection after the back-off");
    expect(f.starts[2]?.core).toEqual({ session: "second", socket: coreSocketOf("second") });
  }, 20_000);

  it("loads a session PC saved before herdr-core was looked for, and serves the runtime that holds it now", async () => {
    const state = mkdtempSync("/tmp/ovis-ls-");
    // as the first release of session PCs wrote it: no runtime in it
    writeFileSync(join(state, "local-sessions.json"), JSON.stringify([{ id: "00000000-0000-4000-8000-000000000001", name: "ngo", kind: "session", local_session: { socket_path: SECOND, label: "second", session: "second" }, enabled: true, snapshot: null }]));
    const first = fixture(state);
    await until(() => first.session()?.state === "connected", "the classic connection");
    expect(first.starts).toEqual([{ id: "00000000-0000-4000-8000-000000000001", name: "ngo", socket: SECOND }]);
    await first.manager.stop();
    // after a move of that session to herdr-core
    const second = fixture(state);
    second.coreStatuses.set(coreSocketOf("second"), "usable");
    await until(() => second.session()?.state === "connected" && second.starts.length === 1, "the core connection");
    expect(second.starts[0]?.core).toEqual({ session: "second", socket: coreSocketOf("second") });
    await until(() => second.session()?.local_session?.on_core === true, "the runtime to be saved");
    expect(JSON.parse(readFileSync(join(state, "local-sessions.json"), "utf8"))[0].local_session).toEqual({ socket_path: SECOND, label: "second", session: "second", on_core: true });
    await second.manager.stop();
    // the next start, with the core not running: served on herdr-core all the same (its server starts the core)
    const third = fixture(state);
    await until(() => third.session()?.state === "connected" && third.starts.length === 1, "the restored core connection");
    expect(third.starts[0]?.core).toEqual({ session: "second", socket: coreSocketOf("second") });
  }, 15_000);

  it("adds a herdr-core session only at the place herdr puts its socket, unless herdr's own answers there", async () => {
    const f = fixture(undefined, { served: { herdr: SERVED, core: null }, found: FOUND, cores: ["third"] });
    f.coreStatuses.set(coreSocketOf("third"), "usable");
    expect(await f.manager.addLocalSession("/elsewhere/sessions/third/herdr.sock").catch((error: unknown) => (error as LocalSessionError).failure)).toBe("refused");
    expect(f.session()).toBeUndefined();
  });

  it("starts herdr-core's session with its name, its socket and this server's hc, and herdr's with neither", () => {
    const parent = { HOME: "/home/someone", PATH: "/bin", HC_SESSION: "mine", HC_SOCKET: "/mine.sock", OVIS_HC_BIN: "/old/hc", OVIS_RUNTIME: "herdr-core", HERDR_SOCKET: "/adapter.sock", OVIS_STATE_DIR: "/s" };
    const core = sessionEnv({ socket: SECOND, core: { session: "second", socket: coreSocketOf("second") } }, "/s/local-sessions/x", parent, "/opt/hc");
    expect(core).toEqual({ HOME: "/home/someone", PATH: "/bin", HERDR_SOCKET: SECOND, OVIS_RUNTIME: "herdr-core", HC_SESSION: "second", HC_SOCKET: coreSocketOf("second"), OVIS_HC_BIN: "/opt/hc", OVIS_LOCAL_SESSION_STATE: "/s/local-sessions/x" });
    // no hc found or named: the child looks for one itself
    expect(sessionEnv({ socket: SECOND, core: { session: "second", socket: coreSocketOf("second") } }, "/d", parent, "hc")["OVIS_HC_BIN"]).toBeUndefined();
    expect(sessionEnv({ socket: SECOND }, "/d", parent, "/opt/hc")).toEqual({ HOME: "/home/someone", PATH: "/bin", HERDR_SOCKET: SECOND, OVIS_RUNTIME: "herdr", OVIS_LOCAL_SESSION_STATE: "/d" });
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
    expect(await listed.json()).toEqual({ sessions: [{ socket_path: SECOND, session: "second", label: "second", runtime: "herdr" }] });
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
    expect(savedSession({ socket_path: SECOND, label: "second", session: "second", on_core: true })).toEqual({ socket_path: SECOND, label: "second", session: "second", on_core: true });
    for (const bad of [null, "x", { socket_path: "x", label: "x" }, { socket_path: SECOND }, { socket_path: SECOND, label: 1 }, { socket_path: SECOND, label: "x", session: "../x" }, { socket_path: SECOND, label: "x".repeat(257) }, { socket_path: SECOND, label: "x", on_core: "yes" }]) {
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
