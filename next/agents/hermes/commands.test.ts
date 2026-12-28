import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

it("discovers Hermes commands, bundles, trusted project skills and external skills", async () => {
  const root = mkdtempSync("/tmp/hermes-commands-"), home = join(root, "hermes"), project = join(root, "project"), external = join(root, "external");
  mkdirSync(join(home, "skills", "mine"), { recursive: true }); mkdirSync(join(home, "skill-bundles"), { recursive: true }); mkdirSync(join(project, ".git"), { recursive: true }); mkdirSync(join(project, ".hermes", "skills", "trusted"), { recursive: true }); mkdirSync(join(external, "outside"), { recursive: true });
  writeFileSync(join(home, "config.yaml"), `skills:\n  trusted_project_dirs: [${project}]\n  external_dirs: [${external}]\nquick_commands:\n  doctor:\n    description: Run doctor\n`);
  for (const path of [join(home, "skills", "mine", "SKILL.md"), join(project, ".hermes", "skills", "trusted", "SKILL.md"), join(external, "outside", "SKILL.md")]) writeFileSync(path, "---\ndescription: Skill\n---\nbody\n");
  writeFileSync(join(home, "skill-bundles", "work.yaml"), "name: Work Pack\nskills: [mine, trusted]\ndescription: Pack\n");
  const old = process.env["HERMES_HOME"]; process.env["HERMES_HOME"] = home;
  try {
    const { commands } = await import("./commands.ts"), names = (await commands(join(project, "src"))).map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["doctor", "work-pack", "mine", "trusted", "outside"]));
  } finally { if (old === undefined) delete process.env["HERMES_HOME"]; else process.env["HERMES_HOME"] = old; rmSync(root, { recursive: true, force: true }); }
});
