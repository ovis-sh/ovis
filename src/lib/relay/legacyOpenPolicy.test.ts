import { expect, it } from "bun:test";
import { memoryAccountStore, type AccountStore } from "../account/store.ts";
import { readNewWindows } from "./legacyOpenPolicy.ts";
import { openPage } from "../page.fixture.ts";

it("imports an old hold alongside a current hold written by another tab", async () => {
  const page = openPage(), saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
  try {
    const old = "a".repeat(32), current = "b".repeat(32), until = Date.now() + 3600000;
    localStorage.setItem(`ovis-new-pc:${old}`, String(until));
    const db = memoryAccountStore();
    const read = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    // Another tab publishes a fresh hold after the migrator's first snapshot, before its write.
    const racing: AccountStore = { ...db, async get(name) {
      const snapshot = await db.get(name);
      read.resolve(); await resume.promise;
      return snapshot;
    }, async updateMany(names, change) {
      read.resolve(); await resume.promise;
      return db.updateMany(names, change);
    } };
    const migration = readNewWindows(racing);
    await read.promise;
    await db.set("new_windows", { [old]: until - 100, [current]: until + 1 });
    resume.resolve();
    expect(await migration).toEqual({ [old]: until, [current]: until + 1 });
    expect(await db.get("new_windows")).toEqual({ [old]: until, [current]: until + 1 });
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage");
    await page.close();
  }
}, 5000);
