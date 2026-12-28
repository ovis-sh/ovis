/**
 * What stands at the root of `dist` beside the client in `dist/next`: its page once more as index.html, without which every
 * installer and updater since the first release takes a build for none; what the build is (build.json); the notices; the
 * icons and the manifest of an installed app; and the worker, at the address of every one that was ever installed.
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";
import { taggedVersion } from "../packages/protocol/update.ts";
import { buildId, stampServiceWorker, withNewScreens } from "./service-worker-build.ts";

const repo = join(import.meta.dirname, "..");
/** The icons, the manifest and the worker, as they lie. */
export const PUBLIC = join(repo, "apps/web/public");
const git = (...asked: string[]): string | null => { try { return execFileSync("git", asked, { cwd: repo, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };

/** The version of this build: that of its tag, else the one of package.json. */
export const appVersion = (): string => taggedVersion(git("tag", "--points-at", "HEAD")?.split("\n") ?? []) ?? (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }).version;

/** What this build is made of and from, by name. Asked before the build, which writes files itself. */
export function aboutBuild(): Record<string, string> {
  const revision = git("rev-parse", "HEAD"), state = git("status", "--porcelain", "--untracked-files=normal");
  return { "THIRD_PARTY_NOTICES.md": readFileSync(join(repo, "THIRD_PARTY_NOTICES.md"), "utf8"), ...revision !== null && { "build.json": `${JSON.stringify({ revision, dirty: state !== "", version: appVersion() })}\n` } };
}

export function siteRoot(): Plugin {
  const about = aboutBuild();
  return {
    name: "site-root", apply: "build", enforce: "post",
    writeBundle: { order: "post", sequential: true, handler({ dir }, bundle) {
      const root = dirname(dir!);
      for (const old of readdirSync(root)) if (old !== "next") rmSync(join(root, old), { recursive: true });
      mkdirSync(root, { recursive: true });
      cpSync(PUBLIC, root, { recursive: true });
      cpSync(join(dir!, "index.html"), join(root, "index.html"));
      for (const [name, text] of Object.entries(about)) writeFileSync(join(root, name), text);
      const worker = join(root, "sw.js");
      writeFileSync(worker, withNewScreens(stampServiceWorker(readFileSync(worker, "utf8"), buildId(Object.keys(bundle)), [])));
    } },
  };
}
