/**
 * The agent skills this Ovis ships (skills/<name>/SKILL.md, embedded in every build so a copy always matches the
 * running ovis), installed where coding agents read a person's skills: ~/.agents/skills, which Codex, OpenCode, pi,
 * Gemini CLI, omo, omp, Copilot, Grok and Hermes read (apps/host/skills/*.ts), and Claude Code's own skills folder
 * (CLAUDE_CONFIG_DIR, else ~/.claude), which it reads instead. Each copy is stamped with the app's version
 * (metadata.version), and .ovis-skill.json beside it names that version and the copy's sha256. A copy without that
 * record (unless it is exactly a text this version ships), with another hash, or reached through a link is the
 * person's: Ovis never writes or removes it. A start (and so every update) installs or updates the skills unless the
 * person removed them; an install they ask for brings them back.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import workspaceSkill from "../../../skills/ovis-workspace/SKILL.md" with { type: "text" };
import setupSkill from "../../../skills/ovis-setup/SKILL.md" with { type: "text" };
import type { AgentSkillCopy, AgentSkillPlace, AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import { readJsonSync } from "../platform/fs-json.ts";

export const AGENT_SKILL_NAMES = ["ovis-workspace", "ovis-setup"] as const;
export type AgentSkillName = typeof AGENT_SKILL_NAMES[number];
const BUNDLED: Record<AgentSkillName, string> = { "ovis-workspace": workspaceSkill, "ovis-setup": setupSkill };

const MARKER = ".ovis-skill.json";
const STATE_FILE = "agent-skills.json";
const REPOSITORY = "https://github.com/ovis-sh/ovis/blob";

export interface AgentSkillPlaces {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** this Ovis's state folder, which keeps whether the person removed the skills */
  readonly stateDir: string;
  /** the version of the Ovis that runs, stamped into every copy it writes */
  readonly version: string;
}

function roots(places: AgentSkillPlaces): readonly { place: AgentSkillPlace; dir: string }[] {
  return [
    { place: "agents", dir: join(places.home, ".agents", "skills") },
    { place: "claude", dir: join(places.env["CLAUDE_CONFIG_DIR"] || join(places.home, ".claude"), "skills") },
  ];
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A release's tag (v1.2.3), a beta's (beta/v1.2.3-beta.4). */
const tagOf = (version: string): string => version.includes("-beta.") ? `beta/v${version}` : `v${version}`;

/**
 * The skill as it is installed: its links into the repository point at this version's tag on GitHub, as no checkout sits
 * beside an installed copy, and its frontmatter names the version (metadata.version). `version` null: the text as shipped.
 */
export function renderAgentSkill(name: AgentSkillName, version: string | null): string {
  const text = BUNDLED[name];
  if (version === null) return text;
  const linked = text.replace(/\]\((\.\.?\/[^)\s]+)\)/g, (whole, target: string) => {
    const inRepository = posix.join("skills", name, target);
    return inRepository.startsWith("..") ? whole : `](${REPOSITORY}/${tagOf(version)}/${inRepository})`;
  });
  const end = linked.indexOf("\n---\n", 4);
  if (!linked.startsWith("---\n") || end < 0) throw new Error(`skills/${name}/SKILL.md has no frontmatter`);
  const frontmatter = linked.slice(0, end);
  const stamp = `  version: "${version}"`;
  const stamped = /^metadata:[ \t]*$/m.test(frontmatter)
    ? frontmatter.replace(/^metadata:[ \t]*$/m, (line) => `${line}\n${stamp}`)
    : `${frontmatter}\nmetadata:\n${stamp}`;
  return stamped + linked.slice(end);
}

interface Marker { version: string; sha256: string }

function readMarker(folder: string): Marker | null {
  const marker = readJsonSync<Partial<Marker>>(join(folder, MARKER));
  return typeof marker?.version === "string" && typeof marker.sha256 === "string" ? { version: marker.version, sha256: marker.sha256 } : null;
}

