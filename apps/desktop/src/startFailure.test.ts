import { describe, expect, it } from "bun:test";
import { classifyStart, failureWords, listeningInodes, parseLsofHolder, parseWindowsHolder, reportUrl, runStartAction, withHolder, type StartAction, type StartActionHost, type StartFailure } from "./startFailure.ts";
import { desktopText, type DesktopLocale } from "./text.ts";

/** What each failure said on the connection screen, as captured from real starts (see each case). */
const REAL = {
  // the staged ovis-server, PORT= a port another program listens on
  portInUse: "The Ovis server stopped (exit code 1)\nRuntime: herdr-core (OVIS_RUNTIME=herdr-core)\nPTY host: Rust (/opt/Ovis/resources/ovis/server/bin/ovis-pty-sidecar)\nOvis cannot listen on 127.0.0.1:43817: the port is in use. Another app (or Ovis) may already use it; start with another PORT=, or open http://127.0.0.1:43817 if it is this app.\n{\"time\":\"2026-12-17T18:18:35.871Z\",\"event\":\"herdr.rpc.failed\",\"operation\":\"session.snapshot\",\"code\":\"connect_failed\",\"failures\":1}",
  // a second ovis-server on the same hc session as a running one, another state folder
  otherInstance: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis already serves this herdr-core (/tmp/odq/run/herdr-core/qa.sock): the Ovis app (pid 4043173, state folder /tmp/odq/a), open at http://127.0.0.1:45011. Close it to serve the core from this one, or open that one.",
  otherInstanceNoUrl: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis already serves this herdr-core (/tmp/odq/run/herdr-core/qa.sock): close it to serve the core from this one, or open that one.",
  stateFolderHeld: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis owns this state directory: /home/u/.config/Ovis/server/serve.lock is held. Quit that Ovis first, or give this one its own OVIS_STATE_DIR.",
  // OVIS_STATE_DIR on a folder the account may not write
  stateUnwritable: "The Ovis server stopped (exit code 1)\nOvis cannot start: EACCES: permission denied, mkdir '/tmp/odq/ro/server'.",
  stateReadOnlyFs: "The Ovis server stopped (exit code 1)\nOvis cannot start: EROFS: read-only file system, open '/media/ro/server/telemetry.json'.",
  logUnwritable: "EACCES: permission denied, open '/home/u/.config/Ovis/logs/ovis.log'",
  diskFull: "The Ovis server stopped (exit code 1)\nOvis cannot start: ENOSPC: no space left on device, write.",
  diskFullSaving: "ENOSPC: no space left on device, open '/home/u/.config/Ovis/desktop.json.tmp'",
  // the app's copy of hc deleted from <userData>/bin/hc-…/ (live start on Linux)
  hcCopyGone: "/tmp/ods/hc/ud/bin/hc-0.1.23-10efdba0 holds another hc",
  hcSpawnFailed: "herdr-core did not start (timed out)\nspawn /home/u/.config/Ovis/bin/hc-0.1.27-1a2b3c4d/herdr-core EACCES",
  hcNotAnswering: "The Ovis server stopped (exit code 1)\nOvis cannot start: no herdr-core found: the app's own hc (OVIS_HC_BIN=/tmp/odq/nope/herdr-core) did not answer `--version` with `hc …` within 10s, nor did herdr-core or hc in ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, mise, Nix, cargo, the PATH or the login shell's PATH. Reinstall the app, or install herdr-core (https://herdr.dev/core)..",
  hcExit: "herdr-core did not start (exit code 1)\nError: failed to bind socket /run/user/1000/herdr-core/default.sock: Address in use",
  hcStartedNoAnswer: "The Ovis server stopped (exit code 1)\nOvis cannot start: herdr-core did not answer: herdr-core was started but does not answer yet: try again in a moment.",
  bundleMissing: "This build has no bundled herdr-core and Ovis server in /opt/Ovis/resources/ovis. Build it with `bun scripts/build.ts stage` in apps/desktop.",
  serverBinaryGone: "The Ovis server could not run: spawn /opt/Ovis/resources/ovis/server/ovis-server ENOENT",
  serverCrashed: "The Ovis server stopped (exit code 3)\nerror: Cannot find module \"./chunk-x1.js\" from \"/$bunfs/root/ovis-server\"",
  serverSignal: "The Ovis server stopped (signal SIGSEGV)\n",
  // the app's server held from listening (SIGSTOP) during a live start
  serverSlow: "The Ovis server did not start within 60 seconds\nRuntime: herdr-core (OVIS_RUNTIME=herdr-core)\nPTY host: Rust (/opt/Ovis/resources/ovis/server/bin/ovis-pty-sidecar)",
  stoppedLater: "The Ovis server stopped (exit code 137). Its output is in the logs.",
  windowsPortInUse: "The Ovis server stopped (exit code 1)\r\nOvis cannot listen on 127.0.0.1:52011: the port is in use. Another app (or Ovis) may already use it; start with another PORT=, or open http://127.0.0.1:52011 if it is this app.\r\n",
  windowsAccess: "The Ovis server stopped (exit code 1)\r\nOvis cannot start: EPERM: operation not permitted, mkdir 'C:\\Users\\u\\AppData\\Roaming\\Ovis\\server\\agent-tools'.",
  odd: "something nobody wrote down",
};

