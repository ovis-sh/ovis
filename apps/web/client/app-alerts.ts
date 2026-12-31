import type { AppAlert, OvisApp } from "../../../packages/protocol/desktop-app.ts";
import { alertsNow } from "./alerts.ts";
import { bring, type Shows } from "./alone.ts";
import type { News } from "./news.ts";
import type { Pcs } from "./pcs.ts";
import { settings } from "./settings.ts";

/** Where a press on an alert leads, as the worker of the page has it for one that a PC sent (sw.js). */
export const leadsTo = ({ pane, pc, page }: { pane?: string; pc?: string; page?: true }): string =>
  `${pc === undefined ? "" : `/pc/${encodeURIComponent(pc)}`}${pane === undefined ? "/" : `/pane/${encodeURIComponent(pane)}${page ? "/web/-" : ""}`}`;

const byApp = (app: OvisApp): Shows => ({
  mine: () => alertsNow() === "on",
  isSeen: () => app.isSeen(),
  put: async (title, text, data) => { await app.alert({ tag: data.tag, title, text, open: leadsTo(data), silent: settings.sound } satisfies AppAlert); },
  close: async (tag) => { app.takeBack(tag); },
});
/** Has the desktop app show the alerts of this device: no push reaches a page in it. One of its pages alone does so. */
export const bringByApp = (news: News, pcs: Pcs, app: OvisApp): void => bring(news, pcs, byApp(app));
