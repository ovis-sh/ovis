/**
 * The remote action log (docs/remote-audit.md): one JSON line, in this PC's state folder, for each action another party
 * takes on this PC: a device (a phone, a browser on another machine, a relay viewer), another PC's Ovis, and an MCP or
 * SDK client. The owner at this PC's own screen is not logged; a program on this PC is logged once it names itself
 * (`x-ovis-client`, which the Ovis SDK, `ovis sdk` and `ovis mcp` send).
 *
 * A line holds when, who, what, the target and the outcome. Never the text typed, pasted or sent to an agent, a file's
 * contents, environment, tokens or a page's contents: a target keeps only named ids, paths and a command's first word.
 * The file is the owner's alone (0600 in the 0700 state folder), rotated at FILE_BYTES with FILES kept, and is never
 * sent anywhere. A write that fails never changes an answer: its error is kept beside the file for `ovis audit`.
 */
import { closeSync, constants, existsSync, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Json, Link } from "../../../../packages/fap-link/link.ts";
import type { ClientMessage } from "../../../../packages/protocol/protocol.ts";
import { RETRY } from "../fap/ops.ts";
import type { Access } from "./access.ts";

export const AUDIT_FILE = "remote-actions.jsonl";
const ERROR_FILE = "remote-actions.error.json";
const FILE_BYTES = 1024 * 1024;
const FILES = 3;
/** a connection that keeps typing into one pane is one line per pause this long */
const TYPING_GAP_MS = 60_000;
const BODY_BYTES = 64 * 1024;

export type AuditWho =
  | { readonly via: "relay" | "device"; readonly device: string; readonly label: string; readonly pc?: true }
  | { readonly via: "tailscale"; readonly login: string; readonly node?: string }
  | { readonly via: "portal"; readonly user: string }
  | { readonly via: "token" | "open"; readonly address?: string }
  /** the connection server of another PC that manages this one (its bridge token or channel) */
  | { readonly via: "bridge" }
  /** a program on this PC that named itself */
  | { readonly via: "local" };

/** Who a request or a connection is; null for the owner at this PC's own screen, and for nobody signed in. */
export interface AuditActor {
  readonly who: AuditWho;
  /** the program's own name for itself (`x-ovis-client`): `mcp:<client>`, `ovis-sdk`, or what an SDK caller set */
  readonly client?: string;
  /** the MCP or SDK tool it was running (`x-ovis-tool`) */
  readonly tool?: string;
}

export interface AuditEntry extends AuditActor {
  readonly what: string;
  readonly target?: Readonly<Record<string, string>>;
  readonly outcome: "ok" | "refused" | "failed";
  readonly status?: number;
}

const NAME = /^[A-Za-z0-9._:/@+-]{1,64}$/;
const named = (value: string | null): string | undefined => value !== null && NAME.test(value) ? value : undefined;

export function auditActor(facts: {
  readonly access: Access;
  readonly ownWindow: boolean;
  /** the request carries another PC's bridge token, or came through its protected channel */
  readonly bridge: boolean;
  /** a relay row this PC vouched for as one of the owner's PCs */
  readonly vouchedPeer: boolean;
  readonly address: string | null;
  readonly node: string | null;
  readonly headers: Headers;
}): AuditActor | null {
  const client = named(facts.headers.get("x-ovis-client"));
  const tool = named(facts.headers.get("x-ovis-tool"));
  const labels = { ...(client === undefined ? {} : { client }), ...(tool === undefined ? {} : { tool }) };
  if (facts.bridge) return { who: { via: "bridge" }, ...labels };
  const { access } = facts;
  if (access.level !== "full") return null;
  if (facts.ownWindow) return client === undefined ? null : { who: { via: "local" }, ...labels };
  const address = facts.address === null ? {} : { address: facts.address };
  switch (access.via) {
    case "relay":
    case "device":
      return access.device === undefined ? { who: { via: "token", ...address }, ...labels }
        : { who: { via: access.via, device: access.device.id, label: access.device.label, ...(facts.vouchedPeer ? { pc: true as const } : {}) }, ...labels };
    case "tailscale": return { who: { via: "tailscale", login: access.login ?? "", ...(facts.node === null ? {} : { node: facts.node }) }, ...labels };
    case "portal": return { who: { via: "portal", user: access.portal?.user ?? "" }, ...labels };
    case "local":
    case "token":
    case "open":
      return { who: { via: access.via === "open" ? "open" : "token", ...address }, ...labels };
  }
}

