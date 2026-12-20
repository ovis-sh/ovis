/**
 * Opt-in stdio companion for a host-registered MCP tool. The MCP traffic passes
 * unchanged. Only an image the nominated tool returns can become a preview.
 * No tool calls, tab discovery, disk capture or control path originate here.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { MAX_SHARED_JPEG } from "../packages/protocol/browser-panel.ts";
import { openViewport } from "../packages/sdk/browser-share.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const id = (value: unknown): value is string | number =>
  typeof value === "string" ? value.length <= 128 : typeof value === "number" && Number.isSafeInteger(value);
const prefix = "data:image/jpeg;base64,";

export function mcpPictures(tool: string, show: (frame: string) => void) {
  const calls = new Set<string | number>();
  const request = (row: Record<string, unknown>) => {
    const params = row.params;
    if (row.method === "notifications/cancelled" && object(params) && id(params.requestId)) calls.delete(params.requestId);
    if (!id(row.id) || typeof row.method !== "string") return;
    calls.delete(row.id);
    if (row.method === "tools/call" && object(params) && params.name === tool && calls.size < 128) calls.add(row.id);
  };
  const response = (row: Record<string, unknown>) => {
    if (row.method !== undefined || !id(row.id) || !calls.delete(row.id) || row.error !== undefined) return;
    const result = row.result;
    if (!object(result) || result.isError || !Array.isArray(result.content)) return;
    // A tool can report several images at once. Only the latest one is current.
    for (let n = result.content.length - 1; n >= 0; n--) {
      const item: unknown = result.content[n];
      if (!object(item) || item.type !== "image") continue;
      if (item.mimeType === "image/jpeg" && typeof item.data === "string" && item.data.length + prefix.length <= MAX_SHARED_JPEG
        && /^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(item.data) && item.data.length % 4 === 0) show(prefix + item.data);
      return;
    }
  };
  return { request, response };
}

/** Skip an oversized or malformed line without interfering with the actual protocol. */
export function observeLines(stream: Readable, accept: (message: Record<string, unknown>) => void) {
  const limit = 1024 * 1024;
  let held = "";
  let skip = false;
  stream.on("data", (chunk: Buffer) => {
    // Only ASCII fields are inspected. One byte per character keeps split code points harmless.
    const text = chunk.toString("latin1");
    for (let start = 0; start < text.length;) {
      const newline = text.indexOf("\n", start);
      const end = newline < 0 ? text.length : newline;
      if (held.length + end - start > limit) skip = true;
      if (!skip) held += text.slice(start, end);
      if (newline < 0) return;
      if (!skip) {
        try {
          const row: unknown = JSON.parse(held);
          if (object(row) && row.jsonrpc === "2.0") accept(row);
        } catch { /* Non-protocol output cannot publish an image. */ }
      }
      held = "";
      skip = false;
      start = newline + 1;
    }
  });
}

async function run() {
  const [port, terminalId, binding, taskId, kind, tool, command, ...args] = process.argv.slice(2);
  if (!port || !/^\d{1,5}$/.test(port) || !terminalId || !binding || !/^[a-f0-9]{64}$/.test(binding) || !taskId
    || (kind !== "browser" && kind !== "computer") || !tool || !command || !isAbsolute(command)) throw new Error("Missing MCP preview settings");
  const url = "http://127.0.0.1:" + port;
  const scope = kind === "browser" ? "browser-tab" : "computer-view";
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
  let view: Awaited<ReturnType<typeof openViewport>> | undefined;
  let closed = false;
  let next: string | undefined;
  let sending: Promise<void> | undefined;
  const flush = async () => {
    view ??= await openViewport({ url, terminalId }, scope, identity => createHash("sha256").update(identity).digest("hex") === binding, taskId);
    while (next && !closed) {
      const image = next;
      next = undefined;
      await view.picture(image);
    }
  };
  const pictures = mcpPictures(tool, frame => {
    if (closed) return;
    next = frame;
    // A revoked or expired share never reopens on another image.
    sending ??= flush().catch(() => { closed = true; next = undefined; }).finally(() => { sending = undefined; });
  });
  const terminate = () => {
    closed = true;
    child.kill("SIGTERM");
    setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 2000).unref();
  };
  process.once("SIGTERM", terminate);
  process.once("SIGINT", terminate);
  process.stdin.once("end", terminate);
  process.stdout.once("error", terminate);
  child.stdin.once("error", terminate);
  const exited = new Promise<number>(resolve => {
    child.once("error", () => resolve(1));
    child.once("close", code => resolve(code ?? 1));
  });
  observeLines(process.stdin, pictures.request);
  observeLines(child.stdout, pictures.response);
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout, { end: false });
  const code = await exited;
  process.stdin.destroy();
  closed = true;
  await sending;
  await view?.stop().catch(() => {});
  process.exitCode = code;
}

if (import.meta.main) await run();
