/**
 * A PC's preparation over SSH (MachineManager.prepare): find or choose the server it reaches there, ask for and run what
 * it needs installed or updated, start a bridge where none answers, and verify the one it keeps. The manager's state and
 * steps come through PrepareManager, read each time they are used.
 */
import { BRIDGE_PROTOCOL, type BridgeIdentity, type FoundHerdrSession, type FoundOvis, OWN_UPDATE_OFFER, REMOTE_BUNDLE_VERSION, type RemoteOvis, type SetupJob, type SetupProgress, type SetupStepCode, type SshTarget } from "../../../../packages/protocol/machines.ts";
import type { JobState, Runtime } from "./machines.ts";
import { sshClient, SshConnection } from "./ssh.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import type { ownUpdateOffer } from "./own-update.ts";
import { detectHost, HERDR_INSTALL_CMD, installLockOwner, type RemoteHost } from "./remote-host.ts";
import { independentBridge, MachineActionRequired, newerBridge, newerBundle, OWN_CHECK_RUNNING, OWN_OVIS_AWAY, OWN_OVIS_GONE, OWN_OVIS_UNANSWERED } from "./machine-setup.ts";
import { sameSshSession } from "./herdr-profiles.ts";
import { shellQuote } from "../access/machine-security.ts";
import { coreSocketConfined, ownedRegistration } from "./bridge-proof.ts";
import { parseFoundHerdrSessions, throwawayPath, validHerdrSocket } from "../../herdr-host/herdr-discovery.ts";
import { isCoreAdapterSocket } from "../../herdr-core/pipe.ts";
import { installPlanFor } from "./pc-install.ts";
import { join } from "node:path";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { WAITING_FOR_WINDOWS_LOGIN } from "../../herdr-host/windows-herdr-start.ts";

/** what a verified bridge answers: its tunnel's endpoint and what it says of itself */
export type VerifiedBridge = { endpoint: { url: string; token: string }; identity: BridgeIdentity };

/** What a PC's preparation asks of the manager (MachineManager.prepare): its state and steps, each read when used. */
export interface PrepareManager {
  readonly stopped: boolean;
  readonly previewProfile: boolean;
  readonly sshDir: string;
  readonly stateDir: string;
  readonly machines: ReadonlyMap<string, Runtime>;
  stage(job: JobState, phase: SetupJob["phase"], step: SetupStepCode | string): void;
  verify(ssh: SshConnection, descriptor: BridgeDescriptor, expectedSocket: string, forReplacement?: boolean, discover?: boolean): Promise<VerifiedBridge>;
  progress(job: JobState, stage: SetupProgress["stage"], done: number, total: number | null): void;
  ownOffer(ssh: SshConnection, descriptor: BridgeDescriptor, target: SshTarget, signal?: AbortSignal): ReturnType<typeof ownUpdateOffer>;
  wait(job: JobState): Promise<string>;
  runOwnUpdate(job: JobState, ssh: SshConnection, host: RemoteHost, descriptor: BridgeDescriptor, expectedSocket: string, offer: RemoteOvis): Promise<BridgeDescriptor>;
  mayManageBridge(runtime: Runtime): boolean;
  cancelJob(id: string, timedOut?: boolean, asked?: boolean): void;
  pause(signal?: AbortSignal): Promise<void>;
}

export const ACCOUNT_ADD_BRIDGE_ONLY = "That PC runs only a bridge this app started, not Ovis of its own. Install Ovis on it, then add it to your account.";

export const ACCOUNT_ADD_NO_OVIS = "Ovis is not running on that PC. Install it there, then add it to your account.";

export const ACCOUNT_ADD_WINDOWS = "Adding a Windows PC to your account over SSH is not supported yet. Add it with the number on its Ovis page.";

const PREVIEW_LEAVES_OWN_OVIS = "This PC runs its own Ovis, which this preview app leaves alone: it neither connects to that Ovis nor updates it. Use the released Ovis app for this PC.";

