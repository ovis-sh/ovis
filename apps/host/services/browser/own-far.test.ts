import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { EXTENSION } from "./own-extension.ts";
import { far, type FarOptions, NotReached } from "./own-far.ts";

const PORT = 4_711;
/** `ssh` as it is started here: it writes down what it was asked for, and then is that. */
const SSH = `#!/bin/sh
printf '%s\\n' "$@" > "$0.asked"
. "$0.does"
`;
/** Whether this computer has all that is needed of the other one. */
const has = (...programs: string[]): boolean => programs.some((name) => ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].some((dir) => existsSync(join(dir, name))));
/** That computer is this one. */
const REACHES = `echo "Allocated port ${PORT} for remote forward to $OVIS_TEST_SOCKET:-2" >&2
exec /bin/sh`;

/** ssh does that instead of what it is, for as long as `run` lasts. */
const withSsh = (does: string, run: (given: { dir: string; asked: () => string[]; reaches: (more?: Partial<FarOptions>) => ReturnType<typeof far> }) => Promise<void>): Promise<void> => withTempDir("ovis-far-", async (dir) => {
  const { PATH, OVIS_TEST_SOCKET } = process.env, ssh = join(dir, "bin", "ssh"), socket = join(dir, "own");
  mkdirSync(join(dir, "bin"));
  writeFileSync(ssh, SSH);
  chmodSync(ssh, 0o755);
  writeFileSync(`${ssh}.does`, does);
  Object.assign(process.env, { PATH: `${join(dir, "bin")}:${PATH}`, OVIS_TEST_SOCKET: socket });
  try {
    await run({ dir, asked: () => existsSync(`${ssh}.asked`) ? readFileSync(`${ssh}.asked`, "utf8").trim().split("\n") : [], reaches: (more) => far({ host: "their-mac", socket, ...more }) });
  } finally {
    process.env["PATH"] = PATH;
    if (OVIS_TEST_SOCKET === undefined) delete process.env["OVIS_TEST_SOCKET"]; else process.env["OVIS_TEST_SOCKET"] = OVIS_TEST_SOCKET;
  }
});
const whyOf = (given: Promise<unknown>): Promise<unknown> => given.then(() => "it did", (error: unknown) => error instanceof NotReached ? error.why : error);

