import type { Counts } from "../../../next/server/counts.ts";
import { DONE, PRESSED, SHOWN } from "../../../next/protocol/counted.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_SHOWN, type TelemetryCounter, type TelemetryIngress, type TelemetryShown, type TelemetrySurface, telemetrySurface } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import type { TelemetryVisit } from "./telemetry-records.ts";
import type { Telemetry } from "./telemetry.ts";

/** What the new client counts has a name here: another one does not compile. */
export const NEXT_COUNTED: readonly TelemetryCounter[] = [...DONE, ...PRESSED];
export const NEXT_SHOWN: readonly TelemetryShown[] = SHOWN;

/** The way each request to the new Ovis came in, which only this host's door knows (nextRoutes). */
const ways = new WeakMap<Request, TelemetryIngress>();
export const cameBy = (request: Request, way: TelemetryIngress): void => { ways.set(request, way); };

/** `x-ovis-screen`, as `mobile-pwa narrow`; null where it says no screen this host knows. */
function screenOf(request: Request): { surface: TelemetrySurface; width: "narrow" | "wide" } | null {
  const [surface, width] = (request.headers.get("x-ovis-screen") ?? "").split(" "), known = telemetrySurface(surface);
  return known && (width === "narrow" || width === "wide") ? { surface: known, width } : null;
}

const among = <T extends string>(names: readonly T[], given: readonly string[]): T[] => names.filter((name) => given.includes(name));

/** Counts the new client (next/) among the anonymous counts, on sides of its own. `visit` is how a visit of today's is counted. */
export function nextCounts(telemetry: Telemetry, visit: (visit: TelemetryVisit) => void): Counts {
  /** Counting stops nothing: what cannot be counted is only said. */
  const safely = <T>(act: () => T, otherwise: T): T => { try { return act(); } catch (error) { console.error("telemetry: the new client was not counted", error); return otherwise; } };
  return {
    opened: (request) => safely(() => {
      const screen = screenOf(request);
      if (!screen) return;
      telemetry.next[screen.width].open();
      visit({ surface: screen.surface, ingress: ways.get(request), next: true });
    }, undefined),
    used: (request, names, shown = []) => safely(() => {
      const screen = screenOf(request), uses = screen && telemetry.next[screen.width];
      if (!uses) return;
      for (const name of among(TELEMETRY_COUNTERS, names)) uses.count(name);
      for (const name of among(TELEMETRY_SHOWN, shown)) uses.open().shown.add(name);
    }, undefined),
    answering: (pane) => safely(() => {
      const ends = telemetry.answering(pane);
      // every card of the new client is read off the screen and answered with keys
      return (arrived: boolean) => safely(() => ends(arrived ? "screen" : null), undefined);
    }, () => {}),
    alert: (what) => safely(() => { telemetry.tally(`alerts_${what}`); }, undefined),
    untold: () => safely(() => { const { enabled, blocked_by_env, notice_seen } = telemetry.status(); return enabled && !blocked_by_env && !notice_seen; }, false),
    told: () => safely(() => { telemetry.change({ notice_seen: true, notice_version: NOTICE_VERSION }); }, undefined),
    // the one thing that must not fail in silence: who turns the counts off has to hear when they are not
    off: () => { telemetry.change({ enabled: false }); },
  };
}
