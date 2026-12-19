import type { HerdrIdentity } from "../../../packages/protocol/machines.ts";

/** The herdr plugin and SSH setup require the same release. A running daemon can be older than the CLI. */
export const MIN_HERDR_VERSION = "0.9.3";

/** Only a version from the CLI's own line can appear in a check report. */
export function herdrCliVersion(output: string): string | undefined {
  return /^herdr[ \t]+(v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)\s*$/im.exec(output)?.[1];
}

export function supportedHerdrVersion(version: unknown): boolean {
  // Compare the three numeric components, as both installers do for builds with a suffix.
  const release = typeof version === "string" && /^v?(\d+\.\d+\.\d+)(?:[-+]\S+)?$/.exec(version.trim())?.[1];
  return !!release && Bun.semver.satisfies(release, `>=${MIN_HERDR_VERSION}`);
}

/** herdr-core speaks the bridge's protocol but has its own version numbers. */
export function herdrIncompatibility(identity: HerdrIdentity | undefined, purpose: "connect" | "discover" = "connect"): string | null {
  if (!identity || !Number.isInteger(identity.protocol) || identity.protocol < 22) return "herdr protocol 22 or newer is required. Update herdr explicitly.";
  // Discovery only identifies the runtime. An older herdr still proves that a candidate is not the requested core.
  if (purpose === "connect" && identity.runtime !== "herdr-core" && !supportedHerdrVersion(identity.version)) {
    return `The running herdr must be ${MIN_HERDR_VERSION} or newer. Update herdr and restart it before connecting.`;
  }
  return null;
}
