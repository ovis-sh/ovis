/**
 * `ovis status` (and `--json`), the version it names, and `ovis logout`.
 */
import { COMPILED } from "../host/platform/entries.ts";
import { builtVersion as releaseBuildVersion } from "../host/platform/build-version.ts";
import { buildVersion } from "../host/services/updates/app-revision.ts";
import { version as builtVersion } from "../../package.json";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { activePluginScript } from "./plugin-runtime.ts";
import { shortAccount } from "./plugin-cli.ts";
import { accountServiceOrigin, DEFAULT_ACCOUNT_SERVICE } from "../host/routes/static.ts";
import { APP_STATE_DIR, CONFIG_DIR, CONFIG_FILES, env, origin, port, ROOT, runningStateDir, warnShadowed } from "./plugin-context.ts";
import { recordedPid } from "./plugin-record.ts";
import { appHealth, serverDoor, serverFetch, serverOrigin, type ShownDevice, stateDirWayOut } from "./plugin-server.ts";
import { statusHerdrSocket } from "./plugin-herdr-socket.ts";

/**
 * herdr's plugin list names only the checkout's, which keeps the version first installed, so Ovis for Windows reads this line to tell an old server from an updated one.
 */
export function runningVersion(): string | null {
  // the compiled binary's, as its server tells it
  if (COMPILED) return buildVersion();
  // the release's build, as its Settings shows it: a beta tag's package.json still names the release before it
  return releaseBuildVersion(join(dirname(activePluginScript(ROOT, port, APP_STATE_DIR)), ".."));
}

/** One group's line: each device by its name and its id, neither with a control character. */
const deviceLine = (title: string, devices: readonly ShownDevice[]): string => {
  const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return `${title}: ${devices.length === 0 ? "none" : devices.map((device) => `${plain(device.label)} (${plain(device.id)})`).join(", ")}\n`;
};

/**
 * This PC's account as `GET /api/account/status` tells its owner; null where that does not answer. `problem`: the PC
 * answered that it cannot read its own account state, and said what (a file, a folder): it then tells nothing else.
 */
async function accountTold(): Promise<{ readonly account: string | null; readonly members: number; readonly waiting: boolean | null } | { readonly problem: string } | null> {
  try {
    const response = await serverFetch("/api/account/status", { signal: AbortSignal.timeout(1500) });
    if (!response.ok) {
      const refused = await response.json().catch(() => null) as { error?: { code?: unknown; reason?: unknown } } | null;
      return refused?.error?.code === "strict" && typeof refused.error.reason === "string" ? { problem: refused.error.reason } : null;
    }
    const body = await response.json() as { account?: unknown; members?: unknown; waiting_for_add?: unknown };
    if (!(typeof body.account === "string" || body.account === null) || !Number.isSafeInteger(body.members)) return null;
    // null from a server from before the field
    return { account: body.account, members: body.members as number, waiting: typeof body.waiting_for_add === "boolean" ? body.waiting_for_add : null };
  } catch { return null; }
}

/** This PC's account as its owner is told it; null where that does not answer, or the PC cannot read its account state. */
async function accountOf() {
  const told = await accountTold();
  return told !== null && "problem" in told ? null : told;
}

/**
 * `ovis status --json`: what an agent reads to know where this PC stands, as one JSON object. No token, key or e-mail
 * address is in it. The account, and whether something waits for Add, are told only to the app's owner, as `status`
 * names the account only to it (`account_known`); the server ID only to this PC's own window and CLI.
 */
async function statusJson(): Promise<number> {
  const answer = await appHealth();
  // a PC that cannot read its account state tells no owner anything, and says what it could not read to its own CLI
  const told = answer !== null && (answer.devices != null || answer.strict) ? await accountTold() : null;
  const account = told !== null && "problem" in told ? null : told;
  let serverId: string | null = null;
  if (answer !== null) {
    try {
      const response = await serverFetch("/api/relay", { signal: AbortSignal.timeout(1500) });
      const body = response.ok ? await response.json() as { server_id?: unknown } : null;
      if (typeof body?.server_id === "string" && /^[0-9a-f]{32}$/.test(body.server_id)) serverId = body.server_id;
    } catch {}
  }
  const phase = answer?.relay ?? null;
  process.stdout.write(`${JSON.stringify({
    version: runningVersion() ?? builtVersion,
    running: answer !== null,
    server_id: serverId,
    relay: phase === null ? null : { on: phase !== "off", connected: phase === "online", phase },
    account: account?.account ?? null,
    account_known: account !== null,
    waiting_for_add: account?.waiting ?? null,
    // the PC cannot read its own account state, and lets only itself in: what it cannot read
    problem: told !== null && "problem" in told ? told.problem : null,
  })}\n`);
  return 0;
}

