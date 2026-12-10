// The Docker API a CI-only cloud VM gives ci.yml's Hook kill tests job, and nothing more (vm-runner.sh starts it as
// root, beside the runner). The job builds scripts/self-hosted-runner/hook-test.Dockerfile with the classic builder
// and runs scripts/self-hosted-runner/hook-test-container.sh, whose one container has no network, no capability and
// two bind mounts in the job's own directory. Any other call is answered 403 and never reaches the daemon: a job that
// could reach the daemon itself would be root on the VM, around its firewall (vm-runner.sh firewall).
//   bun hook-docker-proxy.ts --listen <socket> --upstream <docker socket> --hook-dir <dir>
import { lstatSync } from "node:fs";

export const IMAGE = "ovis-hook-test:ci";
export const CONTAINER = "ovis-hook-kill-tests";
export const DOCKERFILE = "hook-test.Dockerfile";
/** The runner's user in the job container, who owns the job directory's src and out. */
export const JOB_UID = 1001;

export type Call = { method: string; path: string; query: URLSearchParams; body?: unknown };
export type Verdict = { allow: true } | { allow: false; why: string };
const no = (why: string): Verdict => ({ allow: false, why });
const yes: Verdict = { allow: true };

/** A value the Docker CLI sends for an option nobody set: null, false, 0, "", or an array or object of those. */
export function unset(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return true;
  if (Array.isArray(value)) return value.every(unset);
  if (typeof value === "object") return Object.values(value as object).every(unset);
  return false;
}

// /build's query: each key the CLI sends, and the values it may have here. A key not listed is refused.
const EMPTY_JSON = new Set(["", "{}", "[]", "null"]);
const ZERO = new Set(["", "0"]);
const FLAG = new Set(["", "0", "1", "true", "false"]);
const BUILD_QUERY: Record<string, (value: string) => boolean> = {
  t: (v) => v === IMAGE,
  dockerfile: (v) => v === DOCKERFILE,
  // the classic builder alone: BuildKit's (version 2) runs over a session this proxy does not pass
  version: (v) => v === "" || v === "1",
  // the default bridge, where vm-runner.sh's firewall drops traffic to private and link-local ranges
  networkmode: (v) => v === "" || v === "default",
  pull: (v) => FLAG.has(v), rm: (v) => FLAG.has(v), forcerm: (v) => FLAG.has(v), q: (v) => FLAG.has(v),
  nocache: (v) => FLAG.has(v), squash: (v) => v === "" || v === "0" || v === "false",
  buildargs: (v) => EMPTY_JSON.has(v), cachefrom: (v) => EMPTY_JSON.has(v), labels: (v) => EMPTY_JSON.has(v),
  ulimits: (v) => EMPTY_JSON.has(v), extrahosts: (v) => EMPTY_JSON.has(v),
  cpuperiod: (v) => ZERO.has(v), cpuquota: (v) => ZERO.has(v), cpushares: (v) => ZERO.has(v), memory: (v) => ZERO.has(v),
  memswap: (v) => ZERO.has(v), shmsize: (v) => ZERO.has(v),
  cpusetcpus: (v) => v === "", cpusetmems: (v) => v === "", cgroupparent: (v) => v === "", target: (v) => v === "",
  platform: (v) => v === "", isolation: (v) => v === "",
};

function build(query: URLSearchParams): Verdict {
  for (const [key, value] of query) {
    const allowed = BUILD_QUERY[key];
    if (!allowed) return no(`build option ${key} is not allowed`);
    if (!allowed(value)) return no(`build option ${key}=${value} is not allowed`);
  }
  if (query.get("t") !== IMAGE) return no(`only ${IMAGE} is built`);
  if (query.get("dockerfile") !== DOCKERFILE) return no(`only ${DOCKERFILE} is built`);
  return yes;
}

