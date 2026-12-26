import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NEXT_SHARED_KEYS, pickSharedSettings, preferencesConflict as nextConflict, projectNextSettings, SHARED_PREFERENCE_KEYS, UPDATE_HEADER } from "../../../next/protocol/preferences.ts";
import { parsePreferencesConflict, preferencesConflict as hostConflict, SHARED_SETTING_KEYS, sharedPreferencesBody } from "../../../packages/protocol/preferences.ts";
import { nextSettings } from "./next-settings.ts";
import { handlePreferencesRequest, PreferenceStore } from "./preferences.ts";
import { updateRequestAllowed } from "./updates/update-api.ts";

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("next/protocol/preferences matches the real host contract", () => {
  it("keeps the exact shared setting list, drops device keys, and matches host 409 conflict shape", async () => {
    expect([...SHARED_PREFERENCE_KEYS]).toEqual([...SHARED_SETTING_KEYS]);
    for (const key of NEXT_SHARED_KEYS) expect(SHARED_SETTING_KEYS).toContain(key);
    expect(NEXT_SHARED_KEYS).not.toContain("alertInput" as never);
    expect(NEXT_SHARED_KEYS).not.toContain("alertDone" as never);

    const mixed = { theme: "light", alertInput: false, alertDone: "always", unknownKey: 1 };
    expect(pickSharedSettings(mixed)).toEqual(sharedPreferencesBody({ settings: mixed })!.settings);
    expect(pickSharedSettings(mixed)).toEqual({ theme: "light" });

    const dir = mkdtempSync(join(tmpdir(), "next-settings-contract-"));
    dirs.push(dir);
    const store = new PreferenceStore(dir);
    const first = await handlePreferencesRequest(new Request("http://127.0.0.1/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { theme: "light", alertInput: false, alertDone: "always" } }),
    }), store);
    expect(first.status).toBe(200);
    const saved = await first.json() as { revision: number; settings: Record<string, unknown> };
    expect(saved.settings).toEqual({ theme: "light" });

    const conflict = await handlePreferencesRequest(new Request("http://127.0.0.1/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { quickReplies: ["x"] }, expected_revision: 0 }),
    }), store);
    expect(conflict.status).toBe(409);
    const body = await conflict.json();
    expect(parsePreferencesConflict(body)).not.toBeNull();
    expect(body.error.code).toBe(nextConflict({ revision: saved.revision, settings: saved.settings }).error.code);
    expect(body.current.revision).toBe(saved.revision);
    expect(nextConflict({ revision: 2, settings: { theme: "dark" } })).toEqual(hostConflict({ revision: 2, settings: { theme: "dark" } }));
  });

  it("matches nextSettings projection and updateRequestAllowed header", () => {
    const stored = { theme: "dark", showUsage: true, customThemes: { themes: [{ id: "imp", name: "Mine" }], dark: "imp", light: null } };
    expect(projectNextSettings(stored)).toEqual(nextSettings(stored));
    expect("showUsage" in projectNextSettings(stored)).toBe(false);
    expect(projectNextSettings(stored)["customThemes"]).toEqual({ dark: "imp", light: null });

    expect(updateRequestAllowed(new Request("http://127.0.0.1/api/telemetry", { method: "POST" }))).toBe(false);
    expect(updateRequestAllowed(new Request("http://127.0.0.1/api/telemetry", { method: "POST", headers: { [UPDATE_HEADER]: "1" } }))).toBe(true);
  });
});
