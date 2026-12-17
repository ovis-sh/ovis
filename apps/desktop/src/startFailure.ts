/**
 * Why the app's start failed, as one coded cause with one action (main.ts draws it on the connection screen with a
 * plain sentence; the raw words stay behind Details and in the log). The cause is read from the words the failing step
 * said: the bundle check, hc's start, the server's output, or the launch itself.
 */
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { DISK_FULL, NO_PERMISSION, WINDOWS_ACCESS_DENIED, WINDOWS_DISK_FULL } from "../../../packages/protocol/failure-causes.ts";
import { runProcess } from "../../../packages/protocol/desktop-process.ts";
import type { TextKey } from "./text.ts";

/** the step that failed: the bundle check, the core's start, the server's start, the launch around them, a server that stopped later */
export type StartStage = "bundle" | "core" | "server" | "launch" | "stopped";
export type StartCause = "port-in-use" | "other-instance" | "hc-missing" | "hc-failed" | "state-unwritable" | "disk-full" | "update-incomplete" | "server-crashed" | "server-slow" | "server-stopped" | "unknown";
/** the failure's one action, and `free-port`, which is only ever asked for from the screen's second button (requestedAction) */
export type StartAction = "retry" | "open-other" | "reinstall-hc" | "open-logs" | "free-port" | "report" | "reinstall-app";
const ACTIONS: readonly string[] = ["retry", "open-other", "reinstall-hc", "open-logs", "free-port", "report", "reinstall-app"] satisfies StartAction[];

/** the program listening on a port: its pid, its name, and its file where the system says it */
export interface PortHolder { pid: number; name: string; path: string | null }

export interface StartFailure {
  cause: StartCause;
  action: StartAction;
  /** the other Ovis's own address on this PC's loopback, as its refusal named it */
  other: string | null;
  /** the port the server could not take */
  port: number | null;
  /** the file or folder Ovis could not write */
  path: string | null;
  /** the program holding `port`, once looked up (withHolder): offered to be quit, never the action itself */
  holder: PortHolder | null;
}

const LOOPBACK_ADDRESS = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;
const OTHER_INSTANCE = /Another Ovis already serves this herdr-core|Another Ovis owns this state directory|An Ovis already runs on this state folder/;
const PORT_IN_USE = /Ovis cannot listen on \S+:(\d+): the port is in use/;
const READ_ONLY = /\bEROFS\b|read-only file system/i;
const FAILED_PATH = /\b(?:open|mkdir|rename|unlink|copyfile|write|access|chmod|scandir|rmdir|symlink|link) '([^']+)'/;
/**
 * hc that could not be run at all. Through bash's exec (runProcess on Linux and macOS) it exits 126 (not executable,
 * not a program for this system) or 127 (not there), in bash's words, translated with the system's language; where
 * Node runs it itself (Windows) its error is `spawn <path> ENOENT|EACCES`, the path with any spaces in it.
 */
const HC_UNRUNNABLE = /holds another hc|herdr-core did not start \(exit code 12[67]\)|^spawn .+ (?:ENOENT|EACCES)\s*$|\bENOEXEC\b|exec format error/im;
/** the line the server stopped on (index.ts says why it cannot start or listen), else its last: a warning before a crash is not the cause */
const DECISIVE = /^Ovis cannot (?:start|listen)\b.*$/gm;

function decisiveLine(detail: string): string {
  const said = detail.match(DECISIVE);
  if (said) return said.at(-1)!;
  return detail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}