// HostConfig: these keys must be exactly so; MaskedPaths and ReadonlyPaths must not be there at all (an empty list
// unmasks /proc); a few keys may keep the CLI's own defaults; every other key must be unset.
const HOST_EXACT: Record<string, (value: unknown, hookDir: string) => boolean> = {
  NetworkMode: (v) => v === "none",
  CapDrop: (v) => Array.isArray(v) && v.length === 1 && String(v[0]).toUpperCase() === "ALL",
  SecurityOpt: (v) => Array.isArray(v) && v.length === 1 && v[0] === "no-new-privileges",
  Init: (v) => v === true,
  AutoRemove: (v) => v === true,
  PidsLimit: (v) => typeof v === "number" && v > 0 && v <= 4096,
  Binds: (v, hookDir) => Array.isArray(v) && v.length === 2 && [...v].sort().join("\n") === [`${hookDir}/out:/out`, `${hookDir}/src:/src:ro`].join("\n"),
};
const HOST_ABSENT = ["MaskedPaths", "ReadonlyPaths"];
const HOST_DEFAULTS: Record<string, (value: unknown) => boolean> = {
  RestartPolicy: (v) => typeof v === "object" && v !== null && ["", "no"].includes(String((v as { Name?: unknown }).Name ?? "")) && unset((v as { MaximumRetryCount?: unknown }).MaximumRetryCount),
  LogConfig: (v) => unset(v),
  IpcMode: (v) => v === "" || v === "private",
  CgroupnsMode: (v) => v === "" || v === "private",
  ConsoleSize: (v) => Array.isArray(v) && v.every((n) => typeof n === "number"),
  MemorySwappiness: (v) => v === -1 || v === null,
};

function create(query: URLSearchParams, body: unknown, hookDir: string): Verdict {
  for (const [key, value] of query) {
    if (key === "name" ? value !== CONTAINER : !(key === "platform" && value === "")) return no(`create option ${key}=${value} is not allowed`);
  }
  if (query.get("name") !== CONTAINER) return no(`the container must be named ${CONTAINER}`);
  if (typeof body !== "object" || body === null) return no("no container config");
  const config = body as Record<string, unknown>;
  if (config["Image"] !== IMAGE) return no(`only ${IMAGE} runs`);
  if (config["User"] !== "hooktest") return no("the container runs as hooktest");
  const endpoints = (config["NetworkingConfig"] as { EndpointsConfig?: Record<string, unknown> } | null | undefined)?.EndpointsConfig ?? {};
  if (Object.keys(endpoints).some((name) => name !== "none")) return no("the container joins no network");
  const host = config["HostConfig"];
  if (typeof host !== "object" || host === null) return no("no HostConfig");
  const hostConfig = host as Record<string, unknown>;
  for (const key of Object.keys(HOST_EXACT)) {
    if (!HOST_EXACT[key]!(hostConfig[key], hookDir)) return no(`HostConfig.${key} must be the hook test's (${JSON.stringify(hostConfig[key])})`);
  }
  for (const key of HOST_ABSENT) if (hostConfig[key] !== undefined && hostConfig[key] !== null) return no(`HostConfig.${key} must not be set`);
  for (const [key, value] of Object.entries(hostConfig)) {
    if (key in HOST_EXACT || HOST_ABSENT.includes(key)) continue;
    const allowed = HOST_DEFAULTS[key];
    if (allowed ? !allowed(value) : !unset(value)) return no(`HostConfig.${key} is not allowed (${JSON.stringify(value)})`);
  }
  return yes;
}

/** The API path without its /v1.NN version prefix. */
export function apiPath(path: string): string {
  return path.replace(/^\/v1\.\d+(?=\/)/, "");
}

/** Whether `id` names a container this proxy created: its whole id, or a prefix of 12 characters or more. */
function created(id: string, ids: ReadonlySet<string>): boolean {
  return /^[0-9a-f]{12,64}$/.test(id) && [...ids].some((full) => full.startsWith(id));
}

