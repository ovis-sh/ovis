/**
 * `ovis sdk` CLI: declarative command-line interface over `@ovis/sdk`'s `OVIS_SDK_SURFACE`.
 * Connects strictly to an existing Ovis host URL (never spawns host processes).
 */
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import {
  OVIS_SDK_SURFACE,
  OvisError,
  createOvisClient,
  getSurfaceEntry,
  invokeSurface,
  listSurfaceEntries,
  toOvisError,
  type HttpTransportOptions,
  type OvisClient,
  type OvisSurfaceEntry,
} from "../../packages/sdk/index.ts";

export const DEFAULT_OVIS_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

export type CliEnv = Readonly<Record<string, string | undefined>>;

export interface SdkCommandDeps {
  readonly env?: CliEnv;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly createClient?: (options: HttpTransportOptions) => OvisClient;
  readonly signal?: AbortSignal;
}

export interface ResolvedOvisConnection {
  readonly url: string;
  readonly token?: string;
  readonly deviceToken?: string;
}

export interface ConnectionFlagInput {
  readonly url?: string;
  readonly token?: string;
  readonly tokenEnv?: string;
  readonly deviceToken?: string;
  readonly deviceTokenEnv?: string;
}

function readRequiredEnvVar(env: CliEnv, name: string, flagName: string): string {
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flagName} requires a non-empty environment variable name.`,
    });
  }
  const value = env[trimmedName];
  if (value === undefined || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "missing_env_token",
      message: `Environment variable "${trimmedName}" referenced by ${flagName} is unset or empty.`,
      hint: `Export ${trimmedName} with a non-empty token before running this command.`,
      details: { envVar: trimmedName, flag: flagName },
    });
  }
  return value;
}

/**
 * Resolves Ovis host connection settings from explicit flags -> environment (`OVIS_URL`, `OVIS_TOKEN`, `OVIS_DEVICE_TOKEN`)
 * -> loopback default (`http://127.0.0.1:7317`). Never spawns host processes.
 */
export function resolveOvisConnection(
  flags: ConnectionFlagInput,
  env: CliEnv = process.env,
): ResolvedOvisConnection {
  if (flags.token !== undefined && flags.tokenEnv !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of --token or --token-env.",
    });
  }
  if (flags.deviceToken !== undefined && flags.deviceTokenEnv !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of --device-token or --device-token-env.",
    });
  }

  let explicitToken: string | undefined;
  if (flags.token !== undefined) {
    if (flags.token.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--token must not be empty.",
      });
    }
    explicitToken = flags.token;
  } else if (flags.tokenEnv !== undefined) {
    explicitToken = readRequiredEnvVar(env, flags.tokenEnv, "--token-env");
  }

  let explicitDeviceToken: string | undefined;
  if (flags.deviceToken !== undefined) {
    if (flags.deviceToken.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--device-token must not be empty.",
      });
    }
    explicitDeviceToken = flags.deviceToken;
  } else if (flags.deviceTokenEnv !== undefined) {
    explicitDeviceToken = readRequiredEnvVar(env, flags.deviceTokenEnv, "--device-token-env");
  }

  if (explicitToken !== undefined && explicitDeviceToken !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of bearer token or device token.",
    });
  }

  let token = explicitToken;
  let deviceToken = explicitDeviceToken;
  if (token === undefined && deviceToken === undefined) {
    const envToken = env["OVIS_TOKEN"];
    const envDeviceToken = env["OVIS_DEVICE_TOKEN"];
    if (envToken !== undefined && envToken.trim().length > 0) {
      token = envToken;
    } else if (envDeviceToken !== undefined && envDeviceToken.trim().length > 0) {
      deviceToken = envDeviceToken;
    }
  }

  const rawUrl = flags.url ?? env["OVIS_URL"] ?? DEFAULT_OVIS_URL;
  const url = rawUrl.trim().length > 0 ? rawUrl.trim() : DEFAULT_OVIS_URL;

  return {
    url,
    ...(token !== undefined ? { token } : {}),
    ...(deviceToken !== undefined ? { deviceToken } : {}),
  };
}