/** The cause of a start that failed at `stage`, from the words it failed with, and the one action offered for it. */
export function classifyStart(stage: StartStage, detail: string, platform: NodeJS.Platform = process.platform): StartFailure {
  const coded = (cause: StartCause, action: StartAction, extra: Partial<StartFailure> = {}): StartFailure => ({ cause, action, other: null, port: null, path: null, holder: null, ...extra });
  // the server's output holds earlier lines it lived on: only the line it stopped on names the cause
  const words = stage === "server" ? decisiveLine(detail) : detail;
  if (DISK_FULL.test(words) || (platform === "win32" && WINDOWS_DISK_FULL.test(words))) return coded("disk-full", "retry");
  if (OTHER_INSTANCE.test(words)) {
    const named = /open at (\S+?)[.,]?(?:\s|$)/.exec(words)?.[1] ?? null;
    const other = named !== null && LOOPBACK_ADDRESS.test(named) ? named : null;
    return coded("other-instance", other === null ? "retry" : "open-other", { other });
  }
  const port = PORT_IN_USE.exec(words);
  // Try again starts on another free port (children.ts choosePort): it fixes this alone, and quits nothing
  if (port) return coded("port-in-use", "retry", { port: Number(port[1]) });
  if (stage === "bundle" || /The Ovis server could not run: spawn .+ ENOENT/.test(detail)) return coded("update-incomplete", "reinstall-app");
  if (/no herdr-core found: the app's own hc/.test(words) || (stage === "core" && HC_UNRUNNABLE.test(detail))) return coded("hc-missing", "reinstall-hc");
  if ((stage === "core" && /herdr-core did not start/.test(detail)) || /herdr-core did not answer|herdr-core was started but does not answer/.test(words)) {
    if (stage === "core" && platform === "win32" && WINDOWS_ACCESS_DENIED.test(detail)) return coded("state-unwritable", "retry");
    return coded("hc-failed", "open-logs");
  }
  if (NO_PERMISSION.test(words) || READ_ONLY.test(words)) return coded("state-unwritable", "retry", { path: FAILED_PATH.exec(words)?.[1] ?? null });
  if (/did not start within \d+ seconds/.test(detail)) return coded("server-slow", "retry");
  if (stage === "stopped") return coded("server-stopped", "retry");
  if (stage === "server" && /The Ovis server stopped \(/.test(detail)) return coded("server-crashed", "report");
  return coded("unknown", "report");
}

/** A busy port's holder, once found: named on the screen and offered to be quit, while Try again stays the action. */
export function withHolder(failure: StartFailure, holder: PortHolder | null): StartFailure {
  return failure.cause === "port-in-use" ? { ...failure, holder } : failure;
}

export interface ActRequest { action: StartAction; pid?: number }

/**
 * The action a click asked for, or null where it is not what the screen showed: the screen's one action, or the quit of
 * the very holder (by pid) its second button named. A screen that changed under the click (a holder found, another
 * failure) runs nothing.
 */
export function requestedAction(failure: StartFailure, request: unknown): StartAction | null {
  if (typeof request !== "object" || request === null) return null;
  const { action, pid } = request as { action?: unknown; pid?: unknown };
  if (typeof action !== "string" || !ACTIONS.includes(action)) return null;
  if (action === "free-port") return failure.holder !== null && pid === failure.holder.pid ? "free-port" : null;
  return action === failure.action ? failure.action : null;
}

type Text = (key: TextKey, values?: Record<string, string | number>) => string;

/** The failure's one plain sentence, its action's label, and the second button's label where a port's holder can be quit. */
export function failureWords(failure: StartFailure, text: Text): { sentence: string; action: string; quit: string | null } {
  const sentence = ((): string => {
    switch (failure.cause) {
      case "port-in-use": return failure.holder === null
        ? text("Another program took the port Ovis uses. Try again to start on another port.")
        : text("{name} took the port Ovis uses. Try again to start on another port.", { name: failure.holder.name });
      case "other-instance": return failure.other === null
        ? text("Another Ovis is already running on this computer. Quit it, then try again.")
        : text("Another Ovis is already running your terminals on this computer.");
      case "hc-missing": return text("herdr-core, which runs your terminals, is missing or damaged.");
      case "hc-failed": return text("herdr-core, which runs your terminals, did not start.");
      case "state-unwritable": return failure.path === null
        ? text("Ovis cannot write to its data folder. Check its permissions, then try again.")
        : text("Ovis cannot write to {path}. Check its permissions, then try again.", { path: failure.path });
      case "disk-full": return text("This computer's disk is full. Free up some space, then try again.");
      case "update-incomplete": return text("Some of Ovis's files are missing, maybe from an update that did not finish. Install Ovis again.");
      case "server-crashed": return text("The Ovis server stopped while it was starting.");
      case "server-slow": return text("The Ovis server took too long to start.");
      case "server-stopped": return text("The Ovis server stopped unexpectedly.");
      case "unknown": return text("Ovis could not start, for a reason it does not recognize.");
    }
  })();
  const action = ((): string => {
    switch (failure.action) {
      case "retry": case "free-port": return text("Try again");
      case "open-other": return text("Use the other Ovis");
      case "reinstall-hc": return text("Reinstall herdr-core");
      case "open-logs": return text("Open logs");
      case "report": return text("Report the problem");
      case "reinstall-app": return text("Download Ovis");
    }
  })();
  const quit = failure.holder === null ? null : text("Quit {name} (process {pid})…", { name: failure.holder.name, pid: failure.holder.pid });
  return { sentence, action, quit };
}

/** The question asked before a port's holder is quit: its program, pid and file, and what quitting it does on this system. */
export function quitPrompt(holder: PortHolder, text: Text, platform: NodeJS.Platform): { message: string; detail: string; confirm: string; cancel: string } {
  // Windows has no polite signal for another program: Node's kill is TerminateProcess there
  const how = platform === "win32" ? text("Windows closes it at once: anything unsaved in it is lost.") : text("It is asked to quit. Anything unsaved in it may be lost.");
  return {
    message: text("Quit {name} (process {pid})?", { name: holder.name, pid: holder.pid }),
    detail: holder.path === null ? how : `${text("Program: {path}", { path: holder.path })}\n${how}`,
    confirm: text("Quit {name}", { name: holder.name }),
    cancel: text("Cancel"),
  };
}

/** why an action did not go through: herdr-core not put back (or still not starting), or the port's holder that did not let go */
export type ActionRefusal = { refused: "reinstall-failed"; reason: string } | { refused: "port-held"; name: string };

export function refusalWords(refusal: ActionRefusal, text: Text): string {
  return refusal.refused === "reinstall-failed" ? text("Reinstalling herdr-core did not fix it.") : text("{name} did not quit, so the port is still in use.", { name: refusal.name });
}

export interface StartActionHost {
  retry: () => Promise<void>;
  openExternal: (url: string) => void;
  openLogs: () => void;
  reinstallCore: () => Promise<void>;
  holderOf: (port: number) => Promise<PortHolder | null>;
  /** asks the user before the holder is quit (quitPrompt); false when they cancel */
  confirmQuit: (holder: PortHolder) => Promise<boolean>;
  quit: (pid: number) => void;
  /** whether `port` is free within a moment of its holder being asked to quit */
  portFreed: (port: number) => Promise<boolean>;
  /** the start failure shown once a retry settled, or null where Ovis runs */
  lastFailure: () => StartFailure | null;
  facts: ReportFacts;
}

export interface ReportFacts { version: string; platform: string; home: string }

export const SITE = "https://ovis.sh/";
const ISSUES = "https://github.com/ovis-sh/ovis/issues/new";
const URL_MAX = 8_000;

/**
 * Runs `requested` (requestedAction) for the failure. A port is freed only from the very program the user saw named,
 * if it still holds the port and they confirm it.
 */
export async function runStartAction(failure: StartFailure, requested: StartAction, detail: string, host: StartActionHost): Promise<ActionRefusal | null> {
  switch (requested) {
    case "retry":
      await host.retry();
      return null;
    case "open-other":
      if (failure.other !== null && LOOPBACK_ADDRESS.test(failure.other)) host.openExternal(failure.other);
      return null;
    case "reinstall-hc": {
      try { await host.reinstallCore(); }
      catch (error) { return { refused: "reinstall-failed", reason: error instanceof Error ? error.message : String(error) }; }
      await host.retry();
      const again = host.lastFailure();
      return again !== null && (again.cause === "hc-missing" || again.cause === "hc-failed") ? { refused: "reinstall-failed", reason: "herdr-core still does not start after it was put back" } : null;
    }
    case "open-logs":
      host.openLogs();
      return null;
    case "free-port": {
      const named = failure.holder;
      const now = failure.port === null || named === null ? null : await host.holderOf(failure.port);
      if (named !== null && now !== null && now.pid === named.pid && now.name === named.name) {
        if (!await host.confirmQuit(now)) return null;
        try { host.quit(now.pid); } catch { return { refused: "port-held", name: now.name }; }
        if (!await host.portFreed(failure.port!)) return { refused: "port-held", name: now.name };
      }
      await host.retry();
      return null;
    }
    case "report":
      host.openExternal(reportUrl(failure, detail, host.facts));
      return null;
    case "reinstall-app":
      host.openExternal(SITE);
      return null;
  }
}

/**
 * A new issue naming the cause, the app's version and platform, and the raw words with the home folder written `~`,
 * cut from their start to fit an address. The user reads and edits it before it is sent.
 */
export function reportUrl(failure: StartFailure, detail: string, facts: ReportFacts): string {
  const address = (words: string) => {
    const url = new URL(ISSUES);
    url.searchParams.set("title", `Desktop app could not start (${failure.cause})`);
    url.searchParams.set("body", `Cause: ${failure.cause}\nOvis: ${facts.version}\nPlatform: ${facts.platform}\n\n\`\`\`\n${words}\n\`\`\`\n`);
    return url.href;
  };
  let words = facts.home.length > 1 ? detail.trim().replaceAll(facts.home, "~") : detail.trim();
  let url = address(words);
  while (url.length > URL_MAX && words.length > 0) {
    words = words.slice(Math.ceil(words.length / 5));
    url = address(`…${words}`);
  }
  return url;
}

/** The inodes of the sockets listening on `port` in a /proc/net/tcp or tcp6 table. */
export function listeningInodes(table: string, port: number): string[] {
  const inodes: string[] = [];
  for (const line of table.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    const local = fields[1]?.split(":").at(-1);
    if (fields[3] === "0A" && local !== undefined && parseInt(local, 16) === port && fields[9]) inodes.push(fields[9]);
  }
  return inodes;
}

/** lsof's `-Fpc` fields: the first process (p) and its command (c); its file is asked of ps after. */
export function parseLsofHolder(output: string): PortHolder | null {
  const pid = /^p(\d+)$/m.exec(output)?.[1];
  const name = /^c(.+)$/m.exec(output)?.[1];
  return pid && name ? { pid: Number(pid), name, path: null } : null;
}

/** The PowerShell lookup's tab-separated pid, name and file; the system's own Idle and System processes are no program to quit. */
export function parseWindowsHolder(output: string): PortHolder | null {
  const line = output.split(/\r?\n/).find((entry) => entry.trim() !== "");
  const [pid, name, path] = line?.split("\t").map((field) => field.trim()) ?? [];
  if (!pid || !/^\d+$/.test(pid) || Number(pid) <= 4 || !name) return null;
  return { pid: Number(pid), name, path: path || null };
}

function linuxHolder(port: number): PortHolder | null {
  const tables = ["/proc/net/tcp", "/proc/net/tcp6"].map((path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } });
  const sockets = new Set(tables.flatMap((table) => listeningInodes(table, port)).map((inode) => `socket:[${inode}]`));
  if (sockets.size === 0) return null;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let fds: string[];
    // another account's descriptors are not readable: its program is not this account's to quit
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      let target: string;
      try { target = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      if (!sockets.has(target)) continue;
      let path: string | null = null;
      try { path = readlinkSync(`/proc/${pid}/exe`); } catch {}
      try { return { pid: Number(pid), name: readFileSync(`/proc/${pid}/comm`, "utf8").trim(), path }; } catch { return null; }
    }
  }
  return null;
}

/** The program listening on `port` on this PC, as far as this account may tell; null where none is found. */
export async function portHolder(port: number, platform: NodeJS.Platform = process.platform): Promise<PortHolder | null> {
  if (platform === "linux") return linuxHolder(port);
  if (platform === "darwin") {
    const { code, output } = await runProcess("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], process.env, null, 5_000);
    const holder = code === 0 ? parseLsofHolder(output) : null;
    if (holder === null) return null;
    const file = await runProcess("/bin/ps", ["-o", "comm=", "-p", String(holder.pid)], process.env, null, 5_000);
    return { ...holder, path: file.code === 0 && file.output.trim() !== "" ? file.output.trim() : null };
  }
  if (platform === "win32") {
    const script = `$c = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; "$($c.OwningProcess)\`t$($p.ProcessName)\`t$($p.Path)" }`;
    const { code, output } = await runProcess("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], process.env, null, 15_000);
    return code === 0 ? parseWindowsHolder(output) : null;
  }
  return null;
}
