/**
 * The agent skills this Ovis ships (skills/<name>/SKILL.md, embedded in every build so a copy always matches the
 * running ovis), installed where coding agents read a person's skills: ~/.agents/skills, which Codex, OpenCode, pi,
 * Gemini CLI, omo, omp, Copilot, Grok and Hermes read (apps/host/skills/*.ts), and Claude Code's own skills folder
 * (CLAUDE_CONFIG_DIR, else ~/.claude), which it reads instead, where Claude Code's folder exists.
 *
 * Each copy is stamped with the app's version (metadata.version), and .ovis-skill.json beside it names that version and
 * the copy's sha256. Only a copy with that record and its hash is Ovis's: any other (edited, linked, written there by
 * the person, or reached through a link out of the home) is never written or removed. Every Ovis on the PC (the
 * desktop app, the herdr plugin, `ovis skill`) shares one home, so what is per person lives there too: whether the
 * person removed the skills, and the folders an install made (~/.config/ovis/agent-skills.json). A start installs or
 * updates the skills unless they were removed, and an Ovis older than a copy leaves that copy alone.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, isAbsolute } from "node:path";
import workspaceSkill from "../../../skills/ovis-workspace/SKILL.md" with { type: "text" };
import setupSkill from "../../../skills/ovis-setup/SKILL.md" with { type: "text" };
import type { AgentSkillCopy, AgentSkillPlace, AgentSkillsResponse } from "../../../packages/protocol/agent-skills.ts";
import { readJsonSync } from "../platform/fs-json.ts";

export const AGENT_SKILL_NAMES = ["ovis-workspace", "ovis-setup"] as const;
export type AgentSkillName = typeof AGENT_SKILL_NAMES[number];
const BUNDLED: Record<AgentSkillName, string> = { "ovis-workspace": workspaceSkill, "ovis-setup": setupSkill };

const MARKER = ".ovis-skill.json";
const LOCK = ".ovis-skill.lock";
/** a lock older than this is one its Ovis left behind: a write under it takes milliseconds */
const LOCK_STALE_MS = 60_000;
const REPOSITORY = "https://github.com/ovis-sh/ovis/blob";

export interface AgentSkillPlaces {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** the version of the Ovis that runs, stamped into every copy it writes */
  readonly version: string;
}

interface Root { place: AgentSkillPlace; dir: string; base: string }

/** Where the skills go, each with the folder no link may lead it out of; Claude Code's only where its folder exists. */
function roots({ home, env }: AgentSkillPlaces): readonly Root[] {
  const claude = env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
  return [
    { place: "agents", dir: join(home, ".agents", "skills"), base: home },
    ...lstatSync(claude, { throwIfNoEntry: false }) === undefined ? [] : [{ place: "claude" as const, dir: join(claude, "skills"), base: env["CLAUDE_CONFIG_DIR"] ? claude : home }],
  ];
}

const recordFile = ({ home, env }: AgentSkillPlaces): string => join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "ovis", "agent-skills.json");

interface PersonRecord { removed: boolean; created: string[] }

function readRecord(places: AgentSkillPlaces): PersonRecord {
  const record = readJsonSync<Partial<PersonRecord>>(recordFile(places));
  return { removed: record?.removed === true, created: Array.isArray(record?.created) ? record.created.filter((dir): dir is string => typeof dir === "string") : [] };
}

function writeRecord(places: AgentSkillPlaces, record: PersonRecord): void {
  const file = recordFile(places);
  mkdirSync(dirname(file), { recursive: true });
  writeAtomic(file, `${JSON.stringify(record)}\n`);
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A release's tag (v1.2.3), a beta's (beta/v1.2.3-beta.4). */
const tagOf = (version: string): string => version.includes("-beta.") ? `beta/v${version}` : `v${version}`;

/** Whether `a` is a later Ovis than `b`, a release later than its betas; a version that is neither is later than nothing. */
export function laterVersion(a: string, b: string): boolean {
  const parse = (version: string) => /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version)?.slice(1).map((part) => part === undefined ? Infinity : Number(part));
  const first = parse(a), second = parse(b);
  if (first === undefined || second === undefined) return false;
  for (let index = 0; index < 4; index++) if (first[index] !== second[index]) return first[index]! > second[index]!;
  return false;
}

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