export function sdkHelp(subcommand?: string): string {
  switch (subcommand ?? "") {
    case "list":
      return [
        "Usage: ovis sdk list [--read-only] [--json]",
        "",
        "List all tools registered in OVIS_SDK_SURFACE.",
        "",
        "Flags:",
        "  --read-only    Show only read-only tools",
        "  --json         Output tool definitions as JSON",
        "  -h, --help     Show this help",
        "",
      ].join("\n");
    case "describe":
      return [
        "Usage: ovis sdk describe <toolName> [--json]",
        "",
        "Show a tool's description, read-only flag, and JSON Schema.",
        "",
        "Flags:",
        "  --json         Output the raw surface entry as JSON",
        "  -h, --help     Show this help",
        "",
      ].join("\n");
    case "call":
      return [
        "Usage: ovis sdk call <toolName> [flags] [--key value ...]",
        "",
        "Invoke an Ovis SDK tool against a running Ovis host and print JSON output.",
        "",
        "Flags:",
        "  --input <json>           JSON object of tool arguments",
        `  --url <url>              Ovis host URL (default: $OVIS_URL or ${DEFAULT_OVIS_URL})`,
        "  --token <tok>            Bearer token (default: $OVIS_TOKEN)",
        "  --token-env <ENV>        Read bearer token from environment variable ENV",
        "  --device-token <tok>     Device token (default: $OVIS_DEVICE_TOKEN)",
        "  --device-token-env <ENV> Read device token from environment variable ENV",
        "  --read-only              Refuse mutating (write) tool invocations",
        "  --                       Treat all following --key flags as tool arguments",
        "  -h, --help               Show this help",
        "",
      ].join("\n");
    default:
      return [
        "Usage: ovis sdk <command> [arguments]",
        "",
        "Inspect and invoke Ovis SDK surface tools over an existing Ovis host.",
        "",
        "Commands:",
        "  list [--read-only] [--json]               List available SDK tools",
        "  describe <toolName> [--json]              Show tool metadata and JSON Schema",
        "  call <toolName> [--input <json> | --k v]  Invoke a tool and print JSON result",
        "",
        "Environment:",
        `  OVIS_URL           Target Ovis host URL (default: ${DEFAULT_OVIS_URL})`,
        "  OVIS_TOKEN         Bearer token for Ovis host authentication",
        "  OVIS_DEVICE_TOKEN  Device token fallback when OVIS_TOKEN is unset",
        "",
      ].join("\n");
  }
}

function writeError(stderr: (text: string) => void, error: unknown): number {
  const ovisError = toOvisError(error);
  stderr(`${JSON.stringify({ error: ovisError.toJSON() }, null, 2)}\n`);
  return ovisError.kind === "usage" ? 2 : 1;
}

function formatListTable(entries: readonly OvisSurfaceEntry[]): string {
  if (entries.length === 0) return "";
  const width = Math.max(...entries.map((entry) => entry.name.length));
  return `${entries
    .map((entry) => `${entry.name.padEnd(width)}  [${entry.access.padEnd(5)}]  ${entry.description}`)
    .join("\n")}\n`;
}

function formatDescribeText(entry: OvisSurfaceEntry): string {
  return [
    `Name:        ${entry.name}`,
    `Category:    ${entry.category}`,
    `Access:      ${entry.access}`,
    `Read-only:   ${entry.access === "read" ? "true" : "false"}`,
    `Description: ${entry.description}`,
    "Input Schema:",
    JSON.stringify(entry.inputSchema, null, 2),
    "",
  ].join("\n");
}

