import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AGENT_SKILL_NAMES, installAgentSkills, removeAgentSkills, renderAgentSkill, agentSkillsStatus, type AgentSkillPlaces } from "./agent-skills.ts";

let root: string;
let places: AgentSkillPlaces;
const at = (version: string): AgentSkillPlaces => ({ ...places, version });
const agentsCopy = (name: string) => join(root, "home", ".agents", "skills", name, "SKILL.md");
const claudeCopy = (name: string) => join(root, "home", ".claude", "skills", name, "SKILL.md");
const stampOf = (text: string): string | null => text.match(/^metadata:\n {2}version: "([^"]+)"$/m)?.[1] ?? null;
const copies = (status: ReturnType<typeof agentSkillsStatus>) => status.skills.flatMap((skill) => skill.copies.map((copy) => ({ name: skill.name, ...copy })));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-agent-skills-"));
  mkdirSync(join(root, "state"));
  places = { home: join(root, "home"), env: {}, stateDir: join(root, "state"), version: "0.5.17" };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("installAgentSkills", () => {
  it("installs every bundled skill where Claude Code and the ~/.agents readers look, stamped with this app's version", () => {
    const status = installAgentSkills(places, { automatic: true });
    for (const name of AGENT_SKILL_NAMES) {
      for (const file of [agentsCopy(name), claudeCopy(name)]) {
        const text = readFileSync(file, "utf8");
        expect(stampOf(text)).toBe("0.5.17");
        expect(text).toBe(renderAgentSkill(name, "0.5.17"));
      }
    }
    expect(copies(status).map(({ state, version }) => ({ state, version }))).toEqual(copies(status).map(() => ({ state: "installed", version: "0.5.17" })));
    expect(status.app_version).toBe("0.5.17");
  });

  it("follows CLAUDE_CONFIG_DIR for Claude Code's copy", () => {
    const config = join(root, "claude-config");
    installAgentSkills({ ...places, env: { CLAUDE_CONFIG_DIR: config } }, { automatic: true });
    expect(existsSync(join(config, "skills", "ovis-workspace", "SKILL.md"))).toBe(true);
    expect(existsSync(claudeCopy("ovis-workspace"))).toBe(false);
  });

  it("updates its own copy when the app's version changes", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    expect(stampOf(readFileSync(agentsCopy("ovis-workspace"), "utf8"))).toBe("0.5.16");
    const status = installAgentSkills(at("0.5.17"), { automatic: true });
    for (const name of AGENT_SKILL_NAMES) {
      expect(readFileSync(agentsCopy(name), "utf8")).toBe(renderAgentSkill(name, "0.5.17"));
      expect(readFileSync(claudeCopy(name), "utf8")).toBe(renderAgentSkill(name, "0.5.17"));
    }
    expect(copies(status).every((copy) => copy.state === "installed" && copy.version === "0.5.17")).toBe(true);
  });

  it("leaves a copy the person edited, and says it is customized", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    const edited = readFileSync(agentsCopy("ovis-workspace"), "utf8") + "\n- my own rule\n";
    writeFileSync(agentsCopy("ovis-workspace"), edited);
    const status = installAgentSkills(at("0.5.17"), { automatic: false });
    expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(edited);
    // the other copies are still Ovis's own, and updated
    expect(readFileSync(claudeCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
    expect(copies(status).find((copy) => copy.name === "ovis-workspace" && copy.place === "agents")).toMatchObject({ state: "customized", version: null });
    // nor is it removed
    removeAgentSkills(places);
    expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(edited);
  });

  it("leaves a copy the person wrote there before Ovis did, or linked there", () => {
    mkdirSync(join(root, "home", ".agents", "skills", "ovis-setup"), { recursive: true });
    writeFileSync(agentsCopy("ovis-setup"), "---\nname: ovis-setup\ndescription: mine\n---\n");
    const linkedFrom = join(root, "checkout", "skills", "ovis-workspace");
    mkdirSync(linkedFrom, { recursive: true });
    writeFileSync(join(linkedFrom, "SKILL.md"), "from my checkout\n");
    mkdirSync(join(root, "home", ".claude", "skills"), { recursive: true });
    symlinkSync(linkedFrom, join(root, "home", ".claude", "skills", "ovis-workspace"), "dir");

    const status = installAgentSkills(places, { automatic: true });
    expect(readFileSync(agentsCopy("ovis-setup"), "utf8")).toContain("description: mine");
    expect(lstatSync(join(root, "home", ".claude", "skills", "ovis-workspace")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(linkedFrom, "SKILL.md"), "utf8")).toBe("from my checkout\n");
    expect(copies(status).filter((copy) => copy.state === "customized").map(({ name, place }) => `${name}@${place}`).sort()).toEqual(["ovis-setup@agents", "ovis-workspace@claude"]);

    removeAgentSkills(places);
    expect(existsSync(join(linkedFrom, "SKILL.md"))).toBe(true);
    expect(readFileSync(agentsCopy("ovis-setup"), "utf8")).toContain("description: mine");
  });

  it("takes over a copy that is exactly the skill this version ships, as the guide's curl wrote it", () => {
    mkdirSync(join(root, "home", ".agents", "skills", "ovis-setup"), { recursive: true });
    writeFileSync(agentsCopy("ovis-setup"), renderAgentSkill("ovis-setup", null));
    const status = installAgentSkills(places, { automatic: true });
    expect(readFileSync(agentsCopy("ovis-setup"), "utf8")).toBe(renderAgentSkill("ovis-setup", "0.5.17"));
    expect(copies(status).find((copy) => copy.name === "ovis-setup" && copy.place === "agents")?.state).toBe("installed");
  });
});