/** Ovis's record of a copy: the version and hash it wrote, and the hash of the copy it replaced, for a write that stopped between the two files. */
interface Marker { version: string; sha256: string; replaces: string | null }

function readMarker(folder: string): Marker | null {
  const marker = readJsonSync<Partial<Marker>>(join(folder, MARKER));
  if (typeof marker?.version !== "string" || typeof marker.sha256 !== "string") return null;
  return { version: marker.version, sha256: marker.sha256, replaces: typeof marker.replaces === "string" ? marker.replaces : null };
}

/** Whether `dir`, as far as it exists, stays inside `base` once its links are followed. */
function within(dir: string, base: string): boolean {
  let existing = dir;
  while (lstatSync(existing, { throwIfNoEntry: false }) === undefined && dirname(existing) !== existing) existing = dirname(existing);
  try {
    const path = relative(realpathSync(base), realpathSync(existing));
    return path === "" || (!path.startsWith("..") && !isAbsolute(path));
  } catch { return false; }
}

interface Found { copy: AgentSkillCopy; marker: Marker | null; hash: string | null }

function find(name: AgentSkillName, { place, dir, base }: Root): Found {
  const folder = join(dir, name);
  const path = join(folder, "SKILL.md");
  const as = (state: "missing" | "customized", marker: Marker | null = null): Found => ({ copy: { place, path, state, version: null }, marker, hash: null });
  if (!within(dir, base)) return as("customized");
  const folderStat = lstatSync(folder, { throwIfNoEntry: false });
  if (folderStat === undefined) return as("missing");
  if (!folderStat.isDirectory()) return as("customized");
  const marker = readMarker(folder);
  const fileStat = lstatSync(path, { throwIfNoEntry: false });
  if (fileStat === undefined) return as("missing", marker);
  if (!fileStat.isFile() || marker === null) return as("customized");
  const hash = sha256(readFileSync(path, "utf8"));
  if (hash === marker.sha256) return { copy: { place, path, state: "installed", version: marker.version }, marker, hash };
  // a write that stopped after the record: the copy it replaced, of a version the record no longer names
  if (hash === marker.replaces) return { copy: { place, path, state: "installed", version: null }, marker, hash };
  return as("customized");
}

const found = (places: AgentSkillPlaces) => AGENT_SKILL_NAMES.map((name) => ({ name, copies: roots(places).map((root) => find(name, root)) }));

