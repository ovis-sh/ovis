import { type Dirent, promises } from "node:fs";
import { join } from "node:path";
import { git } from "./changes.ts";

const KEPT_MS = 10_000, FOLDERS = 8, MOST_LIST = 16 * 1024 * 1024;
/** Where no Git tells which files are somebody's: so many, so deep and so long at most, and nothing of these. */
const WALK = { files: 20_000, deep: 8, ms: 1_500 }, SKIPPED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", ".next", ".cache", "Library", ".ssh", ".aws", ".gnupg", ".claude", ".codex"]);

/** The files below a folder that somebody means by a few letters of their name. */
export class Named {
  readonly #lists = new Map<string, { until: number; files: Promise<{ path: string; lower: string }[]> }>();

  /** Something was made: what was listed before does not have it. */
  forget(): void { this.#lists.clear(); }

  /** `plain`: without what begins with a dot. */
  async find(folder: string, words: string, { most = 20, plain = false } = {}): Promise<string[]> {
    const query = fold(words.trim());
    if (!query) return [];
    const best: { path: string; score: number }[] = [];
    for (const { path, lower } of await this.#of(folder)) {
      const score = plain && /(?:^|\/)\./.test(path) ? -1 : scoreOf(lower, query);
      if (score < 0 || (best.length === most && score <= best[most - 1]!.score)) continue;
      const at = best.findIndex((other) => other.score < score);
      best.splice(at < 0 ? best.length : at, 0, { path, score });
      best.length = Math.min(best.length, most);
    }
    return best.map(({ path }) => path);
  }

  #of(folder: string): Promise<{ path: string; lower: string }[]> {
    const now = Date.now(), kept = this.#lists.get(folder);
    if (kept && kept.until > now) return kept.files;
    const files = listed(folder).then((all) => [...new Set(all)].sort().map((path) => ({ path, lower: fold(path) })));
    this.#lists.delete(folder);
    this.#lists.set(folder, { until: now + KEPT_MS, files });
    files.catch(() => this.#lists.delete(folder));
    for (const old of this.#lists.keys()) if (this.#lists.size > FOLDERS) this.#lists.delete(old);
    return files;
  }
}

/** A Mac tells the names of files with their letters taken apart. */
const fold = (text: string): string => text.normalize("NFC").toLowerCase();

/** Better the further to the front it stands, in the name before the folders, and in a short one; then those that have its letters in this order. */
function scoreOf(path: string, query: string): number {
  const name = path.slice(path.lastIndexOf("/") + 1), at = path.indexOf(query);
  if (at >= 0) return 1_000_000 - at + (name.includes(query) ? 30 : 0) - path.length / 10_000;
  return inOrder(name, query) ? 100_000 - name.length : inOrder(path, query) ? 10_000 - path.length : -1;
}
function inOrder(text: string, query: string): boolean {
  let at = -1;
  for (const letter of query) if ((at = text.indexOf(letter, at + 1)) < 0) return false;
  return true;
}

async function listed(folder: string): Promise<string[]> {
  const told = await git(folder, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], MOST_LIST).catch(() => null);
  // of a folder that it ignores Git tells nothing
  return told?.text ? told.text.split("\0").slice(0, -1) : await walked(folder);
}

async function walked(folder: string): Promise<string[]> {
  const files: string[] = [], over = Date.now() + WALK.ms;
  let level = [""];
  for (let deep = 0; deep < WALK.deep && level.length > 0; deep++) {
    const next: string[] = [];
    for (const below of level) {
      if (files.length >= WALK.files || Date.now() > over) return files;
      const entries: Dirent[] = await promises.readdir(join(folder, below), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) next.push(`${below}${entry.name}/`); } else if (entry.isFile() && files.length < WALK.files) files.push(below + entry.name);
      }
    }
    level = next;
  }
  return files;
}
