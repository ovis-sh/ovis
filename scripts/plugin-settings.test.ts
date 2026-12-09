import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { adoptLegacyEnv } from "../server/legacy-env.ts";
import { ENV_FILES, readEnvFile, renameLegacySettings } from "./plugin-settings.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function configDir(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-settings-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, { mode: 0o600 });
  return dir;
}

/** what scripts/plugin.ts hands the server: the shell's settings, under the files', each old name moved */
function start(dir: string, shell: Record<string, string | undefined>): Record<string, string | undefined> {
  renameLegacySettings(dir, shell);
  const env: Record<string, string | undefined> = Object.assign({}, shell, ...ENV_FILES.map((name) => join(dir, name)).filter(existsSync).map(readEnvFile));
  adoptLegacyEnv(env);
  return env;
}

describe("settings under their names from before the rename", () => {
  it("keeps a token only the old name holds in Ovis's file: on this start, and on the next without the old name", () => {
    const dir = configDir({ env: "HOST=0.0.0.0\nHERDR_WEB_TOKEN=s3cret\n" });
    expect(start(dir, {})["OVIS_TOKEN"]).toBe("s3cret");
    expect(readFileSync(join(dir, "env"), "utf8")).toBe("HOST=0.0.0.0\nOVIS_TOKEN=s3cret\n");
    expect(readFileSync(join(dir, "env.bak"), "utf8")).toBe("HOST=0.0.0.0\nHERDR_WEB_TOKEN=s3cret\n");
    expect(statSync(join(dir, "env")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "env.bak")).mode & 0o777).toBe(0o600);
    const next = start(dir, {});
    expect(next["OVIS_TOKEN"]).toBe("s3cret");
    expect(next["HERDR_WEB_TOKEN"]).toBeUndefined();
  });

  it("keeps a token only a shell or service unit holds under the old name, and writes it to Ovis's file, not theirs", () => {
    const unit = configDir({ "ovis.service": "[Service]\nEnvironment=HERDR_WEB_TOKEN=s3cret\n" });
    const dir = configDir();
    const env = start(dir, { HERDR_WEB_TOKEN: "s3cret" });
    expect(env["OVIS_TOKEN"]).toBe("s3cret");
    // nothing this start launches (a terminal, an agent) is handed the old name
    expect("HERDR_WEB_TOKEN" in env).toBe(false);
    expect(readFileSync(join(dir, "env"), "utf8")).toBe("OVIS_TOKEN=s3cret\n");
    expect(statSync(join(dir, "env")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(unit, "ovis.service"), "utf8")).toBe("[Service]\nEnvironment=HERDR_WEB_TOKEN=s3cret\n");
    expect(start(dir, {})["OVIS_TOKEN"]).toBe("s3cret");
  });

  it("lets the new name win where both are set, and rewrites nothing", () => {
    const text = "HERDR_WEB_TOKEN=old\nOVIS_TOKEN=new\n";
    const dir = configDir({ ".env": text });
    expect(start(dir, {})["OVIS_TOKEN"]).toBe("new");
    expect(start(configDir(), { HERDR_WEB_TOKEN: "old", OVIS_TOKEN: "new" })["OVIS_TOKEN"]).toBe("new");
    const split = configDir({ env: "HERDR_WEB_TOKEN=old\n", ".env": "OVIS_TOKEN=new\n" });
    expect(start(split, {})["OVIS_TOKEN"]).toBe("new");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(text);
    expect(readFileSync(join(split, "env"), "utf8")).toBe("HERDR_WEB_TOKEN=old\n");
    expect(existsSync(join(dir, ".env.bak")) || existsSync(join(split, "env.bak"))).toBe(false);
  });

  it("changes nothing where neither name is set", () => {
    const dir = configDir({ env: "HOST=127.0.0.1\n" });
    const env = start(dir, { PORT: "7317" });
    expect(env["OVIS_TOKEN"]).toBeUndefined();
    expect(readFileSync(join(dir, "env"), "utf8")).toBe("HOST=127.0.0.1\n");
    expect(existsSync(join(dir, "env.bak"))).toBe(false);
    const empty = configDir();
    start(empty, {});
    expect(existsSync(join(empty, "env"))).toBe(false);
  });

  it("moves the other old settings the same way, the old ref under its own new name", () => {
    const dir = configDir({ env: "HERDR_WEB_STATE_DIR=/srv/ovis\nHERDR_WEB_UI_REF=main\n# HERDR_WEB_TOKEN=kept as written\n" });
    const env = start(dir, { HERDR_WEB_TELEMETRY: "0" });
    expect([env["OVIS_STATE_DIR"], env["OVIS_REF"], env["OVIS_TELEMETRY"]]).toEqual(["/srv/ovis", "main", "0"]);
    expect(readFileSync(join(dir, "env"), "utf8")).toBe("OVIS_STATE_DIR=/srv/ovis\nOVIS_REF=main\n# HERDR_WEB_TOKEN=kept as written\nOVIS_TELEMETRY=0\n");
  });
});