/** `text` without its control characters, so a value never breaks a line or a terminal that shows it. */
const printable = (text: string): string => Array.from(text).filter((char) => { const code = char.codePointAt(0)!; return code >= 0x20 && code !== 0x7f; }).join("");

/** A command as the log keeps it: its first word, without the folder it was run from. */
export function firstWord(command: string): string | undefined {
  const word = command.trim().split(/\s+/, 1)[0] ?? "";
  const bare = word.startsWith("/") && !word.slice(1).includes("/") ? word : word.split(/[\\/]/).pop() ?? "";
  return bare === "" ? undefined : printable(bare).slice(0, 64);
}

/** The body and query fields a line names its target by; nothing else of a request is read. */
const TARGET_FIELDS: Readonly<Record<string, string>> = {
  pane_id: "pane", target_pane_id: "to_pane", tab_id: "tab", workspace_id: "workspace", path: "path", cwd: "cwd",
  machine_id: "pc", plugin_id: "plugin", action_id: "action", thread: "thread",
};

function targetOf(fields: Record<string, unknown>, into: Record<string, string>): void {
  for (const [field, key] of Object.entries(TARGET_FIELDS)) {
    const value = fields[field];
    if (typeof value === "string" && value.trim() !== "" && into[key] === undefined) {
      into[key] = printable(value).slice(0, key === "path" || key === "cwd" ? 1024 : 256);
    }
  }
  const agent = fields["agent"];
  const command = typeof fields["command"] === "string" ? fields["command"]
    : typeof agent === "object" && agent !== null && typeof (agent as { kind?: unknown }).kind === "string" ? (agent as { kind: string }).kind : undefined;
  const word = command === undefined ? undefined : firstWord(command);
  if (word !== undefined) into["command"] = word;
}

/** Requests that change nothing but the asking client's own bookkeeping, or only where a pane's view is scrolled to. */
const QUIET = new Set(["/api/telemetry", "/api/connection-diagnostics", "/api/seen", "/api/devices/joins/seen", "/api/usage/peer", "/api/usage/statusline", "/api/pane/scroll"]);
/** Reads of a file's or a change's contents, logged like an action. */
const READS = new Set(["/api/fs/file", "/api/fs/text", "/api/workspace/diff/file", "/api/workspace/git/show", "/ws", "/ws/fap"]);
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BROWSER_PANEL = /^\/api\/browser-panels\/([^/]+)/;

/** The frames of a connection that act on a pane; the typing ones are logged once per pause. */
const TYPING = new Set(["input", "keys", "insert"]);
const FRAMES = new Set([...TYPING, "submit", "secret", "take-over", "pending-action"]);

export interface AuditStatus {
  readonly path: string;
  /** the files kept, the current one with its rotations */
  readonly files: number;
  readonly bytes: number;
  readonly limit_bytes: number;
  readonly last_write_at: string | null;
  readonly last_error: { readonly code: string; readonly at: string } | null;
}

export function auditStatus(stateDir: string, limits: { fileBytes?: number; files?: number } = {}): AuditStatus {
  const path = join(stateDir, AUDIT_FILE);
  let files = 0;
  let bytes = 0;
  for (let index = 0; index < (limits.files ?? FILES); index++) {
    try {
      bytes += statSync(index === 0 ? path : `${path}.${index}`).size;
      files += 1;
    } catch { /* not written yet, or rotated away */ }
  }
  let lastWrite: string | null = null;
  try { lastWrite = statSync(path).mtime.toISOString(); } catch { /* none yet */ }
  let lastError: AuditStatus["last_error"] = null;
  try {
    const error = JSON.parse(readFileSync(join(stateDir, ERROR_FILE), "utf8")) as { code?: unknown; at?: unknown };
    if (typeof error.code === "string" && typeof error.at === "string") lastError = { code: error.code, at: error.at };
  } catch { /* no write has failed */ }
  return { path, files, bytes, limit_bytes: (limits.fileBytes ?? FILE_BYTES) * (limits.files ?? FILES), last_write_at: lastWrite, last_error: lastError };
}

