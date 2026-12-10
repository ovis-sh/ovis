import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { actionlintArchive } from "./actionlint-asset.ts";
import { checkWithActionlintFixture } from "./check-actionlint-fixture.ts";

const root = join(import.meta.dir, "..");
const bin = process.execPath;
const token = "fixture-job-token";
const probe = `printf '%s:%s\\n' "$1" "\${GITHUB_TOKEN+present}" >> "$TOKEN_PROBE"`;
const linux = test.skipIf(process.platform !== "linux" || process.arch !== "x64");

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "release-token-child-"));
  const path = join(dir, "bin");
  const log = join(dir, "probe");
  const env = { ...process.env, PATH: `${path}:${process.env["PATH"]}`, GITHUB_ACTIONS: "true", GITHUB_TOKEN: token, TOKEN_PROBE: log, CHECK_DIR: "", CHECK_REPORT: "" };
  mkdirSync(path);
  writeFileSync(log, "");
  const write = (file: string, text: string, mode?: number) => {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode });
    return target;
  };
  const plant = (file: string, label: string, body: string) =>
    write(file, `#!/bin/sh\n(probe() { ${probe}; }; probe ${label})\n${body}\n`, 0o755);
  return {
    dir, env, write, plant,
    copy(file: string) {
      const target = join(dir, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, file), target);
      return target;
    },
    seen: () => readFileSync(log, "utf8").trimEnd().split("\n"),
    run: (argv: string[], extra: Record<string, string> = {}) =>
      Bun.spawnSync(argv, { cwd: dir, env: { ...env, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
    [Symbol.dispose]() { rmSync(dir, { recursive: true, force: true }); },
  };
}

linux("two downloads can use the job token without passing it to a child", () => {
  using f = fixture();
  const planted = f.plant("bin/after-download", "after-download", ":");
  const ran = f.run([bin, "-e", `
    import { releaseAsset } from ${JSON.stringify(join(root, "scripts/release-asset.ts"))};
    for (let i = 0; i < 2; i++) {
      const response = await releaseAsset("https://github.com/example/project/releases/download/v1/asset", {
        get(url, init) {
          if (url.hostname === "github.com") return new Response(null, { status: 403 });
          if (new Headers(init.headers).get("authorization") !== "Bearer fixture-job-token") return new Response(null, { status: 401 });
          if (url.pathname.endsWith("/tags/v1")) return Response.json({ assets: [{ name: "asset", id: 42 }] });
          return new Response("archive");
        },
      });
      console.log(await response.text());
    }
    process.exit(Bun.spawnSync([${JSON.stringify(planted)}], { env: process.env }).exitCode);
  `]);
  expect(ran.stdout.toString()).toBe("archive\narchive\n");
  expect(ran.exitCode).toBe(0);
  expect(f.seen()).toEqual(["after-download:"]);
});

linux("the bundle's archive child does not inherit the job token", () => {
  using f = fixture();
  const script = f.copy("scripts/build-remote-bundle.ts");
  f.copy("scripts/release-asset.ts");
  f.copy("scripts/pty-sidecar.ts");
  f.copy("scripts/remote-bundle-assets.ts");
  f.write("packages/protocol/machines.ts", "export const REMOTE_BUNDLE_VERSION = 1;");
  f.write("dist/index.html", "");
  f.write("package.json", '{"version":"1.0.0"}');
  // No compiler or external download is needed to exercise the real bundle archive spawn.
  f.write("scripts/server-artifact.ts", `
    import { mkdirSync } from "node:fs";
    export const binaryName = () => "server";
    export const stageServerArtifact = ({ dir }) => mkdirSync(dir, { recursive: true });
  `);
  f.plant("bin/tar", "bundle-tar", 'exec /usr/bin/tar "$@"');
  const ran = f.run([bin, script, "win32-x64"]);
  expect(ran.stderr.toString()).toBe("");
  expect(ran.exitCode).toBe(0);
  expect(f.seen()).toEqual(["bundle-tar:"]);
});

linux("the CI bundle rechecks its prefetched herdr before starting the build", () => {
  using f = fixture();
  const script = f.copy("scripts/build-remote-bundle.ts");
  f.copy("scripts/release-asset.ts");
  f.copy("scripts/pty-sidecar.ts");
  f.copy("scripts/remote-bundle-assets.ts");
  f.write("packages/protocol/machines.ts", "export const REMOTE_BUNDLE_VERSION = 1;");
  f.write("dist/index.html", "");
  f.write("node_modules/.cache/bundle-herdr-0.9.3/herdr-linux-x86_64", "corrupt fixture");
  f.write("scripts/server-artifact.ts", `
    export const binaryName = () => "server";
    export const stageServerArtifact = () => { throw new Error("started before checking herdr"); };
  `);
  const ran = f.run([bin, script, "linux-x64"]);
  expect(ran.exitCode).toBe(1);
  expect(ran.stderr.toString()).toContain("Runtime checksum mismatch");
  expect(ran.stderr.toString()).not.toContain("started before checking herdr");
});

linux("check's Git identity probe and normal steps do not inherit the job token", () => {
  using f = fixture();
  // Leave the rest of check's Git probes functional, but distinguish the early identity query.
  f.write("bin/git", `#!/bin/sh
if [ "$1" = config ] && [ "$2" = user.email ]; then
  (probe() { ${probe}; }; probe check-git)
fi
exec /usr/bin/git "$@"
`, 0o755);
  const script = checkWithActionlintFixture(f.dir, `#!/bin/sh\nset -- check-plain\n${probe}\nexit 19\n`);
  const ran = f.run([bin, script, "fast"]);
  expect(ran.exitCode).not.toBe(0);
  expect(f.seen()).toEqual(["check-git:", "check-plain:"]);
});

linux("the sidecar install's Git children do not inherit the job token", () => {
  using f = fixture();
  f.plant("bin/git", "install-git", 'exec /usr/bin/git "$@"');
  const ran = f.run([bin, "-e", `
    import { install } from ${JSON.stringify(join(root, "scripts/pty-sidecar.ts"))};
    const result = await install({ target: "./unused-sidecar", platform: "unsupported" });
    console.log(result.message);
  `]);
  expect(ran.stdout.toString()).toContain("no Rust PTY host for unsupported");
  expect(f.seen()).toEqual(["install-git:", "install-git:"]);
});

linux("ffmpeg's version probe does not inherit the job token", () => {
  using f = fixture();
  const ffmpeg = f.plant("bin/ffmpeg", "ffmpeg", "echo 'ffmpeg version 7.0.2-static fixture'");
  const ran = f.run(["bash", join(root, "scripts/ci-ffmpeg.sh")]);
  expect(ran.stdout.toString().trim()).toBe(ffmpeg);
  expect(f.seen()).toEqual(["ffmpeg:"]);
});

linux("the token-bearing ffmpeg invocation does not run a binary from PATH before checksum verification", () => {
  using f = fixture();
  f.plant("bin/ffmpeg", "unverified-ffmpeg", "echo 'ffmpeg version 7.0.2-static fixture'");
  f.plant("bin/bun", "ffmpeg-download", "exit 19");
  const ran = f.run(["bash", f.copy("scripts/ci-ffmpeg.sh"), "--pinned"]);
  expect(ran.exitCode).toBe(19);
  expect(f.seen()).toEqual(["ffmpeg-download:present"]);
});

linux("the pinned ffmpeg download does not execute the downloaded binary", () => {
  using f = fixture();
  const script = f.copy("scripts/ci-ffmpeg.sh");
  const ffmpeg = f.plant("fixture-ffmpeg", "downloaded-ffmpeg", "echo 'ffmpeg version 7.0.2-static fixture'");
  const compressed = f.run(["gzip", "-c", ffmpeg]);
  expect(compressed.exitCode).toBe(0);
  const archive = join(f.dir, "fixture.gz");
  writeFileSync(archive, compressed.stdout);
  f.plant("bin/bun", "ffmpeg-download", 'cp "$FIXTURE_ARCHIVE" "$3"');
  f.plant("bin/sha256sum", "ffmpeg-checksum", "exit 0");
  const download = f.run(["bash", script, "--pinned"], { FIXTURE_ARCHIVE: archive });
  expect(download.exitCode, download.stderr.toString()).toBe(0);
  expect(f.seen()).toEqual(["ffmpeg-download:present", "ffmpeg-checksum:"]);
  const verify = f.run(["bash", script, "--verify-pinned"], { GITHUB_TOKEN: "" });
  expect(verify.exitCode, verify.stderr.toString()).toBe(0);
  expect(f.seen()).toEqual(["ffmpeg-download:present", "ffmpeg-checksum:", "downloaded-ffmpeg:"]);
});

const tree = "a".repeat(40);
linux("the PTY download step stages a matching release without Git or binary execution", () => {
  using f = fixture();
  const script = f.copy("scripts/ci-pty-host.sh");
  f.copy("scripts/release-asset.ts");
  f.copy("scripts/pty-sidecar.ts");
  f.write("package.json", '{"version":"1.0.0"}');
  const binary = `#!/bin/sh\nprintf '%s\\n' executed >> ${JSON.stringify(f.env.TOKEN_PROBE)}\necho 'pty-sidecar: usage:' >&2\nexit 2\n`;
  const manifest = {
    version: "1.0.0", crate: tree,
    assets: { "linux-x64": { file: "ovis-pty-sidecar-linux-x64", sha256: createHash("sha256").update(binary).digest("hex") } },
  };
  const fetch = f.write("fetch.ts", `
    globalThis.fetch = async (url) => new URL(url).pathname.endsWith(".json")
      ? Response.json(${JSON.stringify(manifest)}) : new Response(${JSON.stringify(binary)});
  `);
  f.write("bin/bun", `#!/bin/sh\nexec ${JSON.stringify(bin)} --preload ${JSON.stringify(fetch)} "$@"\n`, 0o755);
  f.plant("bin/git", "unexpected-git", `if [ "$1" = rev-parse ]; then echo ${tree}; fi`);
  const result = f.run(["bash", script], { PTY_TREE: tree });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(readFileSync(join(f.dir, "bin/ovis-pty-sidecar"), "utf8")).toBe(binary);
  expect(f.seen()).toEqual([""]);
});

linux("the setup-ci fallback only passes the job token to the download entry point", () => {
  using f = fixture();
  const action: unknown = Bun.YAML.parse(readFileSync(join(root, ".github/actions/setup-ci/action.yml"), "utf8"));
  if (!action || typeof action !== "object" || !("runs" in action) || !action.runs ||
      typeof action.runs !== "object" || !("steps" in action.runs) || !Array.isArray(action.runs.steps)) {
    throw new Error("Missing setup-ci steps");
  }
  const step: unknown = action.runs.steps.find((value: { name?: string }) => value.name === "Fetch released Rust PTY host");
  if (!step || typeof step !== "object" || !("run" in step) || typeof step.run !== "string") throw new Error("Missing PTY host step");
  f.copy("scripts/ci-pty-host.sh");
  f.write("bin/bun", `#!/bin/sh
case "$2" in
  *'await stagePtyRelease'*) (probe() { ${probe}; }; probe setup-install); exit 3 ;;
  */ovis-pty-sidecar.json) (probe() { ${probe}; }; probe setup-download); exit 19 ;;
  *) exit 99 ;;
esac
`, 0o755);
  f.plant("bin/git", "setup-git", "echo fixture-tree");
  f.plant("bin/curl", "setup-curl", "echo 'Location: https://github.com/example/project/releases/tag/v1'");
  const ran = f.run(["/bin/bash", "-e", "-o", "pipefail", "-c", step.run], {
    PATH: `${join(f.dir, "bin")}:/usr/bin:/bin`, RUNNER_OS: "Linux", RUNNER_ARCH: "X64", REPOSITORY: "example/project", PTY_TREE: tree, BASH_ENV: "",
  });
  expect(ran.exitCode, ran.stderr.toString()).toBe(19);
  expect(f.seen()).toEqual(["setup-install:present", "setup-curl:", "setup-download:present"]);
});

linux("the PTY download step requests a later build without compiling or executing checkout code", () => {
  using f = fixture();
  f.plant("bin/bun", "setup-install", "exit 3");
  f.plant("bin/git", "setup-git", "echo fixture-tree");
  f.plant("bin/curl", "setup-curl", "exit 0");
  f.plant("bin/cargo", "unexpected-cargo", "exit 19");
  const output = f.write("outputs", "");
  const ran = f.run(["/bin/bash", join(root, "scripts/ci-pty-host.sh")], {
    PATH: `${join(f.dir, "bin")}:/usr/bin:/bin`, RUNNER_OS: "Linux", RUNNER_ARCH: "X64",
    REPOSITORY: "example/project", PTY_TREE: tree, GITHUB_OUTPUT: output, BASH_ENV: "",
  });
  expect(ran.exitCode, ran.stderr.toString()).toBe(0);
  expect(readFileSync(output, "utf8")).toBe("build=true\n");
  expect(f.seen()).toEqual(["setup-install:present", "setup-curl:"]);
});

linux("actionlint logs transient failures and stops as soon as the token is rejected", () => {
  using f = fixture();
  const preload = f.write("fetch.ts", `
    let anonymous = 0;
    globalThis.fetch = async (url, init) => {
      const host = new URL(url).hostname;
      const status = host === "api.github.com"
        ? new Headers(init.headers).has("authorization") ? 401 : 500
        : [408, 403, 200][anonymous++] ?? 500;
      console.log("fixture HTTP", status);
      return new Response(null, { status });
    };
  `);
  const ran = f.run([bin, "--preload", preload, join(root, "scripts/actionlint-asset.ts")]);
  const stderr = ran.stderr.toString();
  expect(ran.exitCode).not.toBe(0);
  expect(ran.stdout.toString().match(/fixture HTTP \d+/g)).toEqual(["fixture HTTP 408", "fixture HTTP 403", "fixture HTTP 401"]);
  expect(stderr).toContain("github.com: HTTP 408");
  expect(stderr).toContain("github.com: HTTP 403, then api.github.com: HTTP 401");
  expect(stderr).not.toContain(token);
});

linux("actionlint retries a response whose body fails after the headers arrived", () => {
  using f = fixture();
  const preload = f.write("fetch.ts", `
    let attempt = 0;
    globalThis.fetch = async () => {
      console.log("fixture attempt", ++attempt);
      if (attempt > 1) return new Response(null, { status: 404 });
      return new Response(new ReadableStream({
        start(controller) { controller.error(new Error("broken body, signed fixture URL")); },
      }));
    };
  `);
  const ran = f.run([bin, "--preload", preload, join(root, "scripts/check.ts"), "fast"]);
  expect(ran.exitCode).toBe(1);
  expect(ran.stdout.toString().match(/fixture attempt \d+/g)).toEqual(["fixture attempt 1", "fixture attempt 2"]);
  expect(ran.stderr.toString()).toContain("github.com: HTTP 404");
  expect(ran.stderr.toString()).not.toContain("signed fixture URL");
});

linux("check refuses a corrupt actionlint archive instead of running a cached executable", () => {
  using f = fixture();
  f.write(actionlintArchive, "corrupt fixture");
  f.plant(join(dirname(actionlintArchive), "actionlint"), "unchecked-actionlint", "exit 0");
  const ran = f.run([bin, join(root, "scripts/check.ts"), "fast"]);
  expect(ran.exitCode).toBe(1);
  expect(ran.stderr.toString()).toContain("archive did not match its pinned SHA-256");
  expect(f.seen()).toEqual([""]);
});
