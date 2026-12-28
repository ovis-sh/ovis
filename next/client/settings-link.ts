import type { MouseEvent } from "react";
import { exit } from "./go.ts";
import { FIRST_HERE, SERVED, settingsAt } from "./way.ts";

/** What leads to the settings, or to one page of them. Where they lead back here they take this screen's place in the history, so that Back does not open them once more. In an app they do not open without a PC that is `on`, and Back is the way here. */
export const settingsLink = (on: boolean, page?: string, section?: string, href = settingsAt(page, section)) => ({ href, onClick: (event: MouseEvent): void => {
  if (!FIRST_HERE || (!SERVED && !on) || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  exit(href, true);
} });