const cause = (stage: Parameters<typeof classifyStart>[0], text: string) => {
  const { cause, action } = classifyStart(stage, text);
  return `${cause}/${action}`;
};

describe("classifyStart: a start failure as one coded cause and its one action", () => {
  it("names each cause from the words the failing step said", () => {
    expect({
      portInUse: cause("server", REAL.portInUse),
      windowsPortInUse: cause("server", REAL.windowsPortInUse),
      otherInstance: cause("server", REAL.otherInstance),
      otherInstanceNoUrl: cause("server", REAL.otherInstanceNoUrl),
      stateFolderHeld: cause("server", REAL.stateFolderHeld),
      stateUnwritable: cause("server", REAL.stateUnwritable),
      stateReadOnlyFs: cause("server", REAL.stateReadOnlyFs),
      windowsAccess: cause("server", REAL.windowsAccess),
      logUnwritable: cause("launch", REAL.logUnwritable),
      diskFull: cause("server", REAL.diskFull),
      diskFullSaving: cause("launch", REAL.diskFullSaving),
      hcCopyGone: cause("core", REAL.hcCopyGone),
      hcSpawnFailed: cause("core", REAL.hcSpawnFailed),
      hcNotAnswering: cause("server", REAL.hcNotAnswering),
      hcExit: cause("core", REAL.hcExit),
      hcStartedNoAnswer: cause("server", REAL.hcStartedNoAnswer),
      bundleMissing: cause("bundle", REAL.bundleMissing),
      serverBinaryGone: cause("server", REAL.serverBinaryGone),
      serverCrashed: cause("server", REAL.serverCrashed),
      serverSignal: cause("server", REAL.serverSignal),
      serverSlow: cause("server", REAL.serverSlow),
      stoppedLater: cause("stopped", REAL.stoppedLater),
      odd: cause("server", REAL.odd),
      oddLaunch: cause("launch", REAL.odd),
    }).toEqual({
      portInUse: "port-in-use/free-port",
      windowsPortInUse: "port-in-use/free-port",
      otherInstance: "other-instance/open-other",
      otherInstanceNoUrl: "other-instance/retry",
      stateFolderHeld: "other-instance/retry",
      stateUnwritable: "state-unwritable/retry",
      stateReadOnlyFs: "state-unwritable/retry",
      windowsAccess: "state-unwritable/retry",
      logUnwritable: "state-unwritable/retry",
      diskFull: "disk-full/retry",
      diskFullSaving: "disk-full/retry",
      hcCopyGone: "hc-missing/reinstall-hc",
      hcSpawnFailed: "hc-missing/reinstall-hc",
      hcNotAnswering: "hc-missing/reinstall-hc",
      hcExit: "hc-failed/open-logs",
      hcStartedNoAnswer: "hc-failed/open-logs",
      bundleMissing: "update-incomplete/reinstall-app",
      serverBinaryGone: "update-incomplete/reinstall-app",
      serverCrashed: "server-crashed/report",
      serverSignal: "server-crashed/report",
      serverSlow: "server-slow/retry",
      stoppedLater: "server-stopped/retry",
      odd: "unknown/report",
      oddLaunch: "unknown/report",
    });
  });

  it("keeps what the action needs: the port, the other Ovis's own address, the folder", () => {
    expect(classifyStart("server", REAL.portInUse).port).toBe(43817);
    expect(classifyStart("server", REAL.windowsPortInUse).port).toBe(52011);
    expect(classifyStart("server", REAL.otherInstance).other).toBe("http://127.0.0.1:45011");
    expect(classifyStart("server", REAL.stateUnwritable).path).toBe("/tmp/odq/ro/server");
    expect(classifyStart("server", REAL.windowsAccess).path).toBe("C:\\Users\\u\\AppData\\Roaming\\Ovis\\server\\agent-tools");
  });

  it("offers no other Ovis but one on this PC's loopback", () => {
    const remote = REAL.otherInstance.replace("http://127.0.0.1:45011", "http://evil.example:80");
    expect(cause("server", remote)).toBe("other-instance/retry");
    expect(classifyStart("server", REAL.otherInstance.replace("127.0.0.1", "[::1]")).other).toBe("http://[::1]:45011");
  });
});

