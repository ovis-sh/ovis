/**
 * How an agent that is installed on this PC is taken off it again, told from the file that runs: what a package manager put
 * there goes by that package manager, and what a vendor's own installer put there by its files. Only the program goes. Its
 * settings, sign-ins and conversations lie elsewhere and stay, so one that is installed again goes on with them.
 *
 * null where Ovis does not know: a script somebody wrote around an agent, a file outside the home folder, a folder that
 * needs another user's rights. Windows has none yet.
 */
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentCatalogEntry, CatalogPlatform } from "../../../packages/protocol/agent-catalog.ts";
import { quote } from "../platform/shell-quote.ts";
import type { AgentDetector } from "./agent-catalog-detect.ts";

const NPM_NAME = "((?:@[a-z0-9][\\w.-]*/)?[a-z0-9][\\w.-]*)";
const NPM = new RegExp(`^(.+)/lib/node_modules/${NPM_NAME}/`), BUN = new RegExp(`^(.+)/install/global/node_modules/${NPM_NAME}/`);
const BREW = /^(.+)\/(Cellar|Caskroom)\/([^/]+)\//, UV = /\/uv\/tools\/([^/]+)\//, PIPX = /\/pipx\/venvs\/([^/]+)\//;
/** What an executable that needs no other file begins with: ELF, and Mach-O for one processor or several. */
const COMPILED = new Set(["7f454c46", "cffaedfe", "cafebabe"]);

/** What an agent is called at npm where the catalog has another way to install it. */
const AT_NPM: Readonly<Record<string, readonly string[]>> = { claude: ["@anthropic-ai/claude-code"], pi: ["@earendil-works/pi-coding-agent"], omp: ["@oh-my-pi/pi-coding-agent"] };

const writable = (folder: string): boolean => { try { accessSync(folder, constants.W_OK | constants.X_OK); return true; } catch { return false; } };
function isCompiled(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const head = Buffer.alloc(4);
    return readSync(fd, head) === 4 && COMPILED.has(head.toString("hex"));
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}
/** The file by every name it has on the way: the links first, and then itself. */
function chainOf(file: string): string[] | null {
  const chain = [file];
  for (let at = file; lstatSync(at).isSymbolicLink();) {
    at = resolve(realpathSync(dirname(at)), readlinkSync(at));
    if (chain.includes(at) || chain.length > 8) return null;
    chain.push(at);
  }
  return chain;
}

/** For the installers that put more there than one file: where the program starts, and the folder that holds nothing else. */
const FOLDERS: Readonly<Record<string, { folder: string; is: (file: string, at: (path: string) => string) => boolean }>> = {
  // code.claude.com/docs/en/setup, "Uninstall a native installation" (read 2027-01-02)
  claude: { folder: ".local/share/claude", is: (file, at) => file.startsWith(at(".local/share/claude/versions/")) },
  // its launcher reads the release to run from there; sessions and sign-ins lie beside it
  pi: { folder: ".pi/agent/install", is: (file, at) => file === at(".pi/agent/bin/pi") && existsSync(at(".pi/agent/install/current-version")) },
  qwen: { folder: ".local/lib/qwen-code", is: (file, at) => file === at(".local/bin/qwen") && readFileSync(file, "utf8").trim() === `#!/usr/bin/env sh\nexec ${quote(at(".local/lib/qwen-code/bin/qwen"))} "$@"` },
};
function folderOf(id: string, file: string, home: string): string | null {
  const its = Object.hasOwn(FOLDERS, id) ? FOLDERS[id]! : null;
  return its?.is(file, (path) => join(home, path)) ? join(home, its.folder) : null;
}

/** The command that takes `executable` off this PC, for a POSIX shell. */
export function removalOf(entry: Pick<AgentCatalogEntry, "id" | "packages" | "detect">, executable: string, platform: CatalogPlatform | null, homeFolder = homedir()): string | null {
  if (platform !== "linux" && platform !== "macos") return null;
  try {
    const home = realpathSync(homeFolder), file = realpathSync(executable), ours = (manager: string, name: string): boolean => entry.packages.some((one) => one.startsWith(`${manager}:`) && one.slice(manager.length + 1).split("/").at(-1) === name.replace(/@latest$/, ""));
    const [, brewed = "", cellar, formula] = BREW.exec(file) ?? [], brew = join(brewed, "bin/brew");
    // of two Homebrews the one that has it
    if (formula && ours("brew", formula)) return !existsSync(brew) ? null : `${quote(brew)} uninstall ${cellar === "Caskroom" ? "--cask " : ""}${quote(formula)}`;
    const [, tool] = UV.exec(file) ?? [], [, venv] = PIPX.exec(file) ?? [];
    if (tool) return ours("uv", tool) ? `uv tool uninstall ${quote(tool)}` : null;
    if (venv) return ours("pipx", venv) ? `pipx uninstall ${quote(venv)}` : null;
    /** A package of another name may hold more than this agent. */
    const isIt = (name: string): boolean => entry.packages.includes(`npm:${name}`) || (Object.hasOwn(AT_NPM, entry.id) && AT_NPM[entry.id]!.includes(name));
    const [, bun, bunPackage] = BUN.exec(file) ?? [];
    if (bun && bunPackage) return isIt(bunPackage) && existsSync(join(bun, "bin/bun")) ? `${quote(join(bun, "bin/bun"))} remove -g ${quote(bunPackage)}` : null;
    const [, prefix, npmPackage] = NPM.exec(file) ?? [];
    if (prefix && npmPackage) {
      // a package in a project or in another program's own folder is none that npm installed for all
      if (!isIt(npmPackage) || !writable(join(prefix, "lib/node_modules")) || !writable(join(prefix, "bin")) || !existsSync(join(prefix, "lib/node_modules", npmPackage, "package.json"))) return null;
      const npm = join(prefix, "bin/npm");
      return `${existsSync(npm) ? quote(npm) : "npm"} uninstall -g --prefix ${quote(prefix)} ${quote(npmPackage)}`;
    }
    if (file.includes("/node_modules/")) return null;
    const chain = chainOf(executable), folder = folderOf(entry.id, file, home);
    // one of several versions leaves a folder behind that an installer may take for a whole one
    // a version manager leads the names of all its tools to one file of its own
    const isIts = entry.detect.binaries.some((name) => basename(file) === name || basename(file).startsWith(`${name}-`));
    if (chain === null || (folder === null && (!isIts || !isCompiled(file) || /\/_?versions\//.test(file)))) return null;
    const files = chain.filter((one) => folder === null || !one.startsWith(`${folder}/`)), places = [...files, ...folder === null ? [] : [folder]];
    if (!places.every((one) => realpathSync(dirname(one)).startsWith(`${home}/`) && writable(dirname(one)))) return null;
    return [`rm -f -- ${files.map(quote).join(" ")}`, ...folder === null ? [] : [`rm -rf -- ${quote(folder)}`]].join(" && ");
  } catch { return null; }
}

/** That of the agent as the detector finds it now. */
export async function removalHere(detector: AgentDetector, entry: AgentCatalogEntry, platform: CatalogPlatform | null, home?: string): Promise<string | null> {
  for (const binary of platform === null || platform === "windows" || entry.detect.unreliable_on?.[platform] !== undefined ? [] : entry.detect.binaries) {
    const found = await detector.executable(binary, entry.detect.install_dirs?.[platform!] ?? [], platform);
    if (found !== null) return removalOf(entry, found, platform, home);
  }
  return null;
}