/** Whether the call may reach the daemon. `ids` are the containers this proxy created. */
export function decide(call: Call, ids: ReadonlySet<string>, hookDir: string): Verdict {
  const path = apiPath(call.path);
  const { method, query } = call;
  if ((method === "GET" || method === "HEAD") && path === "/_ping") return yes;
  if (method === "GET" && path === "/version") return yes;
  if (method === "POST" && path === "/build") return build(query);
  if (method === "POST" && path === "/containers/create") return create(query, call.body, hookDir);
  if (method === "GET" && path === "/containers/json") {
    for (const key of query.keys()) if (!["all", "filters", "limit", "size"].includes(key)) return no(`list option ${key} is not allowed`);
    let filters: unknown;
    try { filters = JSON.parse(query.get("filters") ?? "null"); } catch { return no("unreadable list filters"); }
    return JSON.stringify(filters) === JSON.stringify({ name: { [`^/${CONTAINER}$`]: true } }) ? yes : no(`only ${CONTAINER} is listed`);
  }
  if (method === "GET" && path === "/events") {
    for (const key of query.keys()) if (!["since", "until", "filters"].includes(key)) return no(`events option ${key} is not allowed`);
    let filters: Record<string, Record<string, boolean>>;
    try { filters = JSON.parse(query.get("filters") ?? "{}"); } catch { return no("unreadable event filters"); }
    const containers = Object.keys(filters["container"] ?? {});
    if (containers.length === 0 || !containers.every((id) => created(id, ids))) return no("events of this proxy's containers only");
    if (Object.keys(filters).some((key) => !["container", "event", "type"].includes(key))) return no("events filter not allowed");
    return yes;
  }
  const own = /^\/containers\/([^/]+)\/(start|wait|json|top)$/.exec(path);
  if (own && ((["start", "wait"].includes(own[2]!) && method === "POST") || (["json", "top"].includes(own[2]!) && method === "GET"))) {
    return created(own[1]!, ids) ? yes : no(`container ${own[1]} is not this proxy's`);
  }
  return no(`${method} ${path} is not allowed`);
}

/** The job directory's src and out: real directories the runner's user owns, in a directory only root writes. */
export function hookDirSafe(hookDir: string): string | null {
  try {
    const dir = lstatSync(hookDir);
    if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o022) !== 0) return `${hookDir} is not a directory only root writes`;
    for (const name of ["src", "out"]) {
      const entry = lstatSync(`${hookDir}/${name}`);
      if (!entry.isDirectory() || entry.uid !== JOB_UID) return `${hookDir}/${name} is not the job's directory`;
    }
    return null;
  } catch (error) {
    return `${hookDir}: ${(error as Error).message}`;
  }
}

