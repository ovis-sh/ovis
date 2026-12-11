import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgePins, remoteIdentity, remotePin } from "./bridge-pins.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) { try { chmodSync(dir, 0o700); } catch {} rmSync(dir, { recursive: true, force: true }); } });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "ovis-bridge-pins-")); dirs.push(dir); return dir; };

describe("the pins of bridges that advertised the protected channel", () => {
  it("keeps every manager's pins: a write merges with what another wrote meanwhile", () => {
    const path = join(temp(), "bridge-pins.json");
    const first = new BridgePins(path), second = new BridgePins(path);
    first.add("a".repeat(64));
    second.add("b".repeat(64));
    first.add("a".repeat(64));
    const later = new BridgePins(path);
    expect([later.has("a".repeat(64)), later.has("b".repeat(64)), later.has("c".repeat(64))]).toEqual([true, true, false]);
  });

  it("never takes a file it cannot read as pins for none, and leaves it as it was", () => {
    const path = join(temp(), "bridge-pins.json");
    writeFileSync(path, "{\"pins\": ");
    const pins = new BridgePins(path);
    expect(() => pins.has("a".repeat(64))).toThrow();
    expect(() => pins.add("a".repeat(64))).toThrow();
    expect(readFileSync(path, "utf8")).toBe("{\"pins\": ");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("tells a pin it could not save", () => {
    const dir = join(temp(), "read-only");
    mkdirSync(dir, { mode: 0o500 });
    expect(() => new BridgePins(join(dir, "bridge-pins.json")).add("a".repeat(64))).toThrow();
  });

  it("names a PC by its host keys and login, the same in any order, and a slot of it by its herdr socket", () => {
    const keys = ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA1", "ecdsa-sha2-nistp256 AAAAE2VjZHNh2"];
    const pc = remoteIdentity(keys, "fixture", "pc:22");
    expect(remoteIdentity([...keys].reverse(), "fixture", "elsewhere:2222")).toBe(pc);
    expect(remoteIdentity(keys, "another", "pc:22")).not.toBe(pc);
    // with no host keys to read, the address stands in, never matching a PC named by its keys
    expect(remoteIdentity([], "fixture", "pc:22")).not.toBe(pc);
    expect(remotePin(pc, "/home/fixture/.config/herdr/herdr.sock")).not.toBe(remotePin(pc, "/home/fixture/.config/herdr/sessions/b/herdr.sock"));
  });
});