/** An Ovis copy a start of this version would write: one of an older version, or of a write that stopped. */
const updatable = (copy: AgentSkillCopy, version: string): boolean =>
  copy.state === "installed" && copy.version !== version && (copy.version === null || !laterVersion(copy.version, version));

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o644 });
  try { renameSync(temporary, path); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

export function agentSkillsStatus(places: AgentSkillPlaces): AgentSkillsResponse {
  const skills = found(places).map(({ name, copies }) => ({ name, copies: copies.map(({ copy }) => copy) }));
  return {
    app_version: places.version,
    removed: readRecord(places).removed,
    outdated: skills.some((skill) => skill.copies.some((copy) => updatable(copy, places.version))),
    skills,
  };
}

/** Runs `change` on every copy, and throws once for every copy it could not change, after trying them all. */
function eachCopy(places: AgentSkillPlaces, change: (name: AgentSkillName, root: Root, found: Found) => void): void {
  const failures: string[] = [];
  for (const name of AGENT_SKILL_NAMES) {
    for (const root of roots(places)) {
      try { change(name, root, find(name, root)); }
      catch (error) { failures.push(`${join(root.dir, name)}: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  if (failures.length > 0) throw new Error(`Some agent skills could not be changed: ${failures.join("; ")}`);
}

/** Whether the Ovis that took the lock at `path` is gone: its process ended, or the lock is older than any write. */
function staleLock(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || Date.now() - stat.mtimeMs > LOCK_STALE_MS) return true;
  const pid = Number(readFileSync(path, "utf8").trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/**
 * The copy in `folder` for this Ovis alone while it writes its record and skill (two files, which another Ovis of the PC
 * starting at the same moment could otherwise interleave into a copy neither takes for its own): the release, or null
 * while another Ovis holds it, whose copy is left to it.
 */
function lockCopy(folder: string): (() => void) | null {
  const path = join(folder, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !staleLock(path)) return null;
      rmSync(path, { force: true });
    }
  }
  return null;
}

/** Runs `write` on the copy in `folder` as it is under its lock; nothing while another Ovis holds it. */
function underLock(folder: string, name: AgentSkillName, root: Root, write: (now: Found) => void): void {
  const release = lockCopy(folder);
  if (release === null) return;
  try { write(find(name, root)); }
  finally { release(); }
}

/**
 * Installs the skills where they are missing and updates Ovis's own copies of an older version; a customized copy, and one
 * a later Ovis wrote, stay as they are. `automatic` (a start): nothing once the person removed them. Asked for: the removal
 * is undone.
 */
export function installAgentSkills(places: AgentSkillPlaces, { automatic }: { automatic: boolean }): AgentSkillsResponse {
  const record = readRecord(places);
  if (automatic && record.removed) return agentSkillsStatus(places);
  const created = new Set(record.created);
  const stays = (copy: AgentSkillCopy) => copy.state === "customized" || (copy.state === "installed" && !updatable(copy, places.version));
  try {
    eachCopy(places, (name, root, { copy }) => {
      if (stays(copy)) return;
      const folder = dirname(copy.path);
      const made = mkdirSync(folder, { recursive: true });
      if (made !== undefined) created.add(made);
      underLock(folder, name, root, ({ copy: now, marker, hash }) => {
        if (stays(now)) return;
        const text = renderAgentSkill(name, places.version);
        // the record first: a stop before the skill leaves the old copy, which the record still names (replaces)
        writeAtomic(join(folder, MARKER), `${JSON.stringify({ version: places.version, sha256: sha256(text), replaces: hash ?? marker?.sha256 ?? null } satisfies Marker)}\n`);
        writeAtomic(now.path, text);
      });
    });
  } finally {
    // what was written is recorded even when another copy failed: the removal is undone, and the folders made are known
    if (record.removed || created.size !== record.created.length) writeRecord(places, { removed: false, created: [...created] });
  }
  return agentSkillsStatus(places);
}

/** Takes away `folder` and the empty folders above it up to `top`, where nothing else is in them. */
function prune(folder: string, top: string): void {
  for (let dir = folder; ; dir = dirname(dir)) {
    try { rmdirSync(dir); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT") return;
      throw error;
    }
    if (dir === top || dirname(dir) === dir) return;
  }
}

/**
 * Removes Ovis's own copies and the folders its installs made (a customized copy stays, as do the person's files beside
 * one), and keeps them removed for every Ovis on this PC.
 */
export function removeAgentSkills(places: AgentSkillPlaces): AgentSkillsResponse {
  const record = readRecord(places);
  eachCopy(places, (name, root, { copy, marker }) => {
    if (copy.state !== "installed" && marker === null) return;
    const folder = dirname(copy.path);
    underLock(folder, name, root, ({ copy: now, marker: record }) => {
      if (now.state === "installed") rmSync(now.path, { force: true });
      if (now.state === "installed" || record !== null) rmSync(join(folder, MARKER), { force: true });
    });
    const top = record.created.filter((made) => { const path = relative(made, folder); return !path.startsWith("..") && !isAbsolute(path); })
      .sort((a, b) => a.length - b.length)[0];
    prune(folder, top ?? folder);
  });
  const left = record.created.filter((made) => lstatSync(made, { throwIfNoEntry: false }) !== undefined);
  writeRecord(places, { removed: true, created: left });
  return agentSkillsStatus(places);
}