function copyOf(name: AgentSkillName, place: AgentSkillPlace, dir: string, version: string): AgentSkillCopy {
  const folder = join(dir, name);
  const path = join(folder, "SKILL.md");
  const folderStat = lstatSync(folder, { throwIfNoEntry: false });
  if (folderStat === undefined) return { place, path, state: "missing", version: null };
  if (!folderStat.isDirectory()) return { place, path, state: "customized", version: null };
  const fileStat = lstatSync(path, { throwIfNoEntry: false });
  if (fileStat === undefined) return { place, path, state: "missing", version: null };
  if (!fileStat.isFile()) return { place, path, state: "customized", version: null };
  const text = readFileSync(path, "utf8");
  const marker = readMarker(folder);
  if (marker !== null && marker.sha256 === sha256(text)) return { place, path, state: "installed", version: marker.version };
  // what this version writes, whose record a stopped write did not reach, or the text it ships as the guide's curl wrote it
  if (text === renderAgentSkill(name, version)) return { place, path, state: "installed", version };
  if (text === renderAgentSkill(name, null)) return { place, path, state: "installed", version: null };
  return { place, path, state: "customized", version: null };
}

const removedByPerson = (stateDir: string): boolean => readJsonSync<{ removed?: unknown }>(join(stateDir, STATE_FILE))?.removed === true;

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o644 });
  renameSync(temporary, path);
}

export function agentSkillsStatus(places: AgentSkillPlaces): AgentSkillsResponse {
  return {
    app_version: places.version,
    removed: removedByPerson(places.stateDir),
    skills: AGENT_SKILL_NAMES.map((name) => ({ name, copies: roots(places).map(({ place, dir }) => copyOf(name, place, dir, places.version)) })),
  };
}

/** Runs `change` on every copy, and throws once for every copy it could not change, after trying them all. */
function eachCopy(places: AgentSkillPlaces, change: (name: AgentSkillName, copy: AgentSkillCopy) => void): void {
  const failures: string[] = [];
  for (const name of AGENT_SKILL_NAMES) {
    for (const { place, dir } of roots(places)) {
      const copy = copyOf(name, place, dir, places.version);
      try { change(name, copy); }
      catch (error) { failures.push(`${copy.path}: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  if (failures.length > 0) throw new Error(`Some agent skills could not be changed: ${failures.join("; ")}`);
}

/**
 * Installs the skills where they are missing and updates Ovis's own copies of another version; a customized copy stays as
 * it is. `automatic` (a start): nothing once the person removed them. Asked for: the removal is undone.
 */
export function installAgentSkills(places: AgentSkillPlaces, { automatic }: { automatic: boolean }): AgentSkillsResponse {
  if (automatic && removedByPerson(places.stateDir)) return agentSkillsStatus(places);
  if (!automatic) writeAtomic(join(places.stateDir, STATE_FILE), `${JSON.stringify({ removed: false })}\n`);
  eachCopy(places, (name, copy) => {
    if (copy.state === "customized") return;
    const text = renderAgentSkill(name, places.version);
    if (copy.state === "installed" && copy.version === places.version && readMarker(dirname(copy.path))?.sha256 === sha256(text)) return;
    mkdirSync(dirname(copy.path), { recursive: true });
    writeAtomic(copy.path, text);
    writeAtomic(join(dirname(copy.path), MARKER), `${JSON.stringify({ version: places.version, sha256: sha256(text) } satisfies Marker)}\n`);
  });
  return agentSkillsStatus(places);
}

/** Removes Ovis's own copies (a customized one stays, as do the person's files beside one), and keeps them removed. */
export function removeAgentSkills(places: AgentSkillPlaces): AgentSkillsResponse {
  writeAtomic(join(places.stateDir, STATE_FILE), `${JSON.stringify({ removed: true })}\n`);
  eachCopy(places, (_name, copy) => {
    if (copy.state !== "installed") return;
    const folder = dirname(copy.path);
    rmSync(copy.path, { force: true });
    rmSync(join(folder, MARKER), { force: true });
    try { rmdirSync(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY" && (error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  });
  return agentSkillsStatus(places);
}
