import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Command } from "../agent.ts";
import { beside, surroundings } from "../homes.fixture.ts";

const PROJECT = "OPENCODE_DISABLE_PROJECT_CONFIG", CLAUDE = "OPENCODE_DISABLE_CLAUDE_CODE", ITS = "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", CONFIG = "OPENCODE_CONFIG_DIR", XDG = "XDG_CONFIG_HOME", NAMES = [PROJECT, CLAUDE, ITS, "OPENCODE_DISABLE_EXTERNAL_SKILLS", CONFIG, XDG];
const root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-skills-"))), PATH = `${join(root, "bin")}:${process.env["PATH"]}`, ours = surroundings(["PATH", "HOME", ...NAMES]);
const put = (file: string, text: string, mode?: number): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, { mode }); };
// the program that tells its version here is a script
beforeAll(() => { put(join(root, "bin/opencode"), "#!/bin/sh\necho 2.7.0\n", 0o755); });
afterAll(() => { ours.done(); rmSync(root, { recursive: true }); });

/** The folders in which its second version looks for skills, of a person whose agent works in `work/shop`, by what that was given: as its own source has them (packages/core/src/config). */
const PLACES: Record<string, (was: (name: string) => boolean) => boolean> = {
  ".config/opencode/skills": (was) => !was(CONFIG) && !was(XDG), ".config/opencode/skill": (was) => !was(CONFIG) && !was(XDG), "elsewhere/opencode/skills": (was) => was(XDG) && !was(CONFIG), "moved/skills": (was) => was(CONFIG),
  ".claude/skills": (was) => !was(CLAUDE) && !was(ITS), ".agents/skills": () => true,
  "work/shop/.opencode/skills": (was) => !was(PROJECT), "work/shop/.opencode/skill": (was) => !was(PROJECT), "work/shop/.claude/skills": (was) => !was(PROJECT) && !was(CLAUDE) && !was(ITS), "work/shop/.agents/skills": (was) => !was(PROJECT),
  // over its repository too
  "work/.opencode/skills": (was) => !was(PROJECT), "work/.agents/skills": (was) => !was(PROJECT),
  // as somebody wrote them into its settings: seen from where it works, and from home
  "work/shop/more": (was) => !was(PROJECT), "mine": (was) => !was(PROJECT),
  "work/shop/skills": () => false, ".opencode-old/skills": () => false,
};
/** How a skill lies in such a folder, and whether it is one. */
const SHAPES: Record<string, { file: (name: string) => string; isOne: boolean }> = {
  "a folder": { file: (name) => `${name}/SKILL.md`, isOne: true }, "a folder in others": { file: (name) => `team/web/${name}/SKILL.md`, isOne: true }, "a file": { file: (name) => `${name}.md`, isOne: true },
  "a file in a folder": { file: (name) => `team/${name}.md`, isOne: false }, "a folder without one": { file: (name) => `${name}/README.md`, isOne: false },
};
const name = fc.oneof(fc.constantFrom("effect", "Write_Tests", "배포", "two words", "at@home"), fc.stringMatching(/^[a-z\d]{1,9}(?:[-_.][a-z\d]{1,9}){0,2}$/)).map((name) => `zz-${name}`);
/** Whatever is said in it: another name, as Claude and version 1 do not take it, no word about itself, or nothing at the top. */
const text = fc.constantFrom("---\nname: another\ndescription: Written here\n---\n", "---\ndescription: Written here\n---\n", "---\nname: 3\n---\n", "Only words\n");
const skills = fc.uniqueArray(fc.record({ name, at: fc.constantFrom(...Object.keys(PLACES)), shape: fc.constantFrom(...Object.keys(SHAPES)), text }), { selector: ({ name }) => name.toLowerCase(), maxLength: 8 });
/** One in each of those folders. */
const everywhere = Object.keys(PLACES).map((at, i) => ({ name: `zz-of-${i}`, at, shape: "a folder", text: "Only words\n" }));

it.skipIf(process.platform === "win32")("offers behind an @ each skill that the OpenCode 2 of a pane finds in its folders, by the name that its own list has for it, whatever moved those and whatever the server was given (#1489, #1441, #8942)", async () => {
  // which version there is, it asks once
  const { commands, hasRow } = await import("./commands.ts?second" as string) as typeof import("./commands.ts");
  let made = 0;
  await fc.assert(fc.asyncProperty(skills, fc.subarray(NAMES), fc.subarray(NAMES), async (skills, given, server) => {
    const home = join(root, `home${made++}`), shop = join(home, "work/shop"), told = (names: readonly string[]): Record<string, string> => ({ HOME: home, ...Object.fromEntries(names.map((name) => [name, name === CONFIG ? join(home, "moved") : name === XDG ? join(home, "elsewhere") : "1"])) });
    mkdirSync(join(shop, ".git"), { recursive: true });
    put(join(shop, "opencode.json"), JSON.stringify({ skills: ["./more", "~/mine", "https://example.com/skills"], command: { "zz-command": { description: "Written here" } } }));
    for (const { name, at, shape, text } of skills) put(join(home, at, SHAPES[shape]!.file(name)), text);
    const menu = async (given: readonly string[], processes: Parameters<typeof commands>[1] = []): Promise<Command[]> => { ours.give({ PATH, ...told(given) }); return await commands(shop, processes); };
    // elsewhere nobody sees for certain what a program was given, and the server's own count
    const all = process.platform !== "linux" ? await menu(given) : await beside(told(given), async (pid) => await menu(server, [{ pid, argv: ["opencode"] }]));
    // whoever runs this has skills over this folder perhaps
    const offered = all.filter(({ name }) => name.startsWith("zz-") && name !== "zz-command"), was = (name: string): boolean => given.includes(name);
    // its list closes at a blank, and begins anew at an @
    const found = skills.filter(({ name, at, shape }) => PLACES[at]!(was) && SHAPES[shape]!.isOne && !/[\s@]/.test(name));
    expect(offered.map(({ about: _about, ...skill }) => skill)).toEqual(found.map(({ name }) => ({ name, sign: "@" as const, inside: true as const })).sort((a, b) => a.name.localeCompare(b.name)));
    // and none of them is a command: of `/zz-effect` nobody here knows
    ours.give({ PATH, ...told(given) });
    expect(await Promise.all(found.map(async ({ name }) => await hasRow(name, { folder: shop, processes: [] }, false)))).toEqual(found.map(() => null));
  }), { numRuns: 60, examples: [
    [[{ name: "zz-effect", at: ".claude/skills", shape: "a folder", text: "---\nname: another\ndescription: Written here\n---\n" }, { name: "zz-3d", at: "work/.opencode/skills", shape: "a file", text: "Only words\n" }], [], []],
    [everywhere, [], []], [everywhere, [XDG], []], [everywhere, [], [XDG]], [everywhere, [CONFIG, XDG], []], [everywhere, [PROJECT, CLAUDE, CONFIG], [XDG, ITS]],
  ] });
}, 30_000);
