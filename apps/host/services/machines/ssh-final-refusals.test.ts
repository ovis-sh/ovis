import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_ROSTER_MS, sshAway } from "../../../../packages/protocol/ssh-failure.ts";
import { pcLinks } from "../../../../packages/protocol/pc-links.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { BridgePins } from "./bridge-pins.ts";
import { bridgeTransport } from "./bridge-proof.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { BridgePortTaken, bridgeUnreachable, HERDR_TOO_OLD, HOME_REFUSALS, homeUnsafe, OWN_CHECK_RUNNING, OWN_OVIS_AWAY, OWN_OVIS_GONE, OWN_OVIS_UNANSWERED } from "./machine-setup.ts";
import { verificationFailure } from "./machines-parts.ts";
import { posixHost, refuseUnsafe, UNSUPPORTED_HOST } from "./remote-host.ts";

const descriptor = (patch: Partial<BridgeDescriptor>): BridgeDescriptor => ({ port: 1, token: "a".repeat(64), pid: 1, managed_remote: true, ...patch }) as BridgeDescriptor;
const channel = { bridge_key: exportPublicKey(generateKeyPair().publicKey), channel_port: 2 };
const thrown = (run: () => unknown): string => {
  try { run(); } catch (error) { return (error as Error).message; }
  throw new Error("nothing was refused");
};
const unreadablePins = (): string => {
  const root = mkdtempSync(join(tmpdir(), "ovis-pins-"));
  try { writeFileSync(join(root, "pins"), ""); return thrown(() => new BridgePins(join(root, "pins")).has("a".repeat(64))); }
  finally { rmSync(root, { recursive: true, force: true }); }
};

const pc = (error: string, failing_ms: number, patch: Partial<Machine> = {}): Machine =>
  ({ id: "lab", kind: "ssh", name: "Lab", enabled: true, state: "reconnecting", snapshot: null, target: { destination: "ann@lab" }, error, failing_ms, ...patch });

// uname, the machine, an empty home folder, the config folder, herdr
const NO_HOME = await posixHost.inspect({ run: async () => "Linux\nx86_64\n\n/.config\n\n" } as unknown as Parameters<typeof posixHost.inspect>[0])
  .then(() => { throw new Error("nothing was refused"); }, (error: Error) => error.message);

/** Each as the code that raises it words it: a reworded one that sshAway no longer knows fails here. */
const FINAL: readonly [string, () => string][] = [
  ["a home folder others can change, as the check printed it", () => thrown(() => refuseUnsafe(["HOMEUNSAFE /home/ann"]))],
  ...HOME_REFUSALS.map((why): [string, () => string] => [`a home folder it did not trust, for its reason: ${why}`, () => thrown(() => refuseUnsafe(["HOMEUNSAFE /home/ann", `HOMEWHY ${why}`]))]),
  ["a registration others can change", () => thrown(() => refuseUnsafe(["UNSAFE /home/ann/.ovis/bridges"]))],
  ["a command its check needs that is missing", () => thrown(() => refuseUnsafe(["NOTOOL awk", "HOMEUNSAFE /home/ann"]))],
  ["a protected bridge that offers no protection now", () => thrown(() => bridgeTransport(descriptor({}), { channelPinned: true } as never))],
  ["a protected bridge registered in the old folder", () => thrown(() => bridgeTransport(descriptor({ ...channel, legacy: true }), { channelPinned: false } as never))],
  ["a system Ovis does not run on", () => UNSUPPORTED_HOST],
  ["this PC's own record of protected connections, unreadable", unreadablePins],
  ["an installed herdr that is too old", () => HERDR_TOO_OLD],
  ["an SSH config that opens forwards of its own", () => "The SSH config for lab sets LocalForward, RemoteForward or DynamicForward, which the web UI on Windows cannot switch off. Use a host alias without them."],
  ["a Linux or macOS account whose home folder cannot be read, as the check answers it", () => NO_HOME],
  ["a Windows account without its folders", () => "The SSH account's profile directory (%USERPROFILE%) could not be read on this PC"],
  ["a server key that changed", () => "@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@\nHost key for lab has changed and you have requested strict checking.\nHost key verification failed."],
  ["a sign-in the PC refused", () => "ann@lab: Permission denied (publickey)."],
  ["an agent whose keys were all refused", () => "Received disconnect from 10.0.0.2 port 22:2: Too many authentication failures\nDisconnected from 10.0.0.2 port 22"],
];
const PASSING: readonly [string, () => string][] = [
  ["herdr not running there (one that restarts passes)", () => verificationFailure(500, { error: { code: "socket_missing" } })],
  ["herdr not answering there", () => verificationFailure(500, { error: { code: "connect_failed" } })],
  ["a bridge that does not answer", () => bridgeUnreachable(descriptor({}), new Error("reset"))],
  ["the PC's own Ovis that does not answer", () => bridgeUnreachable(descriptor({ managed_remote: false }), new Error("reset"))],
  ["another program on the forward's port, which the next try leaves", () => new BridgePortTaken().message],
  ...[OWN_OVIS_AWAY, OWN_OVIS_GONE, OWN_OVIS_UNANSWERED, OWN_CHECK_RUNNING, "Remote herdr unavailable (503)", "SSH port forward timed out", "SSH bridge connection interrupted",
    "Bridge did not start. Check ~/.ovis/bridges/bridge.log on the PC."].map((words): [string, () => string] => [words, () => words]),
];

describe("an SSH PC Ovis refused for good", () => {
  it.each(FINAL)("keeps its reason however long it goes on: %s", (_name, words) => {
    expect([0, NO_ROSTER_MS - 1, NO_ROSTER_MS, 3_600_000].map((ms) => sshAway(pc(words(), ms)))).toEqual(["refused", "refused", "refused", "refused"]);
  });
  it.each(PASSING)("is not one whose next try may get in: %s", (_name, words) => {
    expect([0, NO_ROSTER_MS].map((ms) => sshAway(pc(words(), ms)))).toEqual([null, "unresponsive"]);
  });
  it.each([
    "ssh: connect to host lab port 22: Connection refused", "ssh: connect to host lab port 22: Connection timed out", "ssh: Could not resolve hostname lab: Name or service not known",
    "Warning: Identity file /home/ann/.ssh/id_work not accessible: Permission denied.\r\nssh: connect to host lab port 22: No route to host",
  ])("is not one ssh could not reach: %s", (words) => {
    expect([0, NO_ROSTER_MS].map((ms) => sshAway(pc(words, ms)))).toEqual(["unreachable", "unreachable"]);
  });
  it("is one herdr saved too, and none while it waits on a person, updates, or is turned off", () => {
    const words = homeUnsafe("/home/ann");
    expect(sshAway(pc(words, 0, { herdr_profile_id: "p1" }))).toBe("refused");
    for (const patch of [{ enabled: false }, { state: "connected" }, { action_required: "setup" }, { updating: { job_id: "j", step: "upload", progress: null } }] as Partial<Machine>[]) {
      expect(sshAway(pc(words, 60_000, patch))).toBeNull();
    }
  });
  it("is told to other devices in the words they already read, never its reason, which names a folder there", () => {
    const [link] = pcLinks([pc(homeUnsafe("/home/ann"), 0)], []).links;
    expect(link?.away).toBe("unresponsive");
    expect(JSON.stringify(link)).not.toContain("/home/ann");
  });
});