/** Reporting "down" is not an action failure: herdr logs a nonzero exit as failed. */
export async function status(args: readonly string[] = []): Promise<number> {
  if (args.includes("--json")) return await statusJson();
  const pid = recordedPid();
  const answer = await appHealth();
  process.stdout.write(`${answer !== null ? "running" : "down"} ${origin}${pid === null ? "" : ` (pid ${pid})`}\n`);
  // on stderr: install.sh reads status's stdout lines, and a folder's name could begin with "running"
  if (answer === null) process.stderr.write(stateDirWayOut());
  if (typeof answer?.engineDown === "string") process.stdout.write(`engine: down${answer.engineDown === "" ? "" : ` (${answer.engineDown})`}\n`);
  // only to the app's owner, whose answer lists the device groups below: nobody else is told the account
  const account = answer?.devices == null ? null : await accountOf();
  if (account !== null) {
    process.stdout.write(`account: ${account.account === null ? "none (run ovis login)" : `${shortAccount(account.account)} (${account.members} device${account.members === 1 ? "" : "s"})`}\n`);
  }
  if (typeof answer?.relay === "string") process.stdout.write(`relay: ${answer.relay}\n`);
  // the groups of the app's own answer, which carries no token: on a machine profile's owner socket, or over TCP when
  // the app lets the command in without one. Nothing proves which program holds a TCP port, so no token goes there
  const devices = answer?.devices ?? null;
  if (devices !== null) {
    // relay rows only: a browser paired on the PC's own address is outside the account too, and listed in Settings → Devices
    process.stdout.write(deviceLine("relay devices outside the account", devices.unlinked));
    process.stdout.write(deviceLine("devices that joined the account on their own word", devices.own_word));
  } else if (answer !== null) {
    // the answer of an app that is not its owner's (a token, a pairing or the owner's login needed, the open LAN), or of a
    // release from before the groups: only the token is something to name
    process.stdout.write(answer.tokenRequired
      ? "account devices: not shown, as Ovis lets this command in only with a token, which status does not send over TCP\n"
      : "account devices: not shown, as the app's answer to this command does not list them\n");
  }
  const version = runningVersion();
  if (version !== null) process.stdout.write(`version: ${version}\n`);
  const socketLine = statusHerdrSocket(answer);
  if (socketLine !== null) process.stdout.write(`herdr socket: ${socketLine}\n`);
  process.stdout.write(`config: ${CONFIG_FILES.length === 0 ? `none (settings go in ${join(CONFIG_DIR, "env")})` : CONFIG_FILES.join(", ")}\n`);
  warnShadowed();
  return 0;
}

/** `ovis logout` (apps/cli/plugin-logout.ts runLogout): Revoke all over the local socket, after a typed yes. */
export async function logout(): Promise<number> {
  const { runLogout } = await import("./plugin-logout.ts");
  return await withLogoutIo((io) => runLogout({ ...io, label: hostname(), account: async () => {
    const health = await appHealth();
    if (health === null) return null;
    if (serverDoor() !== null || !health.tokenRequired) return await accountOf();
    // Liveness does not prove who holds the TCP port. Ask the same local socket that will revoke the devices.
    const reply = await io.send({ act: "account_status" }, 2).catch(() => null);
    if (typeof reply !== "object" || reply === null || !("account" in reply) || !("members" in reply)) return null;
    const { account, members } = reply;
    return (typeof account === "string" || account === null) && typeof members === "number" && Number.isSafeInteger(members) ? { account, members } : null;
  }, leave: leaveListing }));
}

/**
 * Takes this PC off `account`'s list at the account service (POST /v1/pcs/{server_id}/leave), by the proof only the PC
 * itself makes (POST /api/account/pc-proof): no sign-in is needed, and for 30 days only the PC's own `ovis login` lists
 * it again. False where it did not happen: a service from before that route, the service off or away.
 */
async function leaveListing(account: string): Promise<boolean> {
  const service = accountServiceOrigin(env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE);
  if (service === null) return false;
  try {
    const headers: Record<string, string> = { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1", origin: serverOrigin() };
    if ((env["OVIS_TOKEN"] ?? "") !== "") headers["authorization"] = `Bearer ${env["OVIS_TOKEN"]}`;
    const proved = await serverFetch("/api/account/pc-proof", { method: "POST", headers, body: "{}", signal: AbortSignal.timeout(15_000) });
    if (!proved.ok) return false;
    const proof = await proved.json() as { server_id?: unknown; challenge_id?: unknown; proof?: unknown };
    if (typeof proof.server_id !== "string" || !/^[0-9a-f]{32}$/.test(proof.server_id) || typeof proof.challenge_id !== "string" || typeof proof.proof !== "string") return false;
    // never followed: a redirect would carry the proof to another origin
    const left = await fetch(`${service}/v1/pcs/${proof.server_id}/leave`, {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ server_id: proof.server_id, account, challenge_id: proof.challenge_id, proof: proof.proof }),
    });
    return left.status === 204;
  } catch { return false; }
}

async function withLogoutIo(run: (io: Pick<import("./plugin-logout.ts").LogoutIo, "out" | "terminal" | "platform" | "ask" | "send">) => Promise<number>): Promise<number> {
  const { askRecovery } = await import("../host/account/recovery.ts");
  const { createInterface } = await import("node:readline/promises");
  const lines = process.stdin.isTTY === true ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    return await run({
      out: (text) => process.stdout.write(text),
      terminal: lines !== null,
      platform: process.platform,
      ask: (question) => lines === null ? Promise.resolve("") : lines.question(question),
      send: (request, timeoutSeconds) => askRecovery(runningStateDir(APP_STATE_DIR), request, timeoutSeconds),
    });
  } finally { lines?.close(); }
}

/** Plain `ovis`: the terminal screen where a person sits at a terminal and a core runs (runBareTui, above). A script, a
 * pipe or no core gets `status`, as every release gave it. */