describe("ssh is the person's own, and asks nobody", () => {
  test("it is told so, and which way is to lead here. Another configuration is a trial's", () => withSsh(REACHES, async ({ dir, asked, reaches }) => {
    (await reaches()).close();
    const all = asked();
    expect(all.slice(-5)).toEqual(["-R", `127.0.0.1:0:${join(dir, "own")}`, "--", "their-mac", "/bin/sh"]);
    for (const option of ["BatchMode=yes", "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "ControlPath=none", "PermitLocalCommand=no"]) expect(all[all.indexOf(option) - 1]).toBe("-o");
    // neither its agent of keys nor its screen
    expect([all.includes("-a"), all.includes("-x"), all.includes("-F")]).toEqual([true, true, false]);
    (await reaches({ config: join(dir, "a config") })).close();
    expect(asked().slice(0, 2)).toEqual(["-F", join(dir, "a config")]);
  }));

  test("what would be an option of it is no computer, and is not tried", () => withSsh(REACHES, async ({ asked, reaches }) => {
    for (const host of ["-oProxyCommand=touch /tmp/x", "--", "-J"]) expect([host, await whyOf(reaches({ host }))]).toEqual([host, "silent"]);
    expect(asked()).toEqual([]);
  }));

  test.each([
    ["it wants a password", "user@mac: Permission denied (publickey,password,keyboard-interactive).", "key"], ["it has seen too many keys", "Received disconnect from 10.0.0.2 port 22:2: Too many authentication failures", "key"],
    ["ssh does not know it", "No ED25519 host key is known for mac and you have requested strict checking.\nHost key verification failed.", "unknown"], ["it is another one by now", "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.", "unknown"],
    ["nothing answers there", "ssh: connect to host mac port 22: Operation timed out", "silent"], ["there is no such name", "ssh: Could not resolve hostname mac: Name or service not known", "silent"],
  ])("%s: that is said, and nothing waits", (_, said, why) => withSsh(`cat >/dev/null &\nprintf '%s\\n' "${said}" >&2\nexit 255`, async ({ reaches }) => {
    const before = performance.now();
    expect(await whyOf(reaches())).toBe(why);
    expect(performance.now() - before).toBeLessThan(5_000);
  }));

  test("it gives no port, or has no such shell", async () => {
    await withSsh("echo 'Warning: remote port forwarding failed for listen port 0' >&2\nexec /bin/sh", async ({ reaches }) => { expect(await whyOf(reaches())).toBe("port"); });
    await withSsh(`echo "Allocated port ${PORT} for remote forward to $OVIS_TEST_SOCKET:-2" >&2\necho 'This is not a shell'\nexit 1`, async ({ reaches }) => { expect(await whyOf(reaches())).toBe("system"); });
  });

  test("other ports that their configuration has it forward are not ours, whatever comes of them", () => withSsh(`echo 'Allocated port 9 for remote forward to localhost:80' >&2
echo 'Warning: remote port forwarding failed for listen port 5432' >&2
${REACHES}`, async ({ reaches }) => {
    const there = await reaches();
    expect(there.port).toBe(PORT);
    there.close();
  }));
});

describe.skipIf(!has("ip", "ifconfig"))("what stands there", () => {
  /** their Chrome in folders with every sign that a shell would read as more than a name */
  const ODD = `it's "their" $(touch pwned) \`touch pwned\` ; touch pwned & é`;
  const stands = (dir: string, { profile = "Default", open = true } = {}): { program: string; data: string; socket: string } => {
    const folder = join(dir, ODD), program = join(folder, "chrome"), data = join(folder, "data"), socket = join(dir, "chrome-socket");
    mkdirSync(join(data, profile, "Extensions", EXTENSION, "0.7.0_0"), { recursive: true });
    writeFileSync(join(data, profile, "Extensions", EXTENSION, "0.7.0_0", "manifest.json"), "{}");
    writeFileSync(join(data, "Last Version"), "157.0.7900.1");
    writeFileSync(join(data, "Local State"), JSON.stringify({ profile: { info_cache: {
      Default: { gaia_given_name: "Ha\\neul", gaia_id: "10", gaia_name: 'Kim "Haneul"', is_using_default_name: true, name: "Person 1", user_name: "haneul@shop.test" },
      "Profile 1": { gaia_given_name: "하늘", is_using_default_name: false, name: ODD, user_name: "" }, "Profile 2": { is_using_default_name: false, name: "At home" },
      "Profile 3": { gaia_given_name: "Ada", is_using_default_name: true, name: "Person 3" }, "Profile 4": { gaia_given_name: "Ada", is_using_default_name: true, name: "Person 4" },
    }, last_active_profiles: [profile], last_used: profile } }));
    writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${join(dir, "started")}'\n`);
    chmodSync(program, 0o755);
    if (open) {
      symlinkSync(`${hostname()}-${process.pid}`, join(data, "SingletonLock"));
      symlinkSync(socket, join(data, "SingletonSocket"));
    }
    return { program, data, socket };
  };
  const untouched = (dir: string): void => { for (const at of [dir, join(dir, ODD), process.cwd()]) expect(readdirSync(at)).not.toContain("pwned"); };

  test("is read by names that a shell would take for more, and nothing of them is run", () => withSsh(REACHES, async ({ dir, reaches }) => {
    const { program, data, socket } = stands(dir, { profile: "Profile 1" }), chrome = createServer().listen(socket);
    const there = await reaches({ program, data });
    try {
      expect(await there.looks()).toEqual({ mac: process.platform === "darwin", there: true, open: true, version: 157, screen: expect.any(Boolean), last: "Profile 1", having: new Map([["Profile 1", "0.7.0"]]), profiles: new Map([["Default", "Ha\\neul"], ["Profile 1", `하늘 (${ODD})`], ["Profile 2", "At home"], ["Profile 3", "Ada (Person 3)"], ["Profile 4", "Ada (Person 4)"]]) });
      expect(there.networks()).toContain("127.0.0.1/8");
      expect([await there.resolve("localhost"), await there.resolve("$(touch pwned)"), await there.resolve("a b")]).toEqual([expect.arrayContaining(["127.0.0.1"]), [], []]);
      expect(there.self).toMatch(/^(?:|\d+ .+)$/);
    } finally { there.close(); chrome.close(); }
    await there.ended;
    expect(await whyOf(there.looks())).toBe("silent");
    untouched(dir);
  }));

  test("one that is not installed, or not open: nothing else is looked for", () => withSsh(REACHES, async ({ dir, reaches }) => {
    const { program, data } = stands(dir, { open: false }), closed = await reaches({ program, data }), none = await reaches({ program: join(dir, "nothing"), data: join(dir, "nowhere") });
    expect([await closed.looks(), await none.looks()]).toMatchObject([{ there: true, open: false }, { there: false, open: false, version: 0, having: new Map(), profiles: new Map() }]);
    await closed.opens();
    const started = join(dir, "started");
    for (const end = Date.now() + 10_000; !existsSync(started) || readFileSync(started, "utf8") === ""; await Bun.sleep(5)) if (Date.now() > end) throw new Error("it was not started");
    expect(readFileSync(started, "utf8")).toBe(`--user-data-dir=${data}\n`);
    closed.close();
    none.close();
    untouched(dir);
  }));

  test.skipIf(!has("nc"))("its Chrome is handed an address as a second start of it would, which stands in no list of programs", () => withSsh(REACHES, async ({ dir, reaches }) => {
    const { program, data, socket } = stands(dir), heard = Promise.withResolvers<string>(), args = [`--profile-directory=${ODD}`, "--new-window", "chrome-extension://it/connect.html?token=a%20key&more='$(touch pwned)'"];
    const chrome = createServer((line) => { line.once("data", (data) => { heard.resolve(data.toString()); line.end("ACK"); }); }).listen(socket), there = await reaches({ program, data });
    try {
      await there.hands(args);
      expect((await heard.promise).split("\0")).toEqual(["START", "/", "chrome", ...args]);
    } finally { there.close(); chrome.close(); }
    untouched(dir);
  }));
});

describe("ssh is gone: whoever asks is told, and nothing else comes of it, which would end this server", () => {
  /** the way is cut once so many `lines` have gone over it, there or back */
  const cuts = (lines: number, there: boolean): string => {
    const passes = `{ ${lines === 0 ? "" : `sed -u ${lines}q; `}kill 0; }`;
    return `exec setsid /bin/sh -c 'trap "exit 255" TERM
echo "Allocated port ${PORT} for remote forward to $OVIS_TEST_SOCKET:-2" >&2
${there ? `${passes} | /bin/sh` : `/bin/sh | ${passes}`}'`;
  };
  const asks = async (reaches: () => ReturnType<typeof far>): Promise<unknown[]> => {
    let there: Awaited<ReturnType<typeof far>>;
    try { there = await reaches(); } catch (error) { return [(error as NotReached).why]; }
    const is = ["it is there"];
    for (const ask of [() => there.looks(), () => there.resolve("localhost"), () => there.opens(), () => there.looks()]) is.push(await whyOf(ask()) as string);
    await there.ended;
    return is;
  };
  test.skipIf(!has("setsid") || !has("ip", "ifconfig"))("after each line that it has said, or that was said to it", async () => {
    const answers = ["it is there", "it did", "it did", "it did", "it did"], data = "/nowhere", program = "/bin/true";
    for (let lines = 0; lines < answers.length; lines += 1) await withSsh(cuts(lines, false), async ({ reaches }) => {
      expect(await asks(() => reaches({ program, data }))).toEqual(lines === 0 ? ["silent"] : [...answers.slice(0, lines), ...answers.slice(lines).map(() => "silent")]);
    });
    let whole = 0;
    // the first thing that is said to it has some fifty of them
    for (let lines = 0; whole < answers.length - 1; lines += 5) await withSsh(cuts(lines, true), async ({ reaches }) => {
      const is = await asks(() => reaches({ program, data }));
      whole = is.filter((one) => one !== "silent").length;
      expect([lines, is]).toEqual([lines, whole === 0 ? ["silent"] : [...answers.slice(0, whole), ...answers.slice(whole).map(() => "silent")]]);
    });
  }, 60_000);

  // this side has not heard so yet
  test("before anything was said to it", () => withSsh(`echo 'Connection closed by 10.0.0.2 port 22' >&2\ntouch "$0.over"\nexit 255`, async ({ dir, reaches }) => {
    const { spawn } = Bun, late = spyOn(Bun, "spawn").mockImplementation(((...given: Parameters<typeof spawn>) => {
      const ssh = spawn(...given), deadline = Date.now() + 10_000;
      while (!existsSync(join(dir, "bin", "ssh.over")) && Date.now() < deadline) Bun.sleepSync(1);
      return ssh;
    }) as typeof spawn);
    try { expect(await whyOf(reaches())).toBe("silent"); } finally { late.mockRestore(); }
  }));

  test.skipIf(!has("ip", "ifconfig"))("after it had long been there", () => withSsh(`sleep 0.2 &\n${REACHES}`, async ({ reaches }) => {
    const there = await reaches(), asked: Promise<unknown>[] = [], deadline = Date.now() + 10_000;
    let over = false;
    void there.ended.then(() => { over = true; });
    there.close();
    // something else has its output open still
    while (!over && Date.now() < deadline) {
      asked.push(whyOf(there.looks()), whyOf(there.hands(["x".repeat(200_000)])));
      await Bun.sleep(5);
    }
    expect(asked.length).toBeGreaterThan(4);
    expect([...new Set(await Promise.all(asked))]).toEqual(["silent"]);
  }));
});

test.skipIf(!has("ip", "ifconfig"))("the connection before is ended there, and no other program that has its number by now", () => withSsh(REACHES, async ({ reaches }) => {
  const sleeps = Bun.spawn(["sleep", "300"]), began = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(sleeps.pid)], { env: { ...process.env, LC_ALL: "C" } }).stdout.toString().trim().split(/\s+/).join(" ");
  const ends = async (before: string): Promise<void> => { const there = await reaches({ before }); await there.looks(); there.close(); };
  await ends(`${sleeps.pid} Mon Jan 1 00:00:00 2024`);
  await ends("1 since ever");
  await ends("$(kill 1) x");
  expect(sleeps.exitCode === null && !sleeps.killed).toBe(true);
  await ends(`${sleeps.pid} ${began}`);
  await sleeps.exited;
  expect(sleeps.signalCode).toBe("SIGTERM");
}));
