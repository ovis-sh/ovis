import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTAINER, DOCKERFILE, decide, hookDirSafe, serve, unset } from "./self-hosted-runner/hook-docker-proxy.ts";

// The calls Docker CLI 29 makes for ci.yml's Hook kill tests (recorded from `DOCKER_BUILDKIT=0 docker build` and
// scripts/self-hosted-runner/hook-test-container.sh against a recording socket), and calls a job must never get through.
const HOOK = "/var/lib/ovis-hookjob";
const RECORDED = JSON.parse(readFileSync(new URL("./fixtures/hook-docker-create.json", import.meta.url), "utf8")) as Record<string, unknown> & { HostConfig: Record<string, unknown> };
const ID = "a".repeat(64);
const OTHER = "b".repeat(64);
const call = (method: string, target: string, body?: unknown) => {
  const url = new URL(target, "http://docker");
  return { method, path: url.pathname, query: url.searchParams, body };
};
const verdict = (method: string, target: string, body?: unknown) => decide(call(method, target, body), new Set([ID]), HOOK);
const host = (changes: Record<string, unknown>) => ({ ...RECORDED, HostConfig: { ...RECORDED.HostConfig, ...changes } });
const CREATE = `/v1.52/containers/create?name=${CONTAINER}`;

describe("the hook docker proxy's policy", () => {
  it("passes the hook test's own calls, as Docker CLI 29 makes them", () => {
    expect(verdict("HEAD", "/_ping")).toEqual({ allow: true });
    expect(verdict("GET", "/v1.52/version")).toEqual({ allow: true });
    expect(verdict("POST", `/v1.52/build?dockerfile=${DOCKERFILE}&pull=1&t=ovis-hook-test%3Aci&version=1`)).toEqual({ allow: true });
    expect(verdict("POST", CREATE, RECORDED)).toEqual({ allow: true });
    expect(verdict("POST", `/v1.52/containers/${ID}/start`)).toEqual({ allow: true });
    expect(verdict("POST", `/v1.52/containers/${ID}/wait?condition=removed`)).toEqual({ allow: true });
    expect(verdict("GET", `/v1.52/containers/${ID}/json`)).toEqual({ allow: true });
    expect(verdict("GET", `/v1.52/containers/${ID.slice(0, 12)}/top`)).toEqual({ allow: true });
    expect(verdict("GET", `/v1.52/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ name: { [`^/${CONTAINER}$`]: true } }))}`)).toEqual({ allow: true });
    expect(verdict("GET", `/v1.52/events?since=2026-12-10T00%3A00%3A00Z&filters=${encodeURIComponent(JSON.stringify({ container: { [ID]: true }, event: { destroy: true } }))}`)).toEqual({ allow: true });
  });

  it("refuses a build of anything else, by BuildKit, on another network or from a remote context", () => {
    const ok = `dockerfile=${DOCKERFILE}&t=ovis-hook-test%3Aci&version=1`;
    for (const query of [`${ok}&networkmode=host`, `${ok}&remote=https://example.com/x.git`, `dockerfile=${DOCKERFILE}&t=ovis-hook-test%3Aci&version=2`, `dockerfile=Dockerfile&t=ovis-hook-test%3Aci`, `dockerfile=${DOCKERFILE}&t=other%3Aci`, `${ok}&extrahosts=%5B%22x%3A10.0.0.1%22%5D`, `${ok}&cgroupparent=%2F`, `${ok}&session=x`, `${ok}&outputs=x`]) {
      expect([query, verdict("POST", `/v1.52/build?${query}`).allow]).toEqual([query, false]);
    }
  });

  it("refuses a container that escapes: privileged, another network, a capability, a device, a host namespace, a mount outside the job directory, unmasked /proc", () => {
    const escapes: Record<string, unknown>[] = [
      { Privileged: true }, { NetworkMode: "host" }, { NetworkMode: "bridge" }, { CapAdd: ["SYS_ADMIN"] }, { CapDrop: [] },
      { SecurityOpt: ["no-new-privileges", "apparmor=unconfined"] }, { SecurityOpt: null }, { Devices: [{ PathOnHost: "/dev/sda", PathInContainer: "/dev/sda", CgroupPermissions: "rwm" }] },
      { PidMode: "host" }, { IpcMode: "host" }, { UTSMode: "host" }, { UsernsMode: "host" }, { CgroupnsMode: "host" },
      { Binds: ["/:/host", `${HOOK}/out:/out`] }, { Binds: [`${HOOK}/src:/src`, `${HOOK}/out:/out`] }, { Binds: [`${HOOK}/src:/src:ro`, `${HOOK}/out:/out`, "/var/run/docker.sock:/s"] },
      { Binds: [`${HOOK}/../../etc:/src:ro`, `${HOOK}/out:/out`] }, { Mounts: [{ Type: "bind", Source: "/", Target: "/host" }] }, { MaskedPaths: [] }, { ReadonlyPaths: [] },
      { VolumesFrom: ["ovis-vm-job"] }, { Sysctls: { "net.ipv4.ip_forward": "1" } }, { Runtime: "runsc" }, { DeviceRequests: [{ Count: -1 }] }, { Init: false }, { AutoRemove: false },
      { PidsLimit: 0 }, { ExtraHosts: ["x:10.0.0.1"] }, { Links: ["ovis-vm-job:job"] }, { OomKillDisable: true },
    ];
    for (const change of escapes) expect([change, verdict("POST", CREATE, host(change)).allow]).toEqual([change, false]);
    expect(verdict("POST", CREATE, { ...RECORDED, Image: "ubuntu:24.04" }).allow).toBe(false);
    expect(verdict("POST", CREATE, { ...RECORDED, User: "root" }).allow).toBe(false);
    expect(verdict("POST", CREATE, { ...RECORDED, NetworkingConfig: { EndpointsConfig: { bridge: {} } } }).allow).toBe(false);
    expect(verdict("POST", `/v1.52/containers/create?name=other`, RECORDED).allow).toBe(false);
    expect(verdict("POST", "/v1.52/containers/create", RECORDED).allow).toBe(false);
    expect(verdict("POST", CREATE, null).allow).toBe(false);
  });

  it("refuses every other call: exec, attach, pulls, volumes, networks, other containers, BuildKit's session", () => {
    for (const [method, target] of [
      ["POST", `/v1.52/containers/${ID}/exec`], ["POST", `/v1.52/containers/${ID}/attach?stream=1`], ["POST", "/v1.52/images/create?fromImage=alpine"],
      ["POST", "/v1.52/volumes/create"], ["POST", "/v1.52/networks/create"], ["GET", `/v1.52/containers/${OTHER}/json`], ["POST", `/v1.52/containers/${OTHER}/start`],
      ["GET", "/v1.52/containers/ovis-vm-job/json"], ["POST", `/v1.52/containers/${OTHER}/wait`], ["POST", "/v1.52/session"], ["POST", "/grpc"], ["DELETE", `/v1.52/containers/${ID}`], ["POST", `/v1.52/containers/${ID}/kill`],
      ["GET", "/v1.52/containers/json?all=1"], ["GET", "/v1.52/events"], ["GET", `/v1.52/events?filters=${encodeURIComponent(JSON.stringify({ container: { [OTHER]: true } }))}`],
      ["PUT", `/v1.52/containers/${ID}/archive?path=/`], ["GET", `/v1.52/containers/${ID}/archive?path=/`], ["POST", "/v1.52/build?dockerfile=x"], ["GET", `/v1.52/containers/${ID.slice(0, 6)}/json`],
    ] as const) {
      expect([method, target, verdict(method, target).allow]).toEqual([method, target, false]);
    }
  });

  it("takes null, false, 0, empty text and lists or objects of those as unset", () => {
    for (const value of [null, false, 0, "", [], {}, [0, 0], { Type: "", Config: {} }]) expect(unset(value)).toBe(true);
    for (const value of [true, 1, "x", ["x"], { a: 1 }, -1]) expect(unset(value)).toBe(false);
  });
});

