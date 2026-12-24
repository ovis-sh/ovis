/**
 * What is counted of the new Ovis, by the names today's counts have (packages/protocol/telemetry.ts; the host that keeps
 * them holds this list to those). Beside these, a switch between a pane's chat and its terminal is counted as
 * `view_chat_…` or `view_terminal_…`, by the agent that runs there and by how it was asked for.
 */

/** The number of the words the notice of the counts has now: whoever saw older ones is asked again. */
export const NOTICE = 7;

/** What the server counts itself, once it has done it. */
export const DONE = [
  "chat_send", "close_pane_by_button", "composer_attach", "composer_slash", "composer_stop", "file_save", "model_change", "new_tab_by_button", "split_by_button",
] as const;
/** What only the page knows: it was pressed there, and nothing is asked of the server. `to_next`: somebody came from today's page. */
export const PRESSED = [
  "composer_quick_reply", "composer_suggestion", "files_by_button", "in_app_alert", "own_shortcut", "pull_requests_open", "settings_by_button",
  "sidebar_filter", "status_bar_waiting", "to_next", "usage_open",
] as const;
/** What does not always stand there, so that nobody using it can be told from nobody having seen it. */
export const SHOWN = ["composer", "composer_quick_reply", "composer_stop", "composer_suggestion", "in_app_alert", "pr_badge", "status_bar", "view_switch_header"] as const;