/** The last `count` lines, oldest first, across the rotation. */
export function auditTail(stateDir: string, count: number, files = FILES): string[] {
  const path = join(stateDir, AUDIT_FILE);
  const kept: string[] = [];
  for (let index = 0; index < files && kept.length < count; index++) {
    let text: string;
    try { text = readFileSync(index === 0 ? path : `${path}.${index}`, "utf8"); } catch { continue; }
    kept.unshift(...text.split("\n").filter((line) => line !== "").slice(-(count - kept.length)));
  }
  return kept;
}

const errorCode = (error: unknown): string => typeof error === "object" && error !== null && "code" in error
  && typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : "UNKNOWN";

export class AuditLog {
  readonly path: string;
  private fd: number | undefined;
  private readonly fileBytes: number;
  private readonly files: number;
  private readonly now: () => number;

  constructor(private readonly stateDir: string, options: { fileBytes?: number; files?: number; now?: () => number } = {}) {
    this.path = join(stateDir, AUDIT_FILE);
    this.fileBytes = options.fileBytes ?? FILE_BYTES;
    this.files = options.files ?? FILES;
    this.now = options.now ?? Date.now;
  }

  status(): AuditStatus {
    return auditStatus(this.stateDir, { fileBytes: this.fileBytes, files: this.files });
  }

  write(entry: AuditEntry): void {
    const at = new Date(this.now()).toISOString();
    const bytes = Buffer.from(`${JSON.stringify({ at, ...entry })}\n`);
    try {
      this.fd ??= this.open();
      if (fstatSync(this.fd).size + bytes.length > this.fileBytes) this.rotate();
      let written = 0;
      while (written < bytes.length) written += writeSync(this.fd, bytes, written);
    } catch (error) {
      this.close();
      try {
        writeFileSync(join(this.stateDir, ERROR_FILE), JSON.stringify({ code: errorCode(error), at }), { mode: 0o600 });
      } catch { /* the folder itself cannot be written: nothing more to keep */ }
    }
  }

  close(): void {
    const fd = this.fd;
    this.fd = undefined;
    if (fd !== undefined) try { closeSync(fd); } catch { /* already gone */ }
  }