describe("the job directory", () => {
  const made: string[] = [];
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("is refused unless only root writes it and its src and out are the runner user's real directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-dir-"));
    made.push(dir);
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "out"));
    // this test's user is not root, and not uid 1001 unless it runs as the runner: refused either way
    expect(hookDirSafe(dir)).not.toBeNull();
    const link = join(tmpdir(), `hook-link-${process.pid}`);
    symlinkSync(dir, link);
    made.push(link);
    expect(hookDirSafe(link)).toContain("not a directory only root writes");
    chmodSync(dir, 0o777);
    expect(hookDirSafe(dir)).not.toBeNull();
    expect(hookDirSafe(join(dir, "missing"))).toContain("missing");
  });
});

describe("the hook docker proxy's socket", () => {
  const made: string[] = [];
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("answers a refused call 403 without reaching the daemon, and passes an allowed one through", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-proxy-"));
    made.push(dir);
    const seen: string[] = [];
    let received = 0;
    // a daemon that answers each request once its body has ended (a chunked body ends with an empty chunk)
    const daemon = Bun.listen<{ text: string }>({
      unix: join(dir, "docker.sock"),
      socket: {
        open(socket) { socket.data = { text: "" }; },
        data(socket, chunk) {
          socket.data.text += new TextDecoder().decode(chunk);
          const text = socket.data.text;
          const end = text.indexOf("\r\n\r\n");
          if (end < 0) return;
          const chunked = /transfer-encoding: chunked/i.test(text.slice(0, end));
          if (chunked && !text.endsWith("0\r\n\r\n")) return;
          seen.push(text.split("\r\n")[0]!);
          if (chunked) received = [...text.slice(end + 4).matchAll(/([0-9a-f]+)\r\n/g)].reduce((sum, match) => sum + parseInt(match[1]!, 16), 0);
          socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
          socket.end();
        },
      },
    });
    const proxy = serve({ listen: join(dir, "proxy.sock"), upstream: join(dir, "docker.sock"), hookDir: HOOK, log: () => {} });
    try {
      const ask = (method: string, path: string) => fetch(`http://docker${path}`, { method, unix: join(dir, "proxy.sock") } as RequestInit);
      const refused = await ask("POST", `/v1.52/containers/${OTHER}/exec`);
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { message: string }).message).toContain("is not allowed");
      // a body sent in pieces, the later ones while the daemon's connection opens, reaches the daemon whole
      const piece = "x".repeat(70000);
      const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 4; i++) controller.enqueue(new TextEncoder().encode(piece)); controller.close(); } });
      const built = await fetch(`http://docker/v1.52/build?dockerfile=${DOCKERFILE}&t=ovis-hook-test%3Aci&version=1`, { method: "POST", body: stream, unix: join(dir, "proxy.sock"), duplex: "half" } as RequestInit);
      expect(built.status).toBe(200);
      expect(received).toBe(4 * piece.length);
      const passed = await ask("GET", "/v1.52/version");
      expect([passed.status, await passed.text()]).toEqual([200, "OK"]);
      expect(seen).toEqual([`POST /v1.52/build?dockerfile=${DOCKERFILE}&t=ovis-hook-test%3Aci&version=1 HTTP/1.1`, "GET /v1.52/version HTTP/1.1"]);
    } finally {
      proxy.stop(true);
      daemon.stop(true);
    }
  });
});
