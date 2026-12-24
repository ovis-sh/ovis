import { readdir } from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import * as z from "zod/mini";

/** The person's own folder as every program finds it, by what its surroundings say first. */
export const homedir = (): string => process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] || os.homedir();

/** The folders a program keeps an account in: its usual one, where `set` points, and `~/.claude-work` and the like, by which people have a second one. */
export async function homesOf(name: string, set: string | undefined): Promise<string[]> {
  const beside = (await readdir(homedir()).catch(() => [])).filter((folder) => folder.startsWith(`${name}-`)).sort();
  return [...new Set([join(homedir(), name), ...set ? [set] : [], ...beside.map((folder) => join(homedir(), folder))])];
}

/** The file as `schema` reads it; null where it is none, or another one. */
export const readJson = async <Schema extends z.ZodMiniType>(path: string, schema: Schema): Promise<z.infer<Schema> | null> =>
  await Bun.file(path).json().then((value) => schema.safeParse(value).data ?? null, () => null);

/** The names whose reading waited for a person who never came, and since when: macOS puts up its window each time it is asked. */
const unanswered = new Map<string, number>(), AGAIN_MS = 3_600_000;

/** What macOS keeps under `name` in the login keychain; "locked" where it does not give it. */
export async function fromKeychain<Schema extends z.ZodMiniType>(name: string, schema: Schema): Promise<z.infer<Schema> | "locked" | null> {
  if (process.platform !== "darwin") return null;
  if (Date.now() - (unanswered.get(name) ?? -Infinity) < AGAIN_MS) return "locked";
  const run = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", name, "-w"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  const [text] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  if (run.signalCode) unanswered.set(name, Date.now());
  // 44: there is none of this name
  if (run.exitCode !== 0) return run.exitCode === 44 ? null : "locked";
  try { return schema.safeParse(JSON.parse(text)).data ?? null; } catch { return null; }
}

/** What a signed token says of its owner, unproven: only the maker can tell whether it holds. */
export function claims(token: string): unknown {
  try { return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")); } catch { return {}; }
}