describe("withHolder: the port's holder decides whether the port can be freed", () => {
  const busy = classifyStart("server", REAL.portInUse);
  it("names the program to quit when one of this account's programs holds the port", () => {
    expect(withHolder(busy, { pid: 77, name: "python3" })).toMatchObject({ action: "free-port", holder: { pid: 77, name: "python3" } });
  });
  it("retries on another port when the holder cannot be told", () => {
    expect(withHolder(busy, null)).toMatchObject({ action: "retry", holder: null });
  });
});

describe("port holders, as each system tells them", () => {
  it("reads the listening sockets of /proc/net/tcp and tcp6 for one port", () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:AB29 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 918273 1 0000000000000000 100 0 0 10 0",
      "   1: 0100007F:AB29 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 111111 1 0000000000000000 20 4 30 10 -1",
      "   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222222 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    expect(listeningInodes(tcp, 43817)).toEqual(["918273"]);
    expect(listeningInodes(tcp, 8080)).toEqual(["222222"]);
    expect(listeningInodes(tcp, 1)).toEqual([]);
  });

  it("reads lsof's -Fpc fields (macOS)", () => {
    expect(parseLsofHolder("p4242\ncnode\nf23\n")).toEqual({ pid: 4242, name: "node" });
    expect(parseLsofHolder("")).toBeNull();
  });

  it("reads the PowerShell lookup's `pid name` line (Windows)", () => {
    expect(parseWindowsHolder("9120 python\r\n")).toEqual({ pid: 9120, name: "python" });
    expect(parseWindowsHolder("\r\n")).toBeNull();
    expect(parseWindowsHolder("0 Idle\r\n")).toBeNull();
  });
});

describe("failureWords: one plain sentence and one action label, in the app's language", () => {
  const causes: StartFailure[] = [
    REAL.portInUse, REAL.otherInstance, REAL.stateUnwritable, REAL.diskFull, REAL.serverCrashed, REAL.serverSlow, REAL.odd,
  ].map((text) => classifyStart("server", text));
  causes.push(classifyStart("core", REAL.hcCopyGone), classifyStart("core", REAL.hcExit), classifyStart("bundle", REAL.bundleMissing), classifyStart("stopped", REAL.stoppedLater));
  const locales: DesktopLocale[] = ["en", "ko", "ja", "zh"];

  it("has words for every cause and action in every language, with no placeholder left", () => {
    for (const locale of locales) {
      const text = desktopText(locale);
      for (const failure of [...causes, withHolder(causes[0]!, { pid: 7, name: "python3" })]) {
        const words = failureWords(failure, text);
        expect(words.sentence).not.toMatch(/\{\w+\}/);
        expect(words.action).not.toMatch(/\{\w+\}/);
        expect(words.sentence.length).toBeGreaterThan(0);
      }
    }
  });

  it("translates rather than falling back to English", () => {
    for (const locale of ["ko", "ja", "zh"] as const) {
      const english = failureWords(causes[0]!, desktopText("en"));
      const local = failureWords(causes[0]!, desktopText(locale));
      expect(local.sentence).not.toBe(english.sentence);
    }
  });

  it("names the program to quit on the button", () => {
    expect(failureWords(withHolder(causes[0]!, { pid: 7, name: "python3" }), desktopText("en")).action).toContain("python3");
  });
});

