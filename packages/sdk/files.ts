import type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
import type { FileInfo, ScopedFileStat } from "../protocol/files.ts";
import type {
  RepoBranchComparison,
  RepoDiffFileList,
  RepoDiffFilePatch,
  RepoDiffScope,
} from "../protocol/repo-diff.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, assertValidMachineId, machinePath, requestJson, sendJson, transportFetch } from "./transport.ts";

export const DEFAULT_MAX_FILE_READ_BYTES = 4 * 1024 * 1024;
const MAX_REL_PATH_BYTES = 4_096;
const MAX_REL_PATH_SEGMENTS = 128;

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

export interface ScopedFileReadOptions {
  readonly workspaceId: string;
  readonly relPath: string;
  readonly offset?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly machineId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ScopedFileReadResult {
  readonly workspaceId: string;
  readonly relPath: string;
  readonly contentType: string;
  readonly size: number;
  readonly bytesRead: number;
  readonly offset: number;
  readonly truncated: boolean;
  readonly bytes: Uint8Array;
  text(): string;
}

export interface FileStatOptions {
  readonly path: string;
  readonly paneId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ScopedFileStatOptions {
  readonly workspaceId: string;
  readonly relPath: string;
  readonly machineId?: string | undefined;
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
  read(options: ScopedFileReadOptions): Promise<ScopedFileReadResult>;
  read(options: FileReadOptions): Promise<FileReadResult>;
  read(options: ScopedFileReadOptions | FileReadOptions): Promise<ScopedFileReadResult | FileReadResult>;
  readScoped(options: ScopedFileReadOptions): Promise<ScopedFileReadResult>;
  stat(options: ScopedFileStatOptions): Promise<ScopedFileStat>;
  stat(options: FileStatOptions): Promise<FileInfo>;
  stat(options: ScopedFileStatOptions | FileStatOptions): Promise<ScopedFileStat | FileInfo>;
  statScoped(options: ScopedFileStatOptions): Promise<ScopedFileStat>;
  diff(options: FileDiffPatchOptions): Promise<RepoDiffFilePatch>;
  diff(options?: FileDiffListOptions): Promise<RepoDiffFileList>;
  diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch>;
  searchConversation(options: SearchConversationOptions): Promise<ConversationSearchResponse>;
  uploadImage(options: UploadImageOptions): Promise<UploadImageResult>;
}

const READ_KEYS = ["path", "paneId", "download", "render", "maxBytes", "signal"] as const;
const SCOPED_READ_KEYS = ["workspaceId", "relPath", "offset", "maxBytes", "machineId", "signal"] as const;
const STAT_KEYS = ["path", "paneId", "signal"] as const;
const SCOPED_STAT_KEYS = ["workspaceId", "relPath", "machineId", "signal"] as const;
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

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Portable strict validation of a workspace-relative path (no Node/Bun runtime dependencies). */
export function assertValidRelativePath(value: string, field: string, context: string): string {
  requireNonEmpty(value, field, context);
  if (new TextEncoder().encode(value).byteLength > MAX_REL_PATH_BYTES) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} ${field} exceeds the maximum allowed length.`,
    });
  }
  if (hasControlChar(value) || value.startsWith("/") || value.startsWith("\\") || value.includes("\\") || value.includes(":")) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} ${field} must be a relative path without leading slashes, backslashes, colons, or control characters.`,
    });
  }
  const segments = value.split("/");
  if (segments.length > MAX_REL_PATH_SEGMENTS || segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} ${field} must not contain empty, ".", or ".." path segments.`,
    });
  }
  return value;
}

function resolveTargetMachineId(boundMachineId: string | undefined, optionMachineId: string | undefined, context: string): string | undefined {
  const normalizedOption = optionMachineId === undefined || optionMachineId === "local" ? undefined : assertValidMachineId(optionMachineId);
  if (boundMachineId !== undefined && normalizedOption !== undefined && boundMachineId !== normalizedOption) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_machine_id",
      message: `${context} cannot target machine "${normalizedOption}" from a client already scoped to "${boundMachineId}".`,
    });
  }
  return normalizedOption ?? boundMachineId;
}

function isScopedOptions(options: unknown): options is { workspaceId: string } {
  return typeof options === "object" && options !== null && "workspaceId" in options && (options as { workspaceId?: unknown }).workspaceId !== undefined;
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

function parseNonNegativeHeaderInt(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseScopedReadMetadata(
  headers: Headers,
  bytesRead: number,
  requestedOffset: number,
): { size: number; offset: number; truncated: boolean } {
  const headerSize = parseNonNegativeHeaderInt(headers.get("x-ovis-file-size"));
  const headerOffset = parseNonNegativeHeaderInt(headers.get("x-ovis-offset"));
  const rawTruncated = headers.get("x-ovis-truncated");
  if (headerSize !== null && headerOffset !== null && (rawTruncated === "0" || rawTruncated === "1")) {
    return { size: headerSize, offset: headerOffset, truncated: rawTruncated === "1" };
  }

  const contentRange = headers.get("content-range");
  if (contentRange !== null) {
    const sliceMatch = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange.trim());
    if (sliceMatch) {
      const start = Number(sliceMatch[1]);
      const end = Number(sliceMatch[2]);
      const total = Number(sliceMatch[3]);
      if (
        Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        Number.isSafeInteger(total) &&
        start >= 0 &&
        end >= start &&
        end < total &&
        end - start + 1 === bytesRead
      ) {
        return { size: total, offset: start, truncated: end + 1 < total };
      }
    }
    const emptyMatch = /^bytes \*\/(\d+)$/.exec(contentRange.trim());
    if (emptyMatch && bytesRead === 0) {
      const total = Number(emptyMatch[1]);
      if (Number.isSafeInteger(total) && total >= 0) {
        return { size: total, offset: requestedOffset, truncated: false };
      }
    }
  }

  throw new OvisError({
    kind: "protocol",
    code: "invalid_response",
    message: "Scoped file response is missing valid size/offset metadata headers.",
  });
}

/** Creates the HTTP-backed `FilesApi` for a local or machine-scoped client. */
export function createFilesApi(transport: OvisTransport, machineId?: string): FilesApi {
  const pathOf = (path: string, overrideMachineId?: string) => machinePath(path, overrideMachineId ?? machineId);

  async function readScoped(options: ScopedFileReadOptions): Promise<ScopedFileReadResult> {
    assertKnownKeys(options as unknown as Record<string, unknown>, SCOPED_READ_KEYS, "files.read");
    const workspaceId = requireNonEmpty(options.workspaceId, "workspaceId", "files.read");
    const relPath = assertValidRelativePath(options.relPath, "relPath", "files.read");
    const targetMachine = resolveTargetMachineId(machineId, options.machineId, "files.read");
    if (options.offset !== undefined && (!Number.isInteger(options.offset) || options.offset < 0)) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "files.read expects offset to be a non-negative integer.",
      });
    }
    const requestedMax = options.maxBytes ?? DEFAULT_MAX_FILE_READ_BYTES;
    if (!Number.isInteger(requestedMax) || requestedMax < 1) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "files.read expects maxBytes to be a positive integer.",
      });
    }
    const effectiveMax = Math.min(requestedMax, DEFAULT_MAX_FILE_READ_BYTES);
    const query = new URLSearchParams({ workspace_id: workspaceId, rel_path: relPath });
    if (options.offset !== undefined) query.set("offset", String(options.offset));
    if (options.maxBytes !== undefined) query.set("max_bytes", String(effectiveMax));
    const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
    const response = await transportFetch(transport, `${pathOf("/api/fs/scoped/file", targetMachine)}?${query.toString()}`, init);
    const bytes = await readResponseBytesBounded(response, effectiveMax);
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    const { size, offset, truncated } = parseScopedReadMetadata(response.headers, bytes.byteLength, options.offset ?? 0);
    let cachedText: string | undefined;
    return {
      workspaceId,
      relPath,
      contentType,
      size,
      bytesRead: bytes.byteLength,
      offset,
      truncated,
      bytes,
      text(): string {
        cachedText ??= new TextDecoder().decode(bytes);
        return cachedText;
      },
    };
  }

  function statScoped(options: ScopedFileStatOptions): Promise<ScopedFileStat> {
    assertKnownKeys(options as unknown as Record<string, unknown>, SCOPED_STAT_KEYS, "files.stat");
    const workspaceId = requireNonEmpty(options.workspaceId, "workspaceId", "files.stat");
    const relPath = assertValidRelativePath(options.relPath, "relPath", "files.stat");
    const targetMachine = resolveTargetMachineId(machineId, options.machineId, "files.stat");
    const query = new URLSearchParams({ workspace_id: workspaceId, rel_path: relPath });
    const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
    return requestJson<ScopedFileStat>(transport, `${pathOf("/api/fs/scoped/stat", targetMachine)}?${query.toString()}`, init);
  }

  async function read(options: ScopedFileReadOptions): Promise<ScopedFileReadResult>;
  async function read(options: FileReadOptions): Promise<FileReadResult>;
  async function read(options: ScopedFileReadOptions | FileReadOptions): Promise<ScopedFileReadResult | FileReadResult>;
  async function read(options: ScopedFileReadOptions | FileReadOptions): Promise<ScopedFileReadResult | FileReadResult> {
    if (isScopedOptions(options)) return readScoped(options);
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
  }

  function stat(options: ScopedFileStatOptions): Promise<ScopedFileStat>;
  function stat(options: FileStatOptions): Promise<FileInfo>;
  function stat(options: ScopedFileStatOptions | FileStatOptions): Promise<ScopedFileStat | FileInfo>;
  function stat(options: ScopedFileStatOptions | FileStatOptions): Promise<ScopedFileStat | FileInfo> {
    if (isScopedOptions(options)) return statScoped(options);
    assertKnownKeys(options as unknown as Record<string, unknown>, STAT_KEYS, "files.stat");
    requireNonEmpty(options.path, "path", "files.stat");
    const query = new URLSearchParams({ path: options.path });
    if (options.paneId !== undefined) query.set("pane_id", options.paneId);
    const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
    return requestJson<FileInfo>(transport, `${pathOf("/api/fs/stat")}?${query.toString()}`, init);
  }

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
    read,
    readScoped,
    stat,
    statScoped,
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
