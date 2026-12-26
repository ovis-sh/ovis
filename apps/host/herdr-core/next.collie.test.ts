import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeOf } from "../../../next/server/collie.fixture.ts";
import { collieOn } from "./next.ts";

const all = realpathSync(mkdtempSync(join(tmpdir(), "collie-on-"))), before = process.env["OVIS_COLLIE"];
afterEach(() => { if (before === undefined) delete process.env["OVIS_COLLIE"]; else process.env["OVIS_COLLIE"] = before; rmSync(all, { recursive: true, force: true }); });

it.skipIf(process.platform === "win32")("has Collie in one Ovis of those that share a state folder, and in the next one once that has ended", () => {
  const folder = join(all, "ovis"), said = spyOn(console, "error").mockImplementation(() => {});
  const on = () => collieOn(runtimeOf(), folder, []);
  process.env["OVIS_COLLIE"] = "";
  expect([on(), existsSync(`${folder}-collie`)]).toEqual([null, false]);
  process.env["OVIS_COLLIE"] = "1";
  // no state folder, no Collie, and Ovis starts all the same
  expect(on()).toBeNull();
  Bun.spawnSync(["mkdir", folder]);
  const first = on();
  expect([first === null, on()]).toEqual([false, null]);
  expect(said.mock.calls.at(-1)).toEqual(["Ovis runs without Collie: another one that runs on the same state folder has it"]);
  first!.stop();
  const next = on();
  expect(next === null).toBe(false);
  next!.stop();
  said.mockRestore();
});