function readFlagValue(args: readonly string[], index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    return { value: inlineValue, nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value.`,
    });
  }
  return { value: next, nextIndex: index + 1 };
}

function splitFlagToken(token: string): { name: string; inlineValue?: string } {
  const eq = token.indexOf("=");
  if (eq > 0) {
    return { name: token.slice(0, eq), inlineValue: token.slice(eq + 1) };
  }
  return { name: token };
}

function kebabToCamel(key: string): string {
  return key.replace(/-([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function kebabToSnake(key: string): string {
  return key.replace(/-/g, "_");
}

function resolvePropertyKey(rawKey: string, entry: OvisSurfaceEntry | undefined): string {
  if (entry === undefined) return rawKey;
  const props = entry.inputSchema.properties;
  if (Object.hasOwn(props, rawKey)) return rawKey;
  if (rawKey.includes("-")) {
    const camel = kebabToCamel(rawKey);
    if (Object.hasOwn(props, camel)) return camel;
    const snake = kebabToSnake(rawKey);
    if (Object.hasOwn(props, snake)) return snake;
  }
  return rawKey;
}

function parseBooleanLiteral(raw: string, key: string): boolean {
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new OvisError({
    kind: "usage",
    code: "invalid_arguments",
    message: `Flag --${key} expects a boolean value ("true" or "false"), got "${raw}".`,
  });
}

function coerceFlagValue(
  raw: string,
  key: string,
  schema: Readonly<Record<string, unknown>> | undefined,
): unknown {
  const schemaType = typeof schema?.["type"] === "string" ? schema["type"] : "";
  switch (schemaType) {
    case "boolean":
      return parseBooleanLiteral(raw, key);
    case "integer": {
      const parsed = Number(raw);
      if (!Number.isInteger(parsed)) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects an integer, got "${raw}".`,
        });
      }
      return parsed;
    }
    case "number": {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || raw.trim().length === 0) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a finite number, got "${raw}".`,
        });
      }
      return parsed;
    }
    case "array": {
      if (raw.trimStart().startsWith("[")) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (cause) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `Flag --${key} received invalid JSON array.`,
            cause,
          });
        }
        if (!Array.isArray(parsed)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `Flag --${key} expects a JSON array.`,
          });
        }
        return parsed;
      }
      return raw.length === 0 ? [] : raw.split(",");
    }
    case "object": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (cause) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a JSON object.`,
          cause,
        });
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a JSON object.`,
        });
      }
      return parsed;
    }
    case "string":
      return raw;
    default: {
      // Unconstrained JSON value (e.g. `agents.answer_request`'s `answer`): try JSON, else keep string.
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
  }
}

function parseJsonObjectFlag(raw: string, flagName: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_json",
      message: `${flagName} requires valid JSON.`,
      cause,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flagName} must be a JSON object.`,
    });
  }
  return parsed as Record<string, unknown>;
}

interface ParsedCallCommand {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly connectionFlags: ConnectionFlagInput;
  readonly readOnly: boolean;
}

