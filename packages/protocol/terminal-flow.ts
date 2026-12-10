/** Overloaded output stops this connection; automatic replay could conceal lost ANSI state. */
export const OUTPUT_STALLED_CLOSE_CODE = 4008;

/** Lines a herdr-core attach replays first and xterm keeps for its pane (`ServerFeature` `terminal-history`). */
export const TERMINAL_HISTORY_LINES = 2000;

/**
 * A terminal's history, in the bytes libghostty's pages take (Ghostty's `scrollback-limit`, the same 10 MB): what a
 * browser keeps for a herdr-core pane unless Settings > Terminal says otherwise, and what the TUI keeps.
 */
export const TERMINAL_SCROLLBACK_BYTES = 10_000_000;