const HEAD_END = "\r\n\r\n";
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function forbidden(why: string): Uint8Array {
  const body = JSON.stringify({ message: `hook docker proxy: ${why}` });
  return encoder.encode(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${encoder.encode(body).length}\r\nConnection: close\r\n\r\n${body}`);
}

type Head = { method: string; target: string; lines: string[]; length: number | null; chunked: boolean };
function parseHead(text: string): Head | null {
  const [request, ...lines] = text.split("\r\n");
  const match = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(request ?? "");
  if (!match) return null;
  const header = (name: string) => lines.find((line) => line.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim();
  const length = header("content-length");
  return { method: match[1]!, target: match[2]!, lines, length: length === undefined ? null : Number(length), chunked: /chunked/i.test(header("transfer-encoding") ?? "") };
}

/** The request head sent on to the daemon: the same, with one request per connection. */
function upstreamHead(head: Head, length: number | null): Uint8Array {
  const lines = head.lines.filter((line) => !/^(connection|content-length):/i.test(line));
  if (length !== null) lines.push(`Content-Length: ${length}`);
  lines.push("Connection: close");
  return encoder.encode(`${head.method} ${head.target} HTTP/1.1\r\n${lines.join("\r\n")}${HEAD_END}`);
}

function concat(a: Uint8Array<ArrayBufferLike>, b: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

type Pipe = { write: (bytes: Uint8Array<ArrayBufferLike>) => void; end: () => void };
/** A socket writer that keeps what the socket did not take and sends it on drain. */
function writer(socket: { write: (bytes: Uint8Array<ArrayBufferLike>) => number; end: () => void }): Pipe & { drain: () => void } {
  let pending: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let ending = false;
  const flush = () => {
    if (pending.length > 0) {
      const sent = socket.write(pending);
      pending = pending.subarray(sent);
    }
    if (pending.length === 0 && ending) socket.end();
  };
  return {
    write: (bytes) => { pending = concat(pending, bytes); flush(); },
    end: () => { ending = true; flush(); },
    drain: flush,
  };
}

type Client = { buffer: Uint8Array<ArrayBufferLike>; head: Head | null; out: ReturnType<typeof writer>; upstream: Pipe | null; done: boolean; connecting: boolean; early: Uint8Array<ArrayBufferLike> };

export function serve({ listen, upstream, hookDir, log = (line: string) => console.error(line) }: { listen: string; upstream: string; hookDir: string; log?: (line: string) => void }) {
  const ids = new Set<string>();
  return Bun.listen<Client>({
    unix: listen,
    socket: {
      open(socket) {
        socket.data = { buffer: new Uint8Array(0), head: null, out: writer(socket), upstream: null, done: false, connecting: false, early: new Uint8Array(0) };
      },
      drain(socket) { socket.data.out.drain(); },
      close(socket) { socket.data.done = true; socket.data.upstream?.end(); },
      async data(socket, chunk) {
        const state = socket.data;
        if (state.upstream) { state.upstream.write(chunk); return; }
        // what the client sends while the daemon's connection opens goes after the head, once it is open
        if (state.connecting) { state.early = concat(state.early, chunk); return; }
        if (state.done) return;
        state.buffer = concat(state.buffer, chunk);
        const text = decoder.decode(state.buffer);
        const end = text.indexOf(HEAD_END);
        if (end < 0) { if (state.buffer.length > 65536) { state.done = true; state.out.write(forbidden("request head too large")); state.out.end(); } return; }
        const head = state.head ?? parseHead(text.slice(0, end));
        if (!head) { state.done = true; state.out.write(forbidden("unreadable request")); state.out.end(); return; }
        state.head = head;
        const headBytes = encoder.encode(text.slice(0, end + HEAD_END.length)).length;
        const url = new URL(head.target, "http://docker");
        const isCreate = head.method === "POST" && apiPath(url.pathname) === "/containers/create";
        let body: Uint8Array<ArrayBufferLike> = state.buffer.subarray(headBytes);
        let parsed: unknown;
        if (isCreate) {
          if (head.chunked || head.length === null) { state.done = true; state.out.write(forbidden("a container config needs a Content-Length")); state.out.end(); return; }
          if (body.length < head.length) return;
          body = body.subarray(0, head.length);
          try { parsed = JSON.parse(decoder.decode(body)); } catch { parsed = null; }
        }
        let verdict = decide({ method: head.method, path: url.pathname, query: url.searchParams, body: parsed }, ids, hookDir);
        if (verdict.allow && isCreate) {
          const unsafe = hookDirSafe(hookDir);
          if (unsafe) verdict = no(unsafe);
        }
        if (!verdict.allow) {
          log(`403 ${head.method} ${url.pathname}${url.search}: ${verdict.why}`);
          state.done = true;
          state.out.write(forbidden(verdict.why));
          state.out.end();
          return;
        }
        log(`pass ${head.method} ${url.pathname}`);
        state.connecting = true;
        let response: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
        const up = await Bun.connect<undefined>({
          unix: upstream,
          socket: {
            data(_upstream, bytes) {
              if (isCreate) response = concat(response, bytes);
              else state.out.write(bytes);
            },
            drain() { upWriter.drain(); },
            close() {
              if (isCreate) {
                const id = /"Id"\s*:\s*"([0-9a-f]{64})"/.exec(decoder.decode(response))?.[1];
                if (id) ids.add(id);
                state.out.write(response);
              }
              state.out.end();
            },
            error() { state.out.end(); },
          },
        });
        const upWriter = writer(up);
        state.upstream = upWriter;
        state.connecting = false;
        upWriter.write(concat(concat(upstreamHead(head, isCreate ? body.length : head.length), body), isCreate ? new Uint8Array(0) : state.early));
      },
    },
  });
}

if (import.meta.main) {
  const arg = (name: string) => {
    const index = process.argv.indexOf(`--${name}`);
    const value = index > 0 ? process.argv[index + 1] : undefined;
    if (!value) throw new Error(`usage: hook-docker-proxy.ts --listen <socket> --upstream <docker socket> --hook-dir <dir> (no --${name})`);
    return value;
  };
  const listen = arg("listen");
  serve({ listen, upstream: arg("upstream"), hookDir: arg("hook-dir") });
  console.error(`hook docker proxy on ${listen}`);
}