function parseCallArgs(args: readonly string[]): ParsedCallCommand {
  let toolName: string | undefined;
  let entry: OvisSurfaceEntry | undefined;
  let rawInputJson: string | undefined;
  let url: string | undefined;
  let token: string | undefined;
  let tokenEnv: string | undefined;
  let deviceToken: string | undefined;
  let deviceTokenEnv: string | undefined;
  let readOnly = false;
  let toolFlagsOnly = false;
  const toolOverrides: Array<{ readonly key: string; readonly value: unknown; readonly isArray: boolean }> = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!toolFlagsOnly && arg === "--") {
      toolFlagsOnly = true;
      continue;
    }
    if (!toolFlagsOnly && !arg.startsWith("-")) {
      if (toolName === undefined) {
        toolName = arg;
        entry = getSurfaceEntry(toolName);
        continue;
      }
      throw new OvisError({
        kind: "usage",
        code: "unexpected_argument",
        message: `Unexpected positional argument "${arg}". Pass tool inputs via --input '<json>' or --key value.`,
      });
    }
    if (!toolFlagsOnly) {
      const { name, inlineValue } = splitFlagToken(arg);
      if (name === "--input") {
        const res = readFlagValue(args, i, "--input", inlineValue);
        rawInputJson = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--url") {
        const res = readFlagValue(args, i, "--url", inlineValue);
        url = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--token") {
        const res = readFlagValue(args, i, "--token", inlineValue);
        token = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--token-env") {
        const res = readFlagValue(args, i, "--token-env", inlineValue);
        tokenEnv = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--device-token") {
        const res = readFlagValue(args, i, "--device-token", inlineValue);
        deviceToken = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--device-token-env") {
        const res = readFlagValue(args, i, "--device-token-env", inlineValue);
        deviceTokenEnv = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--read-only") {
        if (inlineValue !== undefined) {
          readOnly = parseBooleanLiteral(inlineValue, "read-only");
        } else {
          readOnly = true;
        }
        continue;
      }
    }

    if (toolName === undefined) {
      throw new OvisError({
        kind: "usage",
        code: "unknown_option",
        message: `Unknown flag "${arg}" before <toolName>.`,
        hint: "Pass <toolName> before tool-specific --key flags (e.g. `ovis sdk call terminals.read --paneId w1:p1`).",
      });
    }

    if (!arg.startsWith("--") || arg.length <= 2) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: `Unexpected argument "${arg}". Tool arguments must be passed as --key value or --key=value.`,
      });
    }

    const { name, inlineValue } = splitFlagToken(arg);
    const rawKey = name.slice(2);

    // Handle `--no-<boolFlag>` negation when schema defines a boolean property.
    if (inlineValue === undefined && rawKey.startsWith("no-") && rawKey.length > 3) {
      const candidate = resolvePropertyKey(rawKey.slice(3), entry);
      const schema = entry?.inputSchema.properties[candidate];
      if (schema?.["type"] === "boolean") {
        toolOverrides.push({ key: candidate, value: false, isArray: false });
        continue;
      }
    }

    const key = resolvePropertyKey(rawKey, entry);
    const schema = entry?.inputSchema.properties[key];
    const schemaType = typeof schema?.["type"] === "string" ? schema["type"] : undefined;

    if (schemaType === "boolean") {
      if (inlineValue !== undefined) {
        toolOverrides.push({ key, value: parseBooleanLiteral(inlineValue, key), isArray: false });
      } else {
        const next = args[i + 1];
        if (next === "true" || next === "false") {
          toolOverrides.push({ key, value: next === "true", isArray: false });
          i++;
        } else {
          toolOverrides.push({ key, value: true, isArray: false });
        }
      }
      continue;
    }

    const { value, nextIndex } = readFlagValue(args, i, name, inlineValue);
    i = nextIndex;
    const coerced = coerceFlagValue(value, key, schema);
    toolOverrides.push({ key, value: coerced, isArray: schemaType === "array" });
  }

  if (toolName === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: "ovis sdk call requires <toolName>.",
      hint: "Run `ovis sdk list` to see available tool names.",
    });
  }

  const input: Record<string, unknown> = rawInputJson !== undefined ? parseJsonObjectFlag(rawInputJson, "--input") : {};
  for (const override of toolOverrides) {
    if (override.isArray && Array.isArray(input[override.key]) && Array.isArray(override.value)) {
      input[override.key] = [...(input[override.key] as unknown[]), ...(override.value as unknown[])];
    } else {
      input[override.key] = override.value;
    }
  }

  const connectionFlags: ConnectionFlagInput = {
    ...(url !== undefined ? { url } : {}),
    ...(token !== undefined ? { token } : {}),
    ...(tokenEnv !== undefined ? { tokenEnv } : {}),
    ...(deviceToken !== undefined ? { deviceToken } : {}),
    ...(deviceTokenEnv !== undefined ? { deviceTokenEnv } : {}),
  };

  return { toolName, input, connectionFlags, readOnly };
}

function handleList(args: readonly string[], stdout: (text: string) => void): number {
  let readOnly = false;
  let asJson = false;
  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      stdout(sdkHelp("list"));
      return 0;
    }
    if (arg === "--read-only") {
      readOnly = true;
      continue;
    }
    if (arg === "--json") {
      asJson = true;
      continue;
    }
    throw new OvisError({
      kind: "usage",
      code: "unknown_option",
      message: `Unknown flag "${arg}" for ovis sdk list.`,
      hint: "Supported flags: --read-only, --json.",
    });
  }

  const entries = readOnly ? listSurfaceEntries({ access: "read" }) : OVIS_SDK_SURFACE;
  if (asJson) {
    stdout(`${JSON.stringify(entries, null, 2)}\n`);
  } else {
    stdout(formatListTable(entries));
  }
  return 0;
}