describe("removeAgentSkills", () => {
  it("removes Ovis's copies, and a start after it installs nothing until the person installs again", () => {
    installAgentSkills(places, { automatic: true });
    const mine = join(root, "home", ".agents", "skills", "ovis-workspace", "notes.md");
    writeFileSync(mine, "a file of the person's beside the skill");
    const removed = removeAgentSkills(places);
    for (const name of AGENT_SKILL_NAMES) {
      expect(existsSync(agentsCopy(name))).toBe(false);
      expect(existsSync(claudeCopy(name))).toBe(false);
    }
    expect(existsSync(join(root, "home", ".claude", "skills", "ovis-setup"))).toBe(false);
    expect(readFileSync(mine, "utf8")).toBe("a file of the person's beside the skill");
    expect(removed.removed).toBe(true);
    expect(copies(removed).every((copy) => copy.state === "missing")).toBe(true);

    // the next start, an update's included, keeps it removed
    installAgentSkills(at("0.5.18"), { automatic: true });
    expect(existsSync(claudeCopy("ovis-workspace"))).toBe(false);
    expect(agentSkillsStatus(places).removed).toBe(true);

    // an install the person asks for puts them back, and starts keep them current again
    expect(installAgentSkills(places, { automatic: false }).removed).toBe(false);
    expect(readFileSync(claudeCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
    installAgentSkills(at("0.5.18"), { automatic: true });
    expect(stampOf(readFileSync(claudeCopy("ovis-workspace"), "utf8"))).toBe("0.5.18");
  });
});

describe("renderAgentSkill", () => {
  it("points the skill's repository links at this version's tag, where no checkout sits beside the copy", () => {
    const text = renderAgentSkill("ovis-workspace", "0.5.17");
    expect(text).not.toContain("](../../");
    expect(text).toContain("](https://github.com/ovis-sh/ovis/blob/v0.5.17/docs/");
    expect(renderAgentSkill("ovis-workspace", "0.5.17-beta.2")).toContain("](https://github.com/ovis-sh/ovis/blob/beta/v0.5.17-beta.2/docs/");
  });
});
