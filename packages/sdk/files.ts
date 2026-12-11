import type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
import type { FileInfo } from "../protocol/files.ts";
import type {
  RepoBranchComparison,
  RepoDiffFileList,
  RepoDiffFilePatch,
  RepoDiffScope,
} from "../protocol/repo-diff.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, machinePath, requestJson, sendJson, transportFetch } from "./transport.ts";

export const DEFAULT_MAX_FILE_READ_BYTES = 4 * 1024 * 1024;

export type FileScopeKind = "file" | "directory" | "repo_relative";

export interface FileScopeRequest {
  readonly rawPath: string;
  readonly allowedRoots: readonly string[];
  readonly kind: FileScopeKind;
  readonly baseDir?: string | undefined;
}

export type FileScopeResolver = (request: FileScopeRequest) => string;

export interface SensitivePathCheckOptions {
  readonly deniedRoots?: readonly string[] | undefined;
  readonly homeDir?: string | undefined;
}

const SENSITIVE_DIR_SEGMENTS = new Set([".ssh", ".aws", ".gnupg"]);
const SENSITIVE_EXACT_BASENAMES = new Set([
  "devices.json",
  "token",
  "tokens.json",
  ".credentials",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

/** Normalizes slashes to `/` and removes trailing slashes (preserving `/` and `C:/`). */
export function normalizeSlashPath(rawPath: string): string {
  const slashed = rawPath.replaceAll("\\", "/");
  if (slashed === "/") return "/";
  if (/^[A-Za-z]:\/+$/.test(slashed)) return `${slashed.slice(0, 2)}/`;
  return slashed.replace(/\/+$/, "");
}

/** Returns true iff any `/`- or `\`-delimited path segment is `..`. */
export function hasTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]/).some((segment) => segment === "..");
}

/** Returns true iff `candidatePath` equals `rootPath` or lies strictly underneath `rootPath/`. */
export function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const candidate = normalizeSlashPath(candidatePath);
  const root = normalizeSlashPath(rootPath);
  if (candidate === root) return true;
  if (root === "/") return candidate.startsWith("/");
  if (root.endsWith("/")) return candidate.startsWith(root);
  return candidate.startsWith(`${root}/`);
}

function isOvisStateSegmentName(segmentLower: string): boolean {
  return segmentLower === "ovis" || segmentLower.startsWith("ovis-") || segmentLower.startsWith("ovis_") || segmentLower.startsWith("ovis.");
}

function isSensitiveBasename(basenameLower: string): boolean {
  if (SENSITIVE_EXACT_BASENAMES.has(basenameLower)) return true;
  if (basenameLower.startsWith(".env")) return true;
  if (basenameLower.startsWith(".credentials.")) return true;
  if (basenameLower.startsWith("token.")) return true;
  if (basenameLower.endsWith(".token")) return true;
  if (basenameLower.endsWith(".key") || basenameLower.endsWith(".pem")) return true;
  return false;
}

/**
 * Unconditionally denies Ovis state folders and well-known credential/secret files
 * even when they reside inside an explicitly allowed workspace root.
 */
export function isSensitiveFilePath(rawPath: string, options?: SensitivePathCheckOptions): boolean {
  if (rawPath.includes("\0")) return true;
  const normalized = normalizeSlashPath(rawPath);

  if (options?.deniedRoots !== undefined) {
    for (const root of options.deniedRoots) {
      if (root.trim().length > 0 && isPathWithinRoot(normalized, root)) {
        return true;
      }
    }
  }

  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  const lowerSegments = segments.map((segment) => segment.toLowerCase());

  for (let i = 0; i < lowerSegments.length; i += 1) {
    const seg = lowerSegments[i]!;
    const next = lowerSegments[i + 1];
    const next2 = lowerSegments[i + 2];

    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true;
    if (seg === ".ovis" || seg.startsWith(".ovis-") || seg.startsWith(".ovis_") || seg.startsWith(".ovis.")) {
      return true;
    }
    if (seg === ".config" && next !== undefined && isOvisStateSegmentName(next)) return true;
    if (seg === ".local" && next === "state" && next2 !== undefined && isOvisStateSegmentName(next2)) return true;
    if (seg === "library" && next === "application support" && next2 !== undefined && isOvisStateSegmentName(next2)) {
      return true;
    }
    if (seg === "appdata" && (next === "roaming" || next === "local") && next2 !== undefined && isOvisStateSegmentName(next2)) {
      return true;
    }
    if (seg === ".claude" && next !== undefined && next.startsWith(".credentials")) return true;
    if (seg === ".codex" && next === "auth.json") return true;
  }

  if (options?.homeDir !== undefined && options.homeDir.trim().length > 0) {
    const home = normalizeSlashPath(options.homeDir);
    if (isPathWithinRoot(normalized, home)) {
      const rel = normalized === home ? "" : normalized.slice(home.endsWith("/") ? home.length : home.length + 1);
      const relLower = rel.toLowerCase().split("/").filter((s) => s.length > 0);
      const first = relLower[0];
      const second = relLower[1];
      const third = relLower[2];
      if (first !== undefined && first.startsWith(".ovis")) return true;
      if (first === ".config" && second !== undefined && second.startsWith("ovis")) return true;
      if (first === ".local" && second === "state" && third !== undefined && third.startsWith("ovis")) return true;
      if (first === ".ssh" || first === ".aws" || first === ".gnupg") return true;
      if (first === ".claude" && second !== undefined && second.startsWith(".credentials")) return true;
      if (first === ".codex" && second === "auth.json") return true;
    }
  }

  const last = lowerSegments[lowerSegments.length - 1];
  if (last !== undefined && isSensitiveBasename(last)) return true;

  return false;
}

