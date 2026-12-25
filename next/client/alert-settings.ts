import { remember } from "./remember.ts";
import { all, chosen, fields, oneOf, saved, settings } from "./settings.ts";

const heard = fields(saved("ovis:alert-filters"));

/** What somebody wants to be told of: of what an agent asks, may do or stopped on, and of finished work, all of it or what took long; `workers`: also where another agent gave the work and hears of it. */
export const alertsOf = {
  question: all["alertInput"] !== false,
  permission: (heard["permission"] ?? all["alertInput"]) !== false,
  error: heard["error"] !== false,
  workers: heard["workers"] === true,
  done: oneOf("alertDone", ["off", "long", "always"]) ?? "long",
};

/** The PCs somebody wants to hear nothing of on this device, each by what it is by itself or, where that was not known, by its name. */
export const silentPcs: string[] = Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((pc): pc is string => typeof pc === "string") : [];

/** Whether somebody turned the alerts of this device off, in either client and in whichever window. */
export const alertsOff = (): boolean => fields(saved("ovis:settings"))["alertsOn"] === false;

/** The same while the page is open; null where the alerts are off, which another window may have done. */
export const alertsWanted = (): typeof alertsOf | null => alertsOff() ? null : alertsOf;

/** For both clients. A record without its two themes is one from before there were any: it gets those it stood for, or a theme alone would change them. */
export function change(news: Record<string, unknown>): void {
  const kept = fields(saved("ovis:settings")), { theme } = settings, stood = "darkTheme" in kept || "lightTheme" in kept ? {} : { ...theme && { theme }, darkTheme: chosen("dark"), lightTheme: chosen("light") };
  remember("ovis:settings", JSON.stringify({ ...stood, ...kept, ...news }));
  // for this page too: now that there is a record, one without them would have others
  Object.assign(all, stood);
}

export function setAlerts(on: boolean): void { if (on === alertsOff()) change({ alertsOn: on }); }
