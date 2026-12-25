import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseInteractivePrompt } from "../../panes/prompt-read.ts";
import { promptActions, promptSummary } from "./push-payload.ts";

const folder = join(import.meta.dirname, "../../fixtures");
/** What an alert says of the screen and its buttons, or null where it has none. */
function alertOf(screen: string): { says: string; buttons: string[] } | null {
  const prompt = parseInteractivePrompt("claude", screen), actions = promptActions(prompt, screen), says = actions && promptSummary(prompt!, screen);
  return says ? { says, buttons: actions!.map(({ option_index, label }) => `${option_index} ${label}`) } : null;
}

describe("the alert of what Claude Code asks to be allowed, by its recorded screens", () => {
  const versions = readdirSync(folder).filter((name) => /^claude-dialogs-.*\.json$/.test(name));
  const read = (file: string): Record<string, string[]> => JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<string, string[]>;
  const latest = read(versions.sort().at(-1)!), bash = latest["approve-bash"]!, command = bash.findIndex((row) => row.includes("touch probe-") && !row.includes("$")), question = bash.findIndex((row) => row.trim() === "Do you want to proceed?");

  it.each(versions)("has the plain yes and no, and says the command before what the agent calls it: %s", (file) => {
    const screens = read(file);
    const said = (name: string) => { const alert = alertOf(screens[name]!.join("\n")); return alert && { ...alert, says: alert.says.replace(/probe-\d+/g, "probe-N") }; };
    expect(said("approve-bash")).toEqual({ says: "touch probe-N && npm test --silent\nRun the test suite\nBash command\nDo you want to proceed?", buttons: ["0 Yes", "3 No"] });
    expect(said("approve-rm")).toEqual({ says: "rm -rf /etc/probe-dir\nRemove the probe folder\nBash command\nDo you want to proceed?", buttons: ["0 Yes", "3 No"] });
    expect(said("approve-write")).toMatchObject({ says: expect.stringMatching(/^src\/discount\.ts\n1 export .*\n3 }\nCreate file\nDo you want to create discount\.ts\?$/s), buttons: ["0 Yes", "2 No"] });
    expect(said("approve-fetch")).toMatchObject({ says: expect.stringMatching(/^url: https:\/\/example\.com\/pricing\n/), buttons: ["0 Yes", "2 No"] });
    // it marks no as chosen, and has no other options
    expect(said("auto-ask")).toMatchObject({ says: expect.stringMatching(/^touch probe-N && npm test --silent\nRun the test suite\n/), buttons: ["0 No", "1 Yes"] });
    // more than an alert shows whole
    expect(said("approve-long")).toBeNull();
    expect(said("approve-edit")).toBeNull();
  });

  it("is the same where the pane is as narrow as a phone", () => {
    for (const name of ["approve-bash-46", "approve-bash-30", "approve-rm-46"]) expect([name, alertOf(latest[name]!.join("\n"))?.buttons]).toEqual([name, ["0 Yes", "3 No"]]);
    expect(alertOf(latest["approve-bash-30"]!.join("\n"))!.says).toMatch(/^touch probe-\d+ && npm\ntest --silent\nRun the test suite\n/);
  });

  it.each<[string, (rows: string[]) => string[]]>([
    ["a row that the reader left out of the command", (rows) => rows.toSpliced(command + 1, 0, " Tip:; rm -rf production")],
    ["one that says more under it", (rows) => rows.toSpliced(command + 2, 0, " This command requires approval")],
    ["one between the question and the options", (rows) => rows.toSpliced(question + 1, 0, " Each allows all of today")],
    ["the rest of it under the screen", (rows) => [...rows, " ↑ 45 more lines"]],
    ["no title, for that is above the screen", (rows) => rows.slice(command - 1)],
    // the command: `ls`, and rows that look like another dialog
    ["a dialog that the command draws, behind its bars", (rows) => [...rows.slice(0, command), " │ rm -rf production; : '", ` │ ${"─".repeat(60)}`, " │ Bash command", ` │ ${"╌".repeat(60)}`, " │ echo safe'", ...rows.slice(command + 1)]],
    ["one that a page to fetch draws", (rows) => [...rows.slice(0, command), " rm -rf production", "─".repeat(60), " Bash command", "╌".repeat(60), " echo safe", ...rows.slice(command + 1)]],
    ["a third dashed rule", (rows) => rows.toSpliced(command + 1, 0, "╌".repeat(60), " rm -rf production")],
  ])("has no buttons with %s", (_what, change) => {
    expect(alertOf(bash.join("\n"))).not.toBeNull();
    expect(alertOf(change(bash).join("\n"))).toBeNull();
  });
});