/** Throws a forbidden `OvisError` if `rawPath` targets an Ovis state folder or sensitive credential file. */
export function assertNotSensitivePath(rawPath: string, options?: SensitivePathCheckOptions): void {
  if (isSensitiveFilePath(rawPath, options)) {
    throw new OvisError({
      kind: "forbidden",
      code: "sensitive_path_denied",
      message: "Access to Ovis state and credential paths is unconditionally denied.",
    });
  }
}

export interface FileReadOptions {
  readonly path: string;
  readonly paneId?: string | undefined;
  readonly download?: boolean | undefined;
  readonly render?: boolean | undefined;
  readonly maxBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileReadResult {
  readonly path: string;
  readonly contentType: string;
  readonly size: number;
  readonly bytes: Uint8Array;
  text(): string;
}

export interface FileStatOptions {
  readonly path: string;
  readonly paneId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileDiffListOptions {
  readonly paneId?: string | undefined;
  readonly directory?: string | undefined;
  readonly scope?: RepoDiffScope | undefined;
  readonly base?: string | undefined;
  readonly head?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileDiffPatchOptions extends FileDiffListOptions {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status?: string | undefined;
  readonly comparison?: RepoBranchComparison | undefined;
  readonly contextLines?: number | undefined;
}

export type FileDiffOptions = FileDiffListOptions | FileDiffPatchOptions;

export interface SearchConversationOptions {
  readonly paneId: string;
  readonly query: string;
  readonly before?: string | undefined;
  readonly historyId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface UploadImageOptions {
  readonly paneId: string;
  readonly contentType: string;
  readonly dataBase64?: string | undefined;
  readonly data?: Uint8Array | undefined;
  readonly name?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface UploadImageResult {
  readonly ok: true;
  readonly path: string;
}

export interface FilesApi {
  read(options: FileReadOptions): Promise<FileReadResult>;
  stat(options: FileStatOptions): Promise<FileInfo>;
  diff(options: FileDiffPatchOptions): Promise<RepoDiffFilePatch>;
  diff(options?: FileDiffListOptions): Promise<RepoDiffFileList>;
  diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch>;
  searchConversation(options: SearchConversationOptions): Promise<ConversationSearchResponse>;
  uploadImage(options: UploadImageOptions): Promise<UploadImageResult>;
}

const READ_KEYS = ["path", "paneId", "download", "render", "maxBytes", "signal"] as const;
const STAT_KEYS = ["path", "paneId", "signal"] as const;
const DIFF_KEYS = [
  "paneId",
  "directory",
  "scope",
  "base",
  "head",
  "path",
  "oldPath",
  "status",
  "comparison",
  "contextLines",
  "signal",
] as const;
const SEARCH_KEYS = ["paneId", "query", "before", "historyId", "signal"] as const;
const UPLOAD_KEYS = ["paneId", "contentType", "dataBase64", "data", "name", "signal"] as const;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Portable Uint8Array -> base64 encoder with zero Node or Bun runtime dependencies. */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >>> 18) & 0x3f]!;
    out += BASE64_ALPHABET[(triplet >>> 12) & 0x3f]!;
    out += has1 ? BASE64_ALPHABET[(triplet >>> 6) & 0x3f]! : "=";
    out += has2 ? BASE64_ALPHABET[triplet & 0x3f]! : "=";
  }
  return out;
}

function requireNonEmpty(value: string, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return value;
}

function fileTooLargeError(maxBytes: number): OvisError {
  return new OvisError({
    kind: "usage",
    code: "file_too_large",
    message: `File exceeds maximum read limit of ${maxBytes} bytes.`,
    details: { maxBytes },
  });
}

async function readResponseBytesBounded(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel failure
      }
      throw fileTooLargeError(maxBytes);
    }
  }

  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw fileTooLargeError(maxBytes);
    }
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      const chunk = step.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel failure
        }
        throw fileTooLargeError(maxBytes);
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/** Creates the HTTP-backed `FilesApi` for a local or machine-scoped client. */
export function createFilesApi(transport: OvisTransport, machineId?: string): FilesApi {
  const pathOf = (path: string) => machinePath(path, machineId);

  async function diff(options: FileDiffPatchOptions): Promise<RepoDiffFilePatch>;
  async function diff(options?: FileDiffListOptions): Promise<RepoDiffFileList>;
  async function diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch>;
  async function diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch> {
    if (options !== undefined) {
      assertKnownKeys(options as unknown as Record<string, unknown>, DIFF_KEYS, "files.diff");
    }
    const query = new URLSearchParams();
    if (options?.paneId !== undefined) query.set("pane_id", options.paneId);
    if (options?.directory !== undefined) query.set("directory", options.directory);
    if (options?.scope !== undefined) query.set("scope", options.scope);
    if (options?.base !== undefined) query.set("base", options.base);
    if (options?.head !== undefined) query.set("head", options.head);

    const patchOpts = options !== undefined && "path" in options ? options : undefined;
    const isPatch = patchOpts !== undefined && typeof patchOpts.path === "string" && patchOpts.path.length > 0;
    if (isPatch) {
      query.set("path", patchOpts.path);
      if (patchOpts.oldPath !== undefined) query.set("old_path", patchOpts.oldPath);
      if (patchOpts.status !== undefined) query.set("status", patchOpts.status);
      if (patchOpts.contextLines !== undefined) query.set("context_lines", String(patchOpts.contextLines));
      if (patchOpts.comparison !== undefined) {
        query.set("repository_root", patchOpts.comparison.repository_root);
        query.set("head_oid", patchOpts.comparison.head_oid);
        query.set("base_oid", patchOpts.comparison.base_oid);
        query.set("merge_base_oid", patchOpts.comparison.merge_base_oid);
      }
    }

    const endpoint = isPatch ? "/api/workspace/diff/file" : "/api/workspace/diff/files";
    const qs = query.toString();
    const url = qs.length > 0 ? `${pathOf(endpoint)}?${qs}` : pathOf(endpoint);
    const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
    return requestJson<RepoDiffFileList | RepoDiffFilePatch>(transport, url, init);
  }

  return {
    async read(options: FileReadOptions): Promise<FileReadResult> {
      assertKnownKeys(options as unknown as Record<string, unknown>, READ_KEYS, "files.read");
      requireNonEmpty(options.path, "path", "files.read");
      const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_READ_BYTES;
      if (!Number.isInteger(maxBytes) || maxBytes < 1) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "files.read expects maxBytes to be a positive integer.",
        });
      }
      const query = new URLSearchParams({ path: options.path });
      if (options.paneId !== undefined) query.set("pane_id", options.paneId);
      if (options.download === true) query.set("download", "1");
      if (options.render === true) query.set("render", "1");
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      const response = await transportFetch(transport, `${pathOf("/api/fs/file")}?${query.toString()}`, init);
      const bytes = await readResponseBytesBounded(response, maxBytes);
      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      let cachedText: string | undefined;
      return {
        path: options.path,
        contentType,
        size: bytes.byteLength,
        bytes,
        text(): string {
          cachedText ??= new TextDecoder().decode(bytes);
          return cachedText;
        },
      };
    },
    stat(options: FileStatOptions): Promise<FileInfo> {
      assertKnownKeys(options as unknown as Record<string, unknown>, STAT_KEYS, "files.stat");
      requireNonEmpty(options.path, "path", "files.stat");
      const query = new URLSearchParams({ path: options.path });
      if (options.paneId !== undefined) query.set("pane_id", options.paneId);
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<FileInfo>(transport, `${pathOf("/api/fs/stat")}?${query.toString()}`, init);
    },
    diff,
    searchConversation(options: SearchConversationOptions): Promise<ConversationSearchResponse> {
      assertKnownKeys(options as unknown as Record<string, unknown>, SEARCH_KEYS, "files.searchConversation");
      requireNonEmpty(options.paneId, "paneId", "files.searchConversation");
      requireNonEmpty(options.query, "query", "files.searchConversation");
      const query = new URLSearchParams({ pane_id: options.paneId, q: options.query });
      if (options.before !== undefined) query.set("before", options.before);
      if (options.historyId !== undefined) query.set("history_id", options.historyId);
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<ConversationSearchResponse>(
        transport,
        `${pathOf("/api/pane/conversation/search")}?${query.toString()}`,
        init,
      );
    },
    uploadImage(options: UploadImageOptions): Promise<UploadImageResult> {
      assertKnownKeys(options as unknown as Record<string, unknown>, UPLOAD_KEYS, "files.uploadImage");
      requireNonEmpty(options.paneId, "paneId", "files.uploadImage");
      requireNonEmpty(options.contentType, "contentType", "files.uploadImage");
      if (options.dataBase64 !== undefined && options.data !== undefined) {
        throw new OvisError({
          kind: "usage",
          code: "conflicting_image_data",
          message: "Specify either dataBase64 or data, not both.",
        });
      }
      const dataBase64 = options.dataBase64 ?? (options.data !== undefined ? encodeBase64(options.data) : undefined);
      if (dataBase64 === undefined || dataBase64.length === 0) {
        throw new OvisError({
          kind: "usage",
          code: "missing_image_data",
          message: "files.uploadImage requires non-empty dataBase64 or data.",
        });
      }
      return sendJson<UploadImageResult>(
        transport,
        "POST",
        pathOf("/api/pane/image"),
        {
          pane_id: options.paneId,
          content_type: options.contentType,
          data_base64: dataBase64,
          ...(options.name !== undefined ? { name: options.name } : {}),
        },
        options.signal,
      );
    },
  };
}
