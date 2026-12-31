import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../protocol/property.test-helpers.ts";
import { inNoTime, pane } from "./talk.fixture.ts";

const recording = (path: string): string => readFileSync(join(import.meta.dir, "../agents", path), "utf8");

const root = mkdtempSync(join(tmpdir(), "keys-")), ENV = ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "WSL_DISTRO_NAME", "WSL_INTEROP", "WSLENV"];
afterAll(() => rmSync(root, { recursive: true, force: true }));
/** As Pi and OmO look: their line empty, with these words in it, and with one more message in their queue. */
const LINES = Object.fromEntries((["pi", "omo"] as const).map((id) => {
  const idle = recording(id === "pi" ? "pi/recordings/1.4.0-idle.ansi" : "omo/recordings/5.1.203-idle.ansi"), rule = /\n(?=[^\n]*─{8,})/;
  const line = recording(id === "pi" ? "pi/recordings/1.4.0-pasted-lines.ansi" : "omo/recordings/5.1.203-pasted-lines.ansi").replace(/\[paste #\d+ \+\d+ lines\]/, "And this too");
  return [id, { idle, line, queued: idle.replace(rule, "\n Follow-up: And this too\n ↳ Alt+Up to edit all queued messages\n") }];
}));

interface Set { file: string | null; /** Its own keys by that, undefined where it goes by its usual one. */ keys: readonly string[] | undefined }
const OWN = ["ctrl+j", " ctrl+j ", "ctrl+q", "alt+enter", "Alt+Enter", "tab", "shift+tab", "ctrl+return", "f5", "super+k", "bogus", "x"];
const set: fc.Arbitrary<Set> = fc.oneof(
  { weight: 2, arbitrary: fc.constant<Set>({ file: null, keys: undefined }) },
  { weight: 1, arbitrary: fc.constantFrom("", "not json", "[]", "null", '{"app.message.followUp":7}', '{"app.message.dequeue":"ctrl+j"}').map((file): Set => ({ file, keys: undefined })) },
  { weight: 5, arbitrary: fc.record({ keys: fc.array(fc.constantFrom(...OWN), { maxLength: 3 }), isList: fc.boolean(), name: fc.constantFrom("app.message.followUp", "followUp"), mark: fc.constantFrom("", "\ufeff") }).map(({ keys, isList, name, mark }): Set => {
    const one = isList || keys.length !== 1;
    return { file: `${mark}${JSON.stringify({ [name]: one ? keys : keys[0], "app.message.dequeue": "alt+up" })}`, keys };
  }) },
);
/** As the runtimes call them. Two of these no runtime has, one only where the program has asked for it, and a letter by itself is not pressed: it is a word that is begun. */
const PRESSED: Readonly<Record<string, string>> = { " ctrl+j ": "ctrl+j", "Alt+Enter": "alt+enter", "ctrl+return": "ctrl+enter" }, UNKNOWN = new Set(["super+k", "bogus"]), ASKED = "ctrl+enter";
it("keeps a message for after the turn of a Pi or an OmO by the key that it goes by there, and types nothing where that has none (#7089, #8927)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!, before = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  let nth = 0;
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom("pi", "omo"), fc.constantFrom("linux", "wsl", "win32", "a PC with Linux", "a PC with Windows"), set, fc.constantFrom("usual", "given", "tilde", "address"), fc.boolean(), async (id, system, { file, keys }, place, hasAsked) => {
      const home = join(root, String(nth++)), folder = place === "usual" ? join(home, `.${id}`, "agent") : join(home, "of its own");
      mkdirSync(folder, { recursive: true });
      if (file !== null) writeFileSync(join(folder, "keybindings.json"), file);
      for (const name of ENV) delete process.env[name];
      process.env["HOME"] = process.env["USERPROFILE"] = home;
      // OmO takes no address
      if (place !== "usual") process.env[id === "pi" ? "PI_CODING_AGENT_DIR" : "OMO_CODING_AGENT_DIR"] = place === "tilde" ? `~/${relative(home, folder)}` : place === "address" && id === "pi" ? pathToFileURL(folder).href : folder;
      if (system === "wsl") process.env["WSL_DISTRO_NAME"] = "Ubuntu";
      Object.defineProperty(process, "platform", { ...platform, value: system === "win32" ? "win32" : "linux" });
      // what lies here is nothing to one that works on another PC
      const there = system === "a PC with Linux" ? "/srv/shop" : system === "a PC with Windows" ? "C:\\work\\shop" : undefined;
      const its = ((there === undefined ? keys : undefined) ?? [system.endsWith("inux") ? "alt+enter" : "ctrl+q"]).map((key) => PRESSED[key] ?? key), knows = (key: string): boolean => !UNKNOWN.has(key) && (hasAsked || key !== ASKED), can = its.filter((key) => key !== "x" && knows(key)), { idle, line, queued } = LINES[id]!;
      // any of its keys takes the words into its queue, and any other leaves them where they are
      const isTaken = (): boolean => typed.some((input) => "key" in input && its.includes(input.key));
      const { talk, typed } = pane(id, (after) => after === 0 ? idle : isTaken() ? queued : line, () => ({ status: "working" }), undefined, { key: 0, look: 0, knows, there });
      const { request: _, ...receipt } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: "And this too", files: [], conversation: null }));
      expect({ ...receipt, typed: typed.map((input) => "key" in input ? input.key : "words") }).toEqual(can.length > 0 ? { result: "delivered", typed: ["words", can[0]!] } : { result: "refused", why: "working", typed: [] });
    }), { numRuns: 120, examples: [["pi", "wsl", { file: null, keys: undefined }, "usual", true], ["omo", "win32", { file: null, keys: undefined }, "usual", true], ["pi", "linux", { file: '{"app.message.followUp":"ctrl+j"}', keys: ["ctrl+j"] }, "usual", true], ["pi", "linux", { file: '{"app.message.followUp":[]}', keys: [] }, "address", true],
      ["pi", "linux", { file: '{"app.message.followUp":["ctrl+enter","alt+enter"]}', keys: ["ctrl+return", "alt+enter"] }, "usual", false]] });
  } finally {
    Object.defineProperty(process, "platform", platform);
    for (const name of ENV) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
  }
}, 30_000);
