import { expect, it } from "bun:test";
import { supportedHcVersion } from "./hc-version.ts";

it("accepts the hc minimum and newer releases in numeric order", () => {
  for (const version of ["0.1.23", "0.1.23+build.1", "0.1.24-beta.1", "0.1.100", "0.2.0", "1.0.0"]) {
    expect(supportedHcVersion(version), version).toBe(true);
  }
  for (const version of ["0.1.17", "0.1.18", "0.1.22", "0.1.23-rc.1", "0.1", "hc 0.1.23", "unreadable", "0.1.23garbage", "", undefined, null, 1]) {
    expect(supportedHcVersion(version), String(version)).toBe(false);
  }
});
