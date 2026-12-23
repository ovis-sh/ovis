/**
 * When the settings that differ from their defaults (lib/settingsCounting.ts) are told to this page's own server, which
 * counts the days (packages/protocol/telemetry-settings.ts). As with the button counts (lib/usageCounters.ts), nothing is
 * told before the server's word: counts on, not blocked, its current notice shown, and the same list of settings.
 *
 * A day counts for a value only when the app was opened with it: loaded, looked at again, or first touched on a new day in
 * a page left open, and still in view OPENED_MS later. A page that reloads was not opened by that. A change is told once
 * it has stood for SETTLED_MS, so one taken back within a minute never was; an app opened again meanwhile is told with the
 * values from before it. A change heard before anything was pressed since the app was opened was made on another device or
 * in another tab: this one was opened with it. One telling waits for the answer to the last, so none overtakes a newer one.
 */
import { useEffect } from "react";
import { COUNTS_ON, SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import type { TelemetryDeviceKind, TelemetrySettingsReading } from "../../../../packages/protocol/telemetry-settings.ts";
import type { TelemetryStatus } from "../../../../packages/protocol/telemetry.ts";
import { changeTelemetry, onTelemetryStatus } from "./api.ts";
import { MOBILE_TERMINAL_QUERY, storedSettings } from "./settings.ts";
import { changedSettings } from "./settingsCounting.ts";
import { useSettingsStore } from "./settingsSelectors.ts";
import { currentSurface } from "./telemetrySurface.ts";
import { countingAllowed, tally } from "./usageCounters.ts";

export const OPENED_MS = 3_000;
export const SETTLED_MS = 60_000;
const RETRY_MS = 60_000;
const MAX_RETRIES = 3;

type Changed = TelemetrySettingsReading["changed"];

export interface SettingsCountOptions {
  /** whether this build counts at all (COUNTS_ON) */
  on: boolean;
  send: (reading: TelemetrySettingsReading) => Promise<unknown>;
  /** this browser's random key for the count, made when first asked for; null where nothing can be stored */
  device: () => string | null;
  forgetDevice: () => void;
  kind: () => TelemetryDeviceKind;
  visible: () => boolean;
  /** the UTC day this tab was last opened on, kept over a reload */
  openedDay: { read: () => string | null; write: (day: string) => void };
  now: () => number;
  setTimer: (fn: () => void, ms: number) => () => void;
}

export function createSettingsCount(options: SettingsCountOptions) {
  let status: TelemetryStatus | null = null;
  /** the server refused a reading (a device that can only watch): this page tells no more */
  let refused = false;
  /** what differs from the defaults now; null until the page knows the settings all browsers share */
  let read: ((core: boolean) => Changed) | null = null;
  /** what is told: the last values that stood for SETTLED_MS */
  let settled: Changed = {};
  let seen = "";
  /** when a change not told yet was made */
  let changedAt: number | null = null;
  /** an opening not told yet */
  let opening = false;
  let told = "";
  let toldOpened = "";
  let retries = 0;
  /** something was pressed here since the app was opened */
  let pressed = false;
  /** a reading is on its way, and whether there is more to tell once it is answered */
  let sending = false;
  let waiting = false;
  /** the UTC day this tab was last opened on */
  let openDay: string | null = null;
  let cancelTell: (() => void) | null = null;
  let cancelSettle: (() => void) | null = null;

  const today = (): string => new Date(options.now()).toISOString().slice(0, 10);
  const allowed = (): boolean => options.on && !refused && countingAllowed(status) && status?.settings_list === SETTINGS_LIST;
  const values = (): Changed => read?.(status?.active.runtime === "herdr-core") ?? {};
  const takeValues = (): void => { settled = values(); seen = JSON.stringify(settled); changedAt = null; };
  const tellIn = (ms: number): void => {
    cancelTell?.();
    cancelTell = options.setTimer(() => { cancelTell = null; tell(); }, ms);
  };

  function tell(): void {
    if (read === null || !allowed()) return;
    if (sending) { waiting = true; return; }
    if (changedAt === null || options.now() - changedAt >= SETTLED_MS) takeValues();
    const generation = status?.counts_generation ?? 0;
    const key = `${today()} ${generation} ${JSON.stringify(settled)}`;
    const opened = opening;
    opening = false;
    if (told === key && (!opened || toldOpened === key)) return;
    const device = options.device();
    if (device === null) return;
    told = key;
    if (opened) toldOpened = key;
    sending = true;
    const answered = (): void => {
      sending = false;
      if (!waiting) return;
      waiting = false;
      tell();
    };
    options.send({ list: SETTINGS_LIST, device, kind: options.kind(), opened, changed: settled, generation }).then(() => { retries = 0; answered(); }, (error: unknown) => {
      if ((error as { status?: unknown } | null)?.status === 403) { refused = true; return; }
      if (told === key) told = "";
      if (toldOpened === key) toldOpened = "";
      opening ||= opened && options.visible();
      if (retries < MAX_RETRIES) { retries += 1; tellIn(RETRY_MS); }
      answered();
    });
  }

  const opened = (): void => {
    if (!options.visible()) return;
    opening = true;
    pressed = false;
    openDay = today();
    options.openedDay.write(openDay);
    tellIn(OPENED_MS);
  };

  return {
    opened,
    /** a press or a key in the page: the day's first is an opening, where the page stood open since an earlier day */
    touched(): void {
      if (read !== null && openDay !== today()) opened();
      pressed = true;
    },
    /** out of view: what was open for less than OPENED_MS was not opened */
    left(): void { opening = false; },
    /** a setting of this tab may have changed */
    changed(): void {
      if (read === null) return;
      const now = JSON.stringify(values());
      if (now === seen) return;
      if (!pressed && changedAt === null && options.visible()) {
        takeValues();
        opening ||= openDay === today();
        if (cancelTell === null) tell();
        return;
      }
      seen = now;
      changedAt = options.now();
      cancelSettle?.();
      cancelSettle = options.setTimer(() => { cancelSettle = null; tell(); }, SETTLED_MS);
    },
    heard(next: TelemetryStatus | null): void {
      // a late answer from before an off says nothing about now
      if (next?.counts_generation !== undefined && status?.counts_generation !== undefined && next.counts_generation < status.counts_generation) return;
      const first = status === null;
      const before = allowed() ? status?.counts_generation : null;
      status = next;
      if (next?.enabled === false) options.forgetDevice();
      if (!allowed() || before === next?.counts_generation) return;
      // counting began, or began anew after an off, in an app that is open; heard for the first time, it only lets go what waits
      if (first) tellIn(OPENED_MS);
      else opened();
    },
    /** `source` reads the settings from here on; what it returns stops it */
    start(source: (core: boolean) => Changed, reloaded: boolean): () => void {
      read = source;
      openDay = options.openedDay.read();
      takeValues();
      if (reloaded) tellIn(OPENED_MS);
      else opened();
      return () => {
        read = null;
        cancelTell?.();
        cancelSettle?.();
        cancelTell = cancelSettle = null;
      };
    },
  };
}

const DEVICE_STORAGE_KEY = "ovis:count-device";
const OPENED_STORAGE_KEY = "ovis:count-opened";

function readDevice(): string | null {
  try {
    const kept = window.localStorage.getItem(DEVICE_STORAGE_KEY);
    if (kept !== null && /^[0-9a-f]{32}$/.test(kept)) return kept;
    const made = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    window.localStorage.setItem(DEVICE_STORAGE_KEY, made);
    return made;
  } catch {
    return null;
  }
}

function deviceKind(): TelemetryDeviceKind {
  switch (currentSurface()) {
    case "ios-app": case "android-app": case "mobile-pwa": case "mobile-browser": return "phone";
    case "mac-app": case "pwa": case "browser": return "computer";
  }
}

const settingsCount = createSettingsCount({
  on: COUNTS_ON,
  send: (settings_reading) => changeTelemetry({ settings_reading }),
  device: readDevice,
  forgetDevice: () => { try { window.localStorage.removeItem(DEVICE_STORAGE_KEY); } catch { /* storage denied: there is none */ } },
  kind: deviceKind,
  visible: () => document.visibilityState === "visible",
  openedDay: {
    read: () => { try { return window.sessionStorage.getItem(OPENED_STORAGE_KEY); } catch { return null; } },
    write: (day) => { try { window.sessionStorage.setItem(OPENED_STORAGE_KEY, day); } catch { /* storage denied: nothing is told either */ } },
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
});

// heard from the start: the app asks once as it opens, maybe before the shared settings are known
if (typeof document !== "undefined") onTelemetryStatus((status) => tally(() => settingsCount.heard(status)));

const matches = (query: string): boolean => window.matchMedia?.(query).matches === true;

/** Tells which settings are changed while the app is open, once `known`: the settings all browsers share are in. */
export function useSettingsCount(known: boolean): void {
  const store = useSettingsStore();
  useEffect(() => {
    if (!known) return undefined;
    const reloaded = (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
    let stop: (() => void) | undefined;
    tally(() => {
      stop = settingsCount.start((core) => {
        const touch = matches("(pointer: coarse)");
        // a computer's window is narrow for a while; its settings are not chosen for that
        const small = deviceKind() === "phone" && matches(MOBILE_TERMINAL_QUERY);
        return changedSettings(storedSettings(store.own()), { touch, narrow: touch || small, smallTerminal: small, core });
      }, reloaded);
    });
    const unwatch = store.watch(() => tally(() => settingsCount.changed()));
    const onVisibility = (): void => tally(() => { if (document.visibilityState === "visible") settingsCount.opened(); else settingsCount.left(); });
    const onTouch = (): void => tally(() => settingsCount.touched());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onTouch, { capture: true, passive: true });
    window.addEventListener("keydown", onTouch, { capture: true, passive: true });
    return () => {
      stop?.();
      unwatch();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onTouch, { capture: true });
      window.removeEventListener("keydown", onTouch, { capture: true });
    };
  }, [store, known]);
}