/** A PC's own Ovis offered as a choice: its loopback port and whether it is newer than this app tell apart two on one PC. */
const foundOvis = (descriptor: BridgeDescriptor, bundleVersion: unknown): FoundOvis => ({
  socket_path: descriptor.socket_path, runtime: "herdr-core",
  ...(Number.isInteger(descriptor.port) && descriptor.port >= 1 && descriptor.port <= 65535 ? { port: descriptor.port } : {}),
  ...(newerBundle(bundleVersion) ? { newer_than_app: true as const } : {}),
});

/** the chosen Ovis serves its herdr-core from a socket that is not the SSH account's own (coreSocketConfined): never used */
const OWN_OVIS_SOCKET_REFUSED = "The Ovis chosen on this PC serves herdr-core from a socket that is not this SSH account's own, so it was not used. Choose again, or start a new herdr here.";

const ownUpdateOffered = (offer: RemoteOvis): string => `${OWN_UPDATE_OFFER}${offer.version ? ` v${offer.version}` : ""}, older than this app. Update it${offer.latest_version ? ` to v${offer.latest_version}` : ""} to reconnect; it updates itself, and herdr sessions keep running.`;

const ownUpdateRefused = (offer: RemoteOvis): string => `${independentBridge(REMOTE_BUNDLE_VERSION)} It cannot be updated from here: ${offer.reason}`;