  private open(): number {
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    const fd = openSync(this.path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      if (!fstatSync(fd).isFile()) throw Object.assign(new Error("not a regular file"), { code: "NOT_REGULAR_FILE" });
      fchmodSync(fd, 0o600);
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    return fd;
  }

  private rotate(): void {
    this.close();
    const oldest = `${this.path}.${this.files - 1}`;
    if (existsSync(oldest)) rmSync(oldest, { force: true });
    for (let index = this.files - 2; index >= 0; index--) {
      const from = index === 0 ? this.path : `${this.path}.${index}`;
      if (existsSync(from)) renameSync(from, `${this.path}.${index + 1}`);
    }
    this.fd = this.open();
  }

  /**
   * The line an admitted HTTP request leaves once answered (`end`), or null when it leaves none: the owner's own, a read
   * of no file, the client's own bookkeeping. A JSON body is read from a copy after the route has answered, for its
   * target fields alone.
   */
  beginRequest(actor: AuditActor | null, request: Request, url: URL): { end(route: string, status: number): Promise<void> } | null {
    if (actor === null || QUIET.has(url.pathname)) return null;
    const { method } = request;
    if (!MUTATING.has(method) && !READS.has(url.pathname)) return null;
    const type = request.headers.get("content-type") ?? "";
    const length = Number(request.headers.get("content-length") ?? "0");
    const copy = MUTATING.has(method) && request.body !== null && length <= BODY_BYTES && (type === "" || /json|text\/plain/i.test(type)) ? request.clone() : null;
    return {
      end: async (route, status) => {
        const target: Record<string, string> = {};
        targetOf(Object.fromEntries(url.searchParams), target);
        const panel = BROWSER_PANEL.exec(url.pathname)?.[1];
        if (panel !== undefined) target["browser"] = decodeURIComponent(panel).slice(0, 256);
        if (copy !== null) {
          try {
            const text = await copy.text();
            const body: unknown = text.length <= BODY_BYTES ? JSON.parse(text) : null;
            if (typeof body === "object" && body !== null && !Array.isArray(body)) targetOf(body as Record<string, unknown>, target);
          } catch { /* not a JSON object: the line names no target from it */ }
        }
        this.write({
          ...actor, what: `${method} ${route}`, ...(Object.keys(target).length === 0 ? {} : { target }),
          outcome: status < 400 ? "ok" : status < 500 ? "refused" : "failed", status,
        });
      },
    };
  }

  /** What a connection of `actor` records of each frame it handled (`failed`: its handler threw). */
  frames(actor: AuditActor): FrameRecorder {
    const typedAt = new Map<string, number>();
    return (message, failed) => {
      const { type } = message;
      if (typeof type !== "string" || !FRAMES.has(type)) return;
      const target: Record<string, string> = {};
      targetOf(message as unknown as Record<string, unknown>, target);
      if (TYPING.has(type)) {
        const pane = target["pane"] ?? "";
        const last = typedAt.get(pane);
        const now = this.now();
        typedAt.set(pane, now);
        if (last !== undefined && now - last < TYPING_GAP_MS) return;
      }
      if (message.type === "submit" && typeof message.text === "string" && message.text.trimStart().startsWith("/")) {
        const word = firstWord(message.text);
        if (word !== undefined) target["command"] = word;
      }
      this.write({ ...actor, what: `ws ${type}`, ...(Object.keys(target).length === 0 ? {} : { target }), outcome: failed ? "failed" : "ok" });
    };
  }
}

type FrameRecorder = (message: ClientMessage, failed: boolean) => void;
/** The recorder of each terminal connection another party opened, by the data object its upgrade passed. */
const connectionRecorders = new WeakMap<object, FrameRecorder>();

/** `data`, a connection's upgrade data, recorded by `log` as `actor`'s; the owner's own (null) records nothing. */
export function auditConnection<D extends object>(data: D, log: AuditLog, actor: AuditActor | null): D {
  if (actor !== null) connectionRecorders.set(data, log.frames(actor));
  return data;
}

/** What records the frames of the connection whose data this is (core/socket.ts), if another party opened it. */
export const connectionAudit = (data: object): FrameRecorder | undefined => connectionRecorders.get(data);

/** `link` as an agent-link socket of `actor` uses it: each write op it calls is logged by its op and thread. */
export function auditedLink(link: Link, log: AuditLog, actor: AuditActor): Link {
  return {
    hello: () => link.hello(),
    subscribe: (params) => link.subscribe(params),
    close: () => link.close(),
    async call(op: string, params: Json, limits?: Parameters<Link["call"]>[2]) {
      const result = await link.call(op, params, limits);
      if (RETRY[op] !== "read") {
        const target: Record<string, string> = {};
        if (typeof params === "object" && params !== null && !Array.isArray(params)) {
          const fields = params as Record<string, unknown>;
          targetOf(fields, target);
          const harness = typeof fields["harness"] === "string" ? firstWord(fields["harness"]) : undefined;
          if (harness !== undefined) target["command"] = harness;
        }
        log.write({ ...actor, what: `fap ${op}`, ...(Object.keys(target).length === 0 ? {} : { target }), outcome: result.kind === "ok" ? "ok" : "failed" });
      }
      return result;
    },
  };
}
