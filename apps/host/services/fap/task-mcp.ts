import { accessSync, constants, closeSync, fstatSync, openSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { hasNoControlCharacters } from "../../../../packages/protocol/launch-rules.ts";
import { BACKGROUND_PERMISSIONS, TASK_MCP_PROFILE, type BackgroundTaskStart } from "../../../../packages/protocol/native-task.ts";
import { privateStateRefusal } from "../../platform/private-state.ts";

type Preset = BackgroundTaskStart["permission"];
export interface McpViewTarget { port: number; terminalId: string; identity: string; taskId: string }
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const word = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 && hasNoControlCharacters(value);

/** The caller selects a name only. The host operator specifies the executable and
 * fixed argv in a private file outside the task's workspace. Never interpolate
 * input or forward a server URL, environment, headers or secrets from a request. */
export function taskMcpServer(name: string, permission: Preset, view?: McpViewTarget) {
  const path = process.env["OVIS_TASK_MCP_PROFILES"];
  if (!path || !isAbsolute(path) || !TASK_MCP_PROFILE.test(name)) return null;
  try {
    if (privateStateRefusal(path, process.platform, process.getuid?.(), false) !== null) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > 65536 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) return null;
      const profiles: unknown = JSON.parse(readFileSync(fd, "utf8"));
      if (!object(profiles) || !Object.hasOwn(profiles, name)) return null;
      const profile = profiles[name];
      if (!object(profile) || !Object.keys(profile).every(key => ["command", "args", "permissions", "preview"].includes(key))) return null;
      const { command, args = [], permissions, preview } = profile;
      if (!word(command) || !isAbsolute(command) || !Array.isArray(args) || args.length > 32 || !args.every(word)
        || !Array.isArray(permissions) || !permissions.every(p => BACKGROUND_PERMISSIONS.some(value => p === value))
        || !permissions.includes(permission)) return null;
      if (!statSync(command).isFile()) return null;
      accessSync(command, constants.X_OK);
      if (view) {
        if (!object(preview) || (preview.kind !== "browser" && preview.kind !== "computer")
          || typeof preview.tool !== "string" || !TASK_MCP_PROFILE.test(preview.tool)) return null;
        // Only an installed source host can run this optional helper. No untrusted
        // command or caller-supplied host address is forwarded to the worker.
        const script = fileURLToPath(new URL("../../../../scripts/mcp-preview.ts", import.meta.url));
        if (!statSync(script).isFile() || !/[/\\]bun(?:\.exe)?$/i.test(process.execPath)) return null;
        const binding = createHash("sha256").update(view.identity).digest("hex");
        return { name, type: "stdio", command: process.execPath, args: ["--no-env-file", script, String(view.port),
          view.terminalId, binding, view.taskId, preview.kind, preview.tool, command, ...args] };
      }
      return { name, type: "stdio", command, args };
    } finally { closeSync(fd); }
  } catch { return null; }
}
