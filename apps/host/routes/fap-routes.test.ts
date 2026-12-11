import { describe, expect, it } from "bun:test";
import type { AccessVia, DeviceRole } from "../../../packages/protocol/access.ts";
import type { Access } from "../services/access/access.ts";
import { fapRefusal, fapSessionMode } from "./fap-routes.ts";

const VIAS: readonly AccessVia[] = ["local", "tailscale", "device", "token", "open", "portal", "relay"];
const ROLES: readonly DeviceRole[] = ["drive", "watch"];

describe("fapRefusal and fapSessionMode", () => {
  it("lets in owner drive and paired watch, and refuses an open install and Portal, for every via and role", () => {
    const decided: Record<string, string> = {};
    for (const via of VIAS) for (const role of ROLES) {
      const access: Access = { level: "full", via, role };
      decided[`${via}/${role}`] = fapRefusal(access)?.code ?? "in";
    }
    expect(decided).toEqual({
      "local/drive": "in", "local/watch": "in",
      "tailscale/drive": "in", "tailscale/watch": "in",
      "device/drive": "in", "device/watch": "in",
      "token/drive": "in", "token/watch": "in",
      "open/drive": "owner_only", "open/watch": "owner_only",
      "portal/drive": "owner_only", "portal/watch": "owner_only",
      "relay/drive": "in", "relay/watch": "in",
    });
  });

  it("answers 401 unauthorized for nobody known, 403 owner_only for open/portal, and allows paired watch and authorized bridges", () => {
    expect(fapRefusal({ level: "none", reason: "token_required" })).toMatchObject({ status: 401, code: "unauthorized" });
    expect(fapRefusal({ level: "none", reason: "token_required" }, true)).toBeNull();
    expect(fapRefusal({ level: "full", via: "device", role: "watch" })).toBeNull();
    expect(fapRefusal({ level: "full", via: "open", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "open", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
  });

  it("resolves operate for owner drive, strict read for paired watch, and honors ?mode=read without escalating watch", () => {
    const modes: Record<string, string | null> = {};
    for (const via of VIAS) for (const role of ROLES) {
      const access: Access = { level: "full", via, role };
      modes[`${via}/${role}`] = fapSessionMode(access);
    }
    expect(modes).toEqual({
      "local/drive": "operate", "local/watch": "read",
      "tailscale/drive": "operate", "tailscale/watch": "read",
      "device/drive": "operate", "device/watch": "read",
      "token/drive": "operate", "token/watch": "read",
      "open/drive": null, "open/watch": null,
      "portal/drive": null, "portal/watch": null,
      "relay/drive": "operate", "relay/watch": "read",
    });

    const readUrl = new URL("http://127.0.0.1/ws/fap?mode=read");
    const operateUrl = new URL("http://127.0.0.1/ws/fap?mode=operate");
    expect(fapSessionMode({ level: "full", via: "device", role: "drive" }, readUrl)).toBe("read");
    expect(fapSessionMode({ level: "full", via: "device", role: "watch" }, operateUrl)).toBe("read");
    expect(fapSessionMode({ level: "none", reason: "token_required" })).toBeNull();
    expect(fapSessionMode({ level: "none", reason: "token_required" }, undefined, true)).toBe("operate");
    expect(fapSessionMode({ level: "none", reason: "token_required" }, readUrl, true)).toBe("read");
  });
});
