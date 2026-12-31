/** The skills of the second version of OpenCode, which stand in its list behind an `@`. */
import { join, resolve } from "node:path";
import type { Command } from "../agent.ts";
import { files, headOf, skillAt, skills } from "../commands.ts";
import { homedir } from "../homes.ts";

/** Those that it brings along, in the program itself. */
const BROUGHT: Command[] = [{ name: "opencode", about: "Answer questions about OpenCode itself, and set it up" }, { name: "report", about: "Report a problem of OpenCode" }];

/** The folders that it looks for skills in as well, as somebody wrote them into these settings. What it fetches from an address nobody else knows. */
export const further = ({ skills }: Record<string, unknown>, folder: string): string[] =>
  (Array.isArray(skills) ? skills : []).flatMap((at: unknown) => typeof at !== "string" || /^https?:/i.test(at) ? [] : /^~[\\/]/.test(at) ? join(homedir(), at.slice(2)) : resolve(folder, at));

const yaml = (text: string): unknown => { try { return Bun.YAML.parse(text) ?? {}; } catch { return undefined; } };
/**
 * What this version reads at the top of a skill (packages/core/src/config/markdown.ts). It leaves out one that is empty, one whose name or
 * word about itself is no text, and one whose head is no YAML, also once some of its values stand as text: one with a colon, since 2.2.7
 * one behind a `[tag]`, and since 2.7.0 any that alone is none, but never one that begins with a quote. That ends with its other quote for
 * this reader, and what follows in the row is the next one if it has a colon.
 */
const readsBy = (version: string) => (top: string): Record<string, unknown> | null => {
  const isFrom = (since: string): boolean => Bun.semver.order(version, since) >= 0, isLast = isFrom("2.7.0");
  const isText = (row: string, value: string): boolean => /^[[{]/.test(value) ? /[\]}]\s*\S/.test(value) && (value.includes(":") || isFrom("2.2.7")) : !/^["']/.test(value) && (value.includes(":") || isLast) && yaml(row) === undefined;
  const head = headOf(top).replace(/^([a-z_][\w.-]*[^\S\n]*:[^\S\n]*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'))[^\S\n]+(?=[^\s#].*:(?:\s|$))/gim, "$1\n"), of = yaml(head) ?? yaml(head.replace(/^([a-z_][\w.-]*)[^\S\n]*:[^\S\n]*(\S.*)$/gim, (row: string, key: string, value: string) => (isLast || /^\w+$/.test(key)) && isText(row, value) ? `${key}: |-\n  ${value}` : row));
  if (!top || typeof of !== "object" || Array.isArray(of)) return null;
  const all = of as Record<string, unknown>;
  return [all["name"], all["description"]].every((said) => said === undefined || typeof said === "string") ? all : null;
};
/** Those in these folders, as it looks there since 2.1.0: not in what a package manager put there. Each goes by its own folder, whatever name stands in it, or is a file by itself. The list closes at a blank, and begins anew at each `@`. */
export async function behindAt(roots: readonly string[], version: string): Promise<Command[]> {
  const reads = readsBy(version), isPackage = (at: string): boolean => /[\\/](?:node_modules|venv|__pycache__)(?:[\\/]|$)/.test(at);
  const found = await Promise.all(roots.map(async (root) => await skillAt(root, { reads }) ?? [...await skills(root, { deep: 6, reads, off: (folder) => isPackage(folder.slice(root.length)) }), ...await files(root, { deep: 1, reads })]));
  return [...found.flat(), ...BROUGHT].flatMap((skill) => skill.name.includes("@") ? [] : [{ ...skill, sign: "@", inside: true }]);
}