describe("runStartAction: what each action does", () => {
  function host(overrides: Partial<StartActionHost> = {}) {
    const calls: string[] = [];
    const base: StartActionHost = {
      retry: async () => { calls.push("retry"); },
      openExternal: (url) => { calls.push(`open ${url}`); },
      openLogs: () => { calls.push("logs"); },
      reinstallCore: async () => { calls.push("reinstall-hc"); },
      holderOf: async () => ({ pid: 77, name: "python3" }),
      quit: (pid) => { calls.push(`quit ${pid}`); },
      portFreed: async () => true,
      facts: { version: "0.5.17", platform: "linux" },
    };
    return { calls, host: { ...base, ...overrides } };
  }
  const run = async (failure: StartFailure, overrides?: Partial<StartActionHost>) => {
    const { calls, host: h } = host(overrides);
    const result = await runStartAction(failure, "the raw detail", h);
    return { calls, result };
  };
  const failure = (action: StartAction, extra: Partial<StartFailure> = {}): StartFailure => ({ cause: "unknown", action, other: null, port: null, path: null, holder: null, ...extra });

  it("retry starts Ovis again", async () => {
    expect((await run(failure("retry"))).calls).toEqual(["retry"]);
  });

  it("open-other opens the other Ovis's address in the browser, and nothing else", async () => {
    expect((await run(classifyStart("server", REAL.otherInstance))).calls).toEqual(["open http://127.0.0.1:45011"]);
    expect((await run(failure("open-other", { other: "http://evil.example" }))).calls).toEqual([]);
  });

  it("reinstall-hc puts herdr-core back, then starts Ovis again", async () => {
    expect((await run(classifyStart("core", REAL.hcCopyGone))).calls).toEqual(["reinstall-hc", "retry"]);
  });

  it("reinstall-hc that fails says why and starts nothing", async () => {
    const { calls, result } = await run(classifyStart("core", REAL.hcCopyGone), { reinstallCore: async () => { throw new Error("EACCES: permission denied, copyfile"); } });
    expect({ calls, result }).toEqual({ calls: [], result: { refused: "reinstall-failed", reason: "EACCES: permission denied, copyfile" } });
  });

  it("open-logs shows the logs folder", async () => {
    expect((await run(classifyStart("core", REAL.hcExit))).calls).toEqual(["logs"]);
  });

  it("free-port quits the very program that still holds the port, then starts Ovis again", async () => {
    const busy = withHolder(classifyStart("server", REAL.portInUse), { pid: 77, name: "python3" });
    expect((await run(busy)).calls).toEqual(["quit 77", "retry"]);
  });

  it("free-port quits nothing when another program holds the port by now, or none does: it starts again", async () => {
    const busy = withHolder(classifyStart("server", REAL.portInUse), { pid: 77, name: "python3" });
    expect((await run(busy, { holderOf: async () => ({ pid: 78, name: "python3" }) })).calls).toEqual(["retry"]);
    expect((await run(busy, { holderOf: async () => ({ pid: 77, name: "nginx" }) })).calls).toEqual(["retry"]);
    expect((await run(busy, { holderOf: async () => null })).calls).toEqual(["retry"]);
  });

  it("free-port whose program does not let go says so and starts nothing", async () => {
    const busy = withHolder(classifyStart("server", REAL.portInUse), { pid: 77, name: "python3" });
    const { calls, result } = await run(busy, { portFreed: async () => false });
    expect(calls).toEqual(["quit 77"]);
    expect(result).toEqual({ refused: "port-held", name: "python3" });
  });

  it("report opens a new issue naming the cause, the version and the platform, with the raw detail", async () => {
    const { calls } = await run(classifyStart("server", REAL.serverCrashed));
    expect(calls.length).toBe(1);
    const url = new URL(calls[0]!.slice("open ".length));
    expect({ origin: url.origin, path: url.pathname }).toEqual({ origin: "https://github.com", path: "/ovis-sh/ovis/issues/new" });
    const body = url.searchParams.get("body") ?? "";
    expect([url.searchParams.get("title")?.includes("server-crashed"), body.includes("0.5.17"), body.includes("linux"), body.includes("the raw detail")]).toEqual([true, true, true, true]);
  });

  it("reinstall-app opens the site the app is downloaded from", async () => {
    expect((await run(classifyStart("bundle", REAL.bundleMissing))).calls).toEqual(["open https://ovis.sh/"]);
  });
});

describe("reportUrl", () => {
  it("keeps the address within what a browser opens, cutting the detail from its start", () => {
    const long = `${"x".repeat(20_000)}THE END`;
    const url = reportUrl(classifyStart("server", REAL.odd), long, { version: "0.5.17", platform: "win32" });
    expect(url.length).toBeLessThanOrEqual(8_000);
    expect(new URL(url).searchParams.get("body")).toContain("THE END");
  });
});