export async function prepareRun(manager: PrepareManager, runtime: Runtime, job?: JobState): Promise<void> {
  const generation = runtime.generation;
  const ssh = runtime.ssh!;
  const target = job?.public.target ?? runtime.machine.target!;
  const session = target.session;
  const moving = !!job && (!sameSshSession(target, runtime.machine.target!) || target.herdr_socket !== runtime.machine.target!.herdr_socket || target.own_ovis !== runtime.machine.target!.own_ovis);
  const learnServer = (seen: Pick<BridgeDescriptor, "managed_remote">, verified = false) => {
    if (runtime.generation !== generation || job?.abort.signal.aborted || manager.stopped) return;
    // A descriptor is a hint, not a transfer of an independent server's ownership.
    // Keep that server's retry guard until a managed successor actually answers.
    if (seen.managed_remote && !verified) return;
    const own = seen.managed_remote ? null : { ...target };
    if (moving) runtime.move!.ownOvisAt = own;
    else if (own) runtime.ownOvisAt = own; else delete runtime.ownOvisAt;
  };
  const ownRefused = (offer: RemoteOvis, refusal: MachineActionRequired, update: JobState) => {
    const left: RemoteOvis | null = refusal.newerServer ? null : { ...offer, version: null, latest_version: null, updatable: false, reason: refusal.message };
    update.public.remote_ovis = left;
    if (runtime.generation === generation && !moving) runtime.machine.remote_ovis = left;
  };
  const { host, inspection } = await detectHost(ssh, session, target.herdr_socket);
  // the owner's socket an account add needs is POSIX only (apps/host/account/recovery.ts); a Windows PC adds itself by its number
  if (job?.accountAdd && host.kind !== "posix") throw new MachineActionRequired(ACCOUNT_ADD_WINDOWS, "setup");
  if (job) job.defaultSocket = !session && !!target.herdr_socket && inspection.expectedSocket === inspection.defaultSocket;
  // the account's herdr sessions by the confined rule (apps/host/herdr-host/herdr-discovery.ts), for when no Ovis there lists them
  // listedHere: that PC could list them: only this app's runtime there applies the rule (without one, none are listed)
  let listedHere = false;
  const localSessions = async () => {
    let sessions: FoundHerdrSession[] = [];
    try { sessions = await host.discoverSessions?.(ssh, inspection) ?? []; listedHere = !!host.discoverSessions && inspection.bundleReady; }
    catch (error) {
      if (!(error instanceof Error) || !ssh.connected()) throw error;
      // A bundle that cannot run discovery, or an answer that does not parse, leaves no verified choices, but still
      // requires the owner.
      sessions = [];
    }
    if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
    return sessions;
  };
  const coreUnavailable = async () => new MachineActionRequired(OWN_OVIS_GONE, "choose_herdr", false, await localSessions());
  // the chosen Ovis is gone: a reconnect (or an update that asks nobody) waits for it, starting nothing in its place; a
  // setup the user started in its dialog gets the choice at once
  const ownOvisGone = async () => !job || job.auto ? new Error(OWN_OVIS_GONE) : await coreUnavailable();
  // the chosen Ovis, proven this account's and live, did not prove what it is (no answer, an HTTP error): it still runs,
  // and stays the choice it was. A reconnect (or an update that asks nobody) waits for it, starting nothing: right after a
  // reboot it may answer before its core adapter is ready. A setup the user started gets the choice at once
  const chosenOvisFailed = async () => !job || job.auto ? new Error(OWN_OVIS_UNANSWERED)
    : new MachineActionRequired(OWN_OVIS_UNANSWERED, "choose_herdr", false, await localSessions(), [{ socket_path: target.own_ovis!, runtime: "herdr-core" }]);
  if (job && host.kind === "windows") job.public.windows_startup = moving || !manager.machines.has(runtime.machine.id);
  const { platform } = inspection;
  let expectedSocket = inspection.expectedSocket;
  if (target.own_ovis && manager.previewProfile) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
  if (target.own_ovis && host.kind !== "posix") throw new MachineActionRequired("Choosing this PC's Ovis server over SSH requires Linux or macOS", "setup");
  const candidates = manager.previewProfile ? [] : inspection.descriptors.filter((d) => d?.managed_remote === false && typeof d.socket_path === "string" && d.socket_path !== expectedSocket);
  // what already serves the expected socket (a live bridge registered for it, or herdr answering there) is connected as
  // before: a saved PC that reconnects to it is never stopped by a choice nobody asked for.
  const servedAlready = async (): Promise<false | "bridge" | "herdr" | "socket"> => {
    for (const d of inspection.descriptors) if (d.socket_path === expectedSocket && Number.isSafeInteger(d.pid) && d.pid > 0 && await host.alive(ssh, d.pid)) return "bridge";
    const status = await host.chosenSocketStatus?.(ssh, inspection, expectedSocket);
    if (status !== null && status !== undefined) return status === "usable" && "herdr";
    return (await ssh.run(`s=${shellQuote(expectedSocket)}; test ! -L "$s" && test -S "$s" && test "$(stat -c %u "$s" 2>/dev/null || stat -f %u "$s")" = "$(id -u)" && echo served || true`)).trim() === "served" && "socket";
  };
  // The core adapter is not a TUI socket. Discover the account's own registered Ovis and prove
  // its loopback endpoint before offering it; an explicit selection is checked anew on each try.
  // Unasked, it is offered only in a setup the user started: a reconnect (or an update that asks nobody) of a PC saved
  // without an Ovis chosen connects as before, whatever runs beside it (its herdr may answer with no bridge in front yet)
  const asked = !!job && !job.auto;
  // an account add looks for that PC's own Ovis whether or not the PC was added here before
  const adding = asked && !job.fromInstall && (job.accountAdd !== undefined || !manager.machines.has(runtime.machine.id));
  if (host.kind === "posix" && !target.herdr_socket && !target.start_new_herdr && (target.own_ovis || asked && candidates.length > 0 && (adding || !await servedAlready()))) {
    const found: FoundOvis[] = [];
    const sessions = new Map<string, FoundHerdrSession>();
    let answered = false, unlisted = false, named = false;
    if (target.own_ovis) {
      const chosen = inspection.descriptors.find((d) => d?.managed_remote === false && d.socket_path === target.own_ovis);
      if (!chosen || !Number.isSafeInteger(chosen.pid) || chosen.pid <= 0 || !await host.alive(ssh, chosen.pid)) throw await ownOvisGone();
    }
    for (const candidate of inspection.descriptors) {
      if (candidate?.managed_remote !== false || typeof candidate.socket_path !== "string") continue;
      if (target.own_ovis && candidate.socket_path !== target.own_ovis) continue;
      if (!target.own_ovis && candidate.socket_path === expectedSocket) continue;
      let owned = false;
      try {
        owned = await ownedRegistration(ssh, candidate);
        if (!owned) continue;
        const proved = await manager.verify(ssh, candidate, candidate.socket_path, true, true);
        if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
        if (proved.identity.pid !== candidate.pid || proved.identity.managed_remote !== false || proved.identity.herdr.runtime !== "herdr-core") continue;
        found.push(foundOvis(candidate, proved.identity.bundle_version));
        answered = true;
        const listed = proved.identity.found_herdr_sessions;
        if (listed === undefined) unlisted = true;
        else { if (listed.length) for (const row of parseFoundHerdrSessions(listed, inspection.home)) sessions.set(row.socket_path, row); named = true; }
      } catch (error) {
        if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw error;
        // A stale or inaccessible registration grants no connection and no permission to start anything. A live one of
        // this account's whose identity could not be established right now (no answer, an HTTP error) stays a choice: it
        // is neither dropped nor replaced by a new herdr. Only one proven not owned or not live is dropped (above).
        // Unasked, its runtime is told by its socket: a TUI herdr's ends in /herdr.sock, the core adapter's never does.
        // Only the core adapter's own name (isCoreAdapterSocket) is one: any other could never be connected to
        if (owned && !validHerdrSocket(candidate.socket_path) && isCoreAdapterSocket(candidate.socket_path)) { found.push(foundOvis(candidate, candidate.bundle_version)); unlisted = true; }
      }
    }
    if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
    const offer = async (message: string) => {
      if (unlisted) for (const row of await localSessions()) sessions.set(row.socket_path, row);
      return new MachineActionRequired(message, "choose_herdr", false, [...sessions.values()], found);
    };
    if (target.own_ovis) {
      if (!found.length) throw await coreUnavailable();
      if (!answered) throw !job || job.auto ? new Error(OWN_OVIS_UNANSWERED) : await offer(OWN_OVIS_UNANSWERED);
      expectedSocket = target.own_ovis;
    } else if (adding && answered && found.length === 1 && !session) {
      // A PC added beside its one answering Ovis connects to it, whatever else runs there, with nothing to choose: a herdr
      // session instead is named under the dialog's advanced settings
      target.own_ovis = found[0]!.socket_path;
      expectedSocket = target.own_ovis;
    } else if (found.length) {
      const choice = answered ? "Choose this PC's Ovis server or a running herdr session." : OWN_OVIS_UNANSWERED;
      const served = adding && await servedAlready();
      if (!served) throw await offer(choice);
      if (unlisted) { for (const row of await localSessions()) sessions.set(row.socket_path, row); unlisted = false; }
      if (served === "socket" && !sessions.has(expectedSocket)) {
        if (named) throw await offer(choice);
        // Not beside an Ovis that does not answer: that PC connects as before. Nor for a session named in the dialog: only
        // the default session's socket is saved as herdr to start (job.defaultSocket), so the named one's row would save
        // the PC with that socket, and after that PC restarts its bridge would say the session no longer runs instead of
        // starting it by its name
        if (!session && answered && !listedHere) {
          // the default session is asked about too, though a throwaway one is not listed
          if (!throwawayPath(expectedSocket, inspection.home)) sessions.set(expectedSocket, { socket_path: expectedSocket, label: "Default session" });
          throw await offer(choice);
        }
      }
      if (sessions.has(expectedSocket)) throw await offer(choice);
    }
  }
  const offered = { remote_ovis: runtime.machine.remote_ovis, installFix: runtime.installFix, remoteRevision: runtime.remoteRevision };
  if (!moving) { runtime.machine.remote_ovis = null; runtime.remoteRevision = undefined; runtime.installFix = undefined; }
  let { herdrPath } = inspection;
  if (herdrPath && !target.own_ovis) {
    const version = await host.herdrVersion(ssh, herdrPath);
    const match = /herdr (\d+)\.(\d+)\.(\d+)/.exec(version);
    if (!match || Number(match[1]) === 0 && Number(match[2]) < 9) throw new Error("The installed herdr is incompatible. Update it explicitly to 0.9+ before connecting; it was left unchanged.");
  }
  const descriptors = inspection.descriptors.filter((d) => d.socket_path === expectedSocket);
  let descriptor = descriptors.find((d) => d.bridge_protocol === BRIDGE_PROTOCOL && d.bundle_version === REMOTE_BUNDLE_VERSION) ?? descriptors[0];
  // a descriptor whose bridge is gone (a crash, a reboot, a Windows kill): the next bridge
  // replaces it, but until then it is still the first one listed
  let stalePid: number | null = null;
  if (descriptor) {
    if (!Number.isInteger(descriptor.pid) || descriptor.pid < 1) throw new Error("Invalid bridge process identity");
    learnServer(descriptor);
    if (!(await host.alive(ssh, descriptor.pid))) { stalePid = descriptor.pid; descriptor = undefined; }
  }
  // a live bridge for a chosen socket is reused only once the PC verifies that socket by the rule its bridge applies
  // (this account's, a socket and no link, inside its herdr dirs, answering). Otherwise it is never taken: the bridge
  // started below checks the socket again and says why
  if (descriptor && target.herdr_socket && host.kind !== "windows" && await host.chosenSocketStatus?.(ssh, inspection, target.herdr_socket) !== "usable") {
    stalePid = descriptor.pid;
    descriptor = undefined;
  }
  if (target.own_ovis && !descriptor) throw await ownOvisGone();
  if (manager.previewProfile && descriptor && !descriptor.managed_remote) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
  // an account add lands only on that PC's own Ovis: never on a bridge this app runs there, nor one it would install
  // or start in its place (nothing below installs or starts anything for it)
  if (job?.accountAdd && descriptor?.managed_remote !== false) {
    throw descriptor !== undefined || inspection.descriptors.some((d) => d.managed_remote === true)
      ? new MachineActionRequired(ACCOUNT_ADD_BRIDGE_ONLY, "setup")
      : new MachineActionRequired(ACCOUNT_ADD_NO_OVIS, "install_ovis");
  }
  // The PC's own Ovis is away (#2047): the PC waits for it, as for a PC that cannot be reached, and nothing of this
  // app's is installed or started in its place, by a reconnect or by an update that asks nobody. Only a setup the
  // user reviews in its dialog may start this app's bridge there.
  if (!descriptor && runtime.ownOvisAt && sameSshSession(runtime.ownOvisAt, target) && (!job || job.auto)) {
    if (!moving && offered.installFix) { runtime.machine.remote_ovis = offered.remote_ovis ?? null; runtime.installFix = offered.installFix; runtime.remoteRevision = offered.remoteRevision; }
    throw new Error(OWN_OVIS_AWAY);
  }
  let update = job?.update === true;
  let currentBridge: VerifiedBridge | undefined;
  if (descriptor && update && descriptor.bridge_protocol === BRIDGE_PROTOCOL && descriptor.bundle_version === REMOTE_BUNDLE_VERSION) {
    try { currentBridge = await manager.verify(ssh, descriptor, expectedSocket); }
    catch (error) {
      if (target.own_ovis && !(error instanceof MachineActionRequired)) throw await chosenOvisFailed();
      if (error instanceof MachineActionRequired && error.action === "update_bridge") {
        throw new MachineActionRequired("The running bridge is incompatible with this app. Another app may have reconnected with a different version. Update or disconnect the other app, then reconnect here. The remote bridge was left running.", "bridge_conflict");
      }
      throw error;
    }
    update = false;
  }
  // Automatic updates can install the bundle before the later stop/replacement
  // verification. A managed descriptor cannot grant those writes over a remembered
  // independent server: verify the live successor first, without discarding its guard.
  if (runtime.ownOvisAt && sameSshSession(runtime.ownOvisAt, target) && descriptor?.managed_remote
    && (update || descriptor.bridge_protocol !== BRIDGE_PROTOCOL || descriptor.bundle_version !== REMOTE_BUNDLE_VERSION)) {
    const owner = await manager.verify(ssh, descriptor, expectedSocket, true);
    if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
    if (owner.identity.managed_remote === false) throw new MachineActionRequired(independentBridge(owner.identity.bundle_version), "setup", newerBundle(owner.identity.bundle_version));
    if (owner.identity.managed_remote !== true || owner.identity.pid !== descriptor.pid) throw new Error("Bridge process verification failed; no update was authorized");
    if (newerBundle(owner.identity.bundle_version)) throw new MachineActionRequired(newerBridge(owner.identity.bundle_version), "bridge_conflict", true);
  }
  if (descriptor && descriptor.managed_remote && newerBundle(descriptor.bundle_version)) throw new MachineActionRequired(newerBridge(descriptor.bundle_version), "bridge_conflict");
  // an older one may update itself: asked through its own updater, never by replacing its files
  let ownUpdate: RemoteOvis | undefined;
  if (descriptor && (update || descriptor.bridge_protocol !== BRIDGE_PROTOCOL || descriptor.bundle_version !== REMOTE_BUNDLE_VERSION)) {
    if (!descriptor.managed_remote) {
      if (newerBundle(descriptor.bundle_version)) throw new MachineActionRequired(independentBridge(descriptor.bundle_version), "setup");
      const { revision: offeredRevision, fix, ...offer } = await manager.ownOffer(ssh, descriptor, target, job?.abort.signal);
      if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
      if (!moving) { runtime.machine.remote_ovis = offer; runtime.remoteRevision = offeredRevision; runtime.installFix = installPlanFor(fix, host.kind, descriptor.pid, target, descriptor.token, descriptor.socket_path); }
      if (job) { job.public.remote_ovis = offer; job.offeredRevision = offeredRevision; }
      if (!offer.updatable) throw offer.reason === OWN_CHECK_RUNNING ? new Error(OWN_CHECK_RUNNING) : new MachineActionRequired(ownUpdateRefused(offer), "setup");
      if (!update) throw new MachineActionRequired(ownUpdateOffered(offer), "update_bridge", false, undefined, undefined, { code: "own_ovis_older", version: offer.version, target: offer.latest_version });
      ownUpdate = offer;
      update = false;
      if (job) job.own = true;
    } else if (!update) throw new MachineActionRequired("This PC runs a bridge from a different version. Update the bridge to reconnect; herdr sessions keep running.", "update_bridge");
  }
  const hasBundle = inspection.bundleReady;
  if (!descriptor && !hasBundle && inspection.bundleOlder && !job) throw new MachineActionRequired("This PC has the bridge runtime of a different version. Update the bridge to reconnect; herdr sessions keep running.", "update_bridge");
  const installs: string[] = [];
  if (ownUpdate) installs.push(`Ask this PC's own Ovis to install its update${ownUpdate.latest_version ? ` v${ownUpdate.latest_version}` : ""} through its own updater, then reconnect (herdr sessions keep running)`);
  if (update) installs.push("Download and verify the bridge runtime, then restart this bridge (herdr sessions keep running)");
  if (!descriptor && !hasBundle) installs.push(host.bundleDescription);
  if (!descriptor && !herdrPath) installs.push(host.installHerdr ? `herdr 0.9.3 through its own installer (${HERDR_INSTALL_CMD})` : "Bundled herdr 0.9.3 (existing installations are preserved)");
  if (!descriptor && job) installs.push("Start the loopback bridge and, only if absent, the herdr daemon");
  // an account add enrolls no key of this app's on that PC
  if (ssh.usedSecret && !job?.accountAdd) installs.push("Register a dedicated SSH public key for automatic reconnection");
  if (installs.length) {
    if (!job) throw new MachineActionRequired("Remote setup needs approval. Use Reconnect / setup on this PC.", "setup");
    job.public.installations = installs;
    // an automatic bridge update was approved by the app update (or the tap that started it)
    if (!job.auto) {
      manager.stage(job, "approval", { code: "review" });
      await manager.wait(job);
    }
    job.installationApproved = update || !descriptor;
    if (update || !descriptor && !hasBundle) { manager.stage(job, "installing", { code: "install_bundle", platform }); await host.installBundle(ssh, platform, job.abort.signal, { cacheDir: join(manager.stateDir, "bundles"), owner: installLockOwner(manager.stateDir, target), onProgress: (stage, done, total) => manager.progress(job, stage, done, total) }); }
    if (!descriptor && !herdrPath && host.installHerdr) { manager.stage(job, "installing", { code: "install_herdr" }); herdrPath = await host.installHerdr(ssh); }
    if (ssh.usedSecret && !job.accountAdd) {
      manager.stage(job, "installing", { code: "register_key" });
      const path = join(manager.sshDir, runtime.machine.id);
      if (!existsSync(path)) {
        // Generate privately until the job still owns this destination. A cancelled job
        // must neither publish a late key nor delete a replacement job's credentials.
        const directory = mkdtempSync(join(manager.sshDir, "keygen-"));
        const temporary = join(directory, "key");
        try {
          const keygen = Bun.spawn([sshClient().keygen, "-q", "-t", "ed25519", "-N", "", "-C", `ovis:${runtime.machine.id}`, "-f", temporary], { stdout: "ignore", stderr: "pipe" });
          if (await keygen.exited !== 0) throw new Error("Could not generate the dedicated SSH key");
          if (job.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
          renameSync(temporary + ".pub", path + ".pub");
          renameSync(temporary, path);
        } finally { rmSync(directory, { recursive: true, force: true }); }
      }
      chmodSync(path, 0o600);
      const publicKey = readFileSync(path + ".pub", "utf8").trim();
      await host.authorizeKey(ssh, "no-agent-forwarding,no-X11-forwarding,no-pty " + publicKey);
      // A separate master proves the new key actually works without a password.
      const proof = new SshConnection({ ...target, identity_file: path }, manager.sshDir, path, true);
      try { await proof.start(); await (host.kind === "windows" ? proof.runPowerShell("Write-Output ok") : proof.run("true")); } finally { proof.close(); }
    }
  }
  if (ownUpdate && job && descriptor) {
    try { descriptor = await manager.runOwnUpdate(job, ssh, host, descriptor, expectedSocket, ownUpdate); }
    catch (error) {
      if (error instanceof MachineActionRequired) ownRefused(ownUpdate, error, job);
      throw error;
    }
  }
  if (update && job && descriptor) {
    if (!descriptor.managed_remote) throw new Error("This socket uses an independently managed web server. Update it through its own Settings; it was left running.");
    const verified = await manager.verify(ssh, descriptor, expectedSocket, true);
    if (verified.identity.managed_remote !== true || verified.identity.pid !== descriptor.pid) throw new Error("Bridge process verification failed; no process was stopped");
    if (newerBundle(verified.identity.bundle_version)) throw new MachineActionRequired(newerBridge(verified.identity.bundle_version), "bridge_conflict");
    if (job.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
    manager.stage(job, "starting", { code: "restart_bridge" });
    manager.progress(job, "restart", 0, null);
    await host.stop(ssh, descriptor.pid);
    const deadline = Date.now() + 10_000;
    while (await host.alive(ssh, descriptor.pid)) {
      if (job.abort.signal.aborted || manager.stopped) throw new Error("Setup cancelled");
      if (Date.now() >= deadline) throw new Error("The old bridge did not stop; retry the update after checking it on the PC");
      await Bun.sleep(100);
    }
    stalePid = descriptor.pid;
    descriptor = undefined;
  }
  if (!descriptor && !manager.mayManageBridge(runtime) && !job) throw new MachineActionRequired("The saved herdr machine needs a web bridge. Set it up here; the SSH address and session are already filled in.", "setup");
  if (!descriptor) {
    if (job?.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
    if (job) manager.stage(job, "starting", { code: "start_bridge" });
    let notice: string | null = null;
    let waitingForLogin = false;
    do {
      if (job?.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
      const headless = job?.headlessStart === true;
      if (job) job.headlessStart = false;
      await host.start(ssh, { session, herdrPath, inspection, ...(headless ? { headless: true } : {}), ...(target.herdr_socket ? { herdr_socket: target.herdr_socket } : {}), ...(target.start_new_herdr ? { start_new_herdr: true } : {}) });
      notice = null;
      // Windows allows 30 seconds for the desktop launcher, then 30 for herdr
      // readiness. Leave a further ten seconds for bridge registration.
      const pollLimit = host.kind === "windows" ? 280 : 40;
      for (let i = 0; i < pollLimit; i++) {
        if (job?.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
        descriptor = (await host.descriptors(ssh)).find((d) => d.socket_path === expectedSocket && d.pid !== stalePid);
        // a PC's own Ovis that registered there meanwhile is not the bridge started here: a preview leaves it alone
        if (descriptor && manager.previewProfile && !descriptor.managed_remote) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
        if (descriptor) break;
        const found = await host.foundSessions?.(ssh, inspection);
        if (found?.gone) throw new MachineActionRequired("The herdr session chosen for this PC is no longer running. Start it on that PC and reconnect, or choose again.", "choose_herdr", false, found.sessions);
        // a startup the PC stopped for sessions found there: those it may offer (none, past the test sessions) or a new herdr
        if (found) throw new MachineActionRequired("A herdr session is already running on this PC. Choose it, or start a new one.", "choose_herdr", false, found.sessions);
        if (!headless) notice = await host.startupNotice?.(ssh, session) ?? null;
        if (notice) break;
        await Bun.sleep(250);
      }
      if (!descriptor && !headless && !notice) notice = await host.startupNotice?.(ssh, session) ?? null;
      const startupAction = notice === WAITING_FOR_WINDOWS_LOGIN ? "windows_login" : "windows_start_failed";
      if (notice && job?.auto && job.update) throw new MachineActionRequired(notice, startupAction);
      if (notice && job) {
        if (!waitingForLogin) {
          waitingForLogin = true;
          clearTimeout(job.timer);
          job.timer = setTimeout(() => manager.cancelJob(job.public.id, true), 600_000);
          job.timer.unref();
        }
        if (!job.headlessStart) {
          job.public.action_required = startupAction;
          if (!moving) { runtime.machine.action_required = startupAction; runtime.machine.error = notice; }
          manager.stage(job, "starting", notice);
        }
        do {
          await manager.pause(job.abort.signal);
          if (job.abort.signal.aborted || runtime.generation !== generation || manager.stopped) throw new Error("Setup cancelled");
        } while (job.public.action_required === "windows_start_failed");
      }
    } while (!descriptor && notice && job);
    if (!descriptor) {
      if (notice) throw new MachineActionRequired(notice, notice === WAITING_FOR_WINDOWS_LOGIN ? "windows_login" : "windows_start_failed");
      throw new Error(`Bridge did not start. Check ${host.logHint} on the PC.`);
    }
    if (job?.public.action_required === "windows_login" || job?.public.action_required === "windows_start_failed") job.public.action_required = null;
    if (runtime.machine.action_required === "windows_login" || runtime.machine.action_required === "windows_start_failed") runtime.machine.action_required = null;
  }
  learnServer(descriptor);
  let verified: VerifiedBridge;
  try { verified = currentBridge ?? await manager.verify(ssh, descriptor, expectedSocket); }
  catch (error) {
    if (ownUpdate && job && error instanceof MachineActionRequired) ownRefused(ownUpdate, error, job);
    if (target.own_ovis && !(error instanceof MachineActionRequired)) throw await chosenOvisFailed();
    throw error;
  }
  if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
  if (target.own_ovis) {
    try {
      if (verified.identity.pid !== descriptor.pid || verified.identity.managed_remote !== false || verified.identity.herdr.runtime !== "herdr-core" || !await ownedRegistration(ssh, descriptor)) throw await coreUnavailable();
    } catch (error) {
      if (error instanceof MachineActionRequired) throw error;
      throw await coreUnavailable();
    }
    // right before it is used, on every path here (a fresh try, a live server reused, a retry): the very socket it
    // reported is this account's own, in its own herdr-core folder. This app starts nothing for a chosen Ovis: that
    // server reaches its socket by this path itself, and since only the account (or root) can change a folder on it,
    // the socket checked here (its device and inode, as the server reported them just before) stays the one it uses
    if (!await coreSocketConfined(ssh, target.own_ovis, verified.identity.socket_id)) throw new MachineActionRequired(OWN_OVIS_SOCKET_REFUSED, "choose_herdr", false, await localSessions());
    if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
  }
  if (verified.identity.pid !== descriptor.pid) throw new Error("Bridge process verification failed; ownership was not changed");
  if (runtime.generation !== generation || manager.stopped || job?.abort.signal.aborted) throw new Error("Setup cancelled");
  learnServer(verified.identity, true);
  if (job?.accountAdd) {
    // proved over its own credential just now: the process registered there is that PC's own Ovis, not a bridge
    if (verified.identity.managed_remote !== false || descriptor.managed_remote !== false) throw new MachineActionRequired(ACCOUNT_ADD_BRIDGE_ONLY, "setup");
    job.accountAdd.remoteSocket = descriptor.recover_socket;
  }
  runtime.endpoint = verified.endpoint;
  if (moving) runtime.move!.herdr = verified.identity.herdr; else runtime.machine.herdr = verified.identity.herdr;
  if (job) job.public.runtime = verified.identity.herdr.runtime ?? "herdr";
}