function handleDescribe(args: readonly string[], stdout: (text: string) => void): number {
  let asJson = false;
  let toolName: string | undefined;

  for (const arg of args) {
    if (arg === "-h" || arg === "--help") {
      stdout(sdkHelp("describe"));
      return 0;
    }
    if (arg === "--json") {
      asJson = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new OvisError({
        kind: "usage",
        code: "unknown_option",
        message: `Unknown flag "${arg}" for ovis sdk describe.`,
        hint: "Supported flags: --json.",
      });
    }
    if (toolName !== undefined) {
      throw new OvisError({
        kind: "usage",
        code: "unexpected_argument",
        message: `Unexpected argument "${arg}" for ovis sdk describe.`,
      });
    }
    toolName = arg;
  }

  if (toolName === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: "ovis sdk describe requires <toolName>.",
      hint: "Run `ovis sdk list` to see available tool names.",
    });
  }

  const entry = getSurfaceEntry(toolName);
  if (entry === undefined) {
    throw new OvisError({
      kind: "not_found",
      code: "unknown_tool",
      message: `Unknown Ovis SDK tool "${toolName}".`,
      hint: "Run `ovis sdk list` to see available tool names.",
      details: { toolName },
    });
  }

  if (asJson) {
    stdout(`${JSON.stringify(entry, null, 2)}\n`);
  } else {
    stdout(formatDescribeText(entry));
  }
  return 0;
}

async function handleCall(args: readonly string[], deps: SdkCommandDeps, stdout: (text: string) => void): Promise<number> {
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    stdout(sdkHelp("call"));
    return 0;
  }
  const hasHelpBeforeDelimiter = (() => {
    for (const arg of args) {
      if (arg === "--") return false;
      if (arg === "-h" || arg === "--help") return true;
    }
    return false;
  })();
  if (hasHelpBeforeDelimiter) {
    stdout(sdkHelp("call"));
    return 0;
  }

  const parsed = parseCallArgs(args);
  const connection = resolveOvisConnection(parsed.connectionFlags, deps.env ?? process.env);
  const clientFactory = deps.createClient ?? createOvisClient;
  const client = clientFactory(connection);
  try {
    const result = await invokeSurface(client, parsed.toolName, parsed.input, {
      readOnly: parsed.readOnly,
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
    });
    stdout(`${JSON.stringify(result === undefined ? null : result, null, 2)}\n`);
    return 0;
  } finally {
    await client.close();
  }
}

/** Executes `ovis sdk <subcommand> [args...]` and returns the process exit code. */
export async function runSdkCommand(
  argv: readonly string[],
  deps: SdkCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const stderr = deps.stderr ?? ((text: string) => { process.stderr.write(text); });

  const [subcommand, ...rest] = argv;
  if (subcommand === undefined || subcommand === "-h" || subcommand === "--help") {
    stdout(sdkHelp());
    return 0;
  }
  if (subcommand === "help") {
    stdout(sdkHelp(rest[0]));
    return 0;
  }

  try {
    switch (subcommand) {
      case "list":
        return handleList(rest, stdout);
      case "describe":
        return handleDescribe(rest, stdout);
      case "call":
        return await handleCall(rest, deps, stdout);
      default:
        throw new OvisError({
          kind: "usage",
          code: "unknown_command",
          message: `Unknown ovis sdk command "${subcommand}".`,
          hint: "Valid commands: list, describe, call. Run `ovis sdk --help` for usage.",
          details: { subcommand },
        });
    }
  } catch (error) {
    return writeError(stderr, error);
  }
}

if (import.meta.main) {
  const code = await runSdkCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
