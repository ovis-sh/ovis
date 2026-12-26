export const words = {
  close: "Close settings", back: "Back to settings", otherSettings: "Other settings",
  watchOnly: "This device can only watch. Settings shared with all devices cannot be changed here.",
  saveFailed: "Not saved on the server yet; reloading or closing this page can undo the change.",
  saving: "Sending the change to the server…", retry: "Retry", discard: "Discard", reload: "Reload app",
  reloadLanguage: "Reload to switch the page's language.", reloadUsage: "Reload to start reading plan limits if they are not shown yet.",
  nextTerminal: "A terminal opened after a change takes it.", default: "Default", reset: "Reset", off: "Off",
  groups: { appearance: "Appearance", chat: "Chat", terminal: "Terminal", alerts: "Alerts", shortcuts: "Shortcuts", agents: "Agents", permissions: "Permissions", models: "Models", usage: "Usage", runtime: "Runtime", devices: "PCs & devices", github: "GitHub", experimental: "Experimental", about: "About" },
  sections: { typography: "Typography", conversation: "Conversation", composer: "Composer", quickReplies: "Quick replies", files: "Files", keyBar: "Key bar", alertsFrom: "Alerts from", agents: "Agents", connections: "Connections" },
  themes: { amber: "Amber", charcoal: "Charcoal", codex: "Codex", catppuccin: "Catppuccin", "catppuccin-latte": "Catppuccin Latte", "tokyo-night": "Tokyo Night", "tokyo-night-day": "Tokyo Night Day" },
  appearance: {
    theme: "Theme", dark: "Dark", light: "Light", system: "System", darkTheme: "Dark theme", lightTheme: "Light theme", showDark: "Show dark themes", showLight: "Show light themes",
    uiFontSize: "Interface font size", uiFont: "Interface font", uiFontCustom: "Custom interface font", custom: "Custom", terminalFont: "Terminal font",
    terminalLineHeight: "Terminal line height", chatFont: "Chat font", fileFontSize: "File text size", density: "Density", comfortable: "Comfortable", compact: "Compact",
    language: "Language", oldOnly: (language: string) => `${language} (old Ovis only)`, pcLoad: "PC load", showUsage: "Plan limits", dec: (label: string) => `Decrease ${label}`, inc: (label: string) => `Increase ${label}`,
  },
  chat: {
    defaultView: "Panes open in", auto: "Auto", chat: "Chat", terminal: "Terminal", thinking: "Show thinking", hidden: "Hidden", folded: "Folded", expanded: "Expanded",
    width: "Chat width", narrow: "Narrow", wide: "Wide", full: "Full", keepScreenOn: "Keep screen on", enterSends: "Enter sends", returnNewLine: "Return inserts a new line",
    composerButtons: "Composer buttons", artifacts: "Artifacts (Claude Code)", suggestion: "Suggestion", longPaste: "Attach long pastes", showReplies: "Show quick replies",
    addReply: "Add reply", restoreReplies: "Restore defaults", reply: (n: number) => `Quick reply ${n}`, removeReply: (n: number) => `Remove quick reply ${n}`, wrapCode: "Wrap long lines",
  },
  terminal: {
    inputMode: "Terminal input mode", direct: "Direct typing", line: "Input line", displayMode: "Terminal display mode", fit: "Fit to screen", wrap: "Wrap to screen", original: "Original width",
    secretField: "Password field", wheelSpeed: "Wheel scroll speed", scrollback: "Scrollback", mb: (n: number) => `${n} MB`, renderer: "Terminal drawing", auto: "Auto",
    webgl2: "GPU (WebGL2)", dom: "Page text (DOM)", barStyle: "Bar style", lean: "Lean", basic: "Basic", editKeyBar: "Edit key bar", herdrAlong: "Use alongside herdr's own window",
    keyboardOnRequest: "Don't open the keyboard when tapping the terminal", foldBar: "Hide the key bar in the input line", doubleTapPaste: "Double-tap the terminal to paste",
    haptics: "Vibrate on key press", attachButton: "Attach files button", clipboard: "Clipboard from a pane", images: "Show pictures in the terminal", codexDrag: "Codex panes: let Codex select and scroll",
  },
  alerts: {
    device: "Alerts on this device", turnOn: "Turn on alerts", turnOff: "Turn off", httpsOnly: "Push alerts need HTTPS or localhost, and on iPhone the home-screen app.",
    denied: "Allow notifications in your browser settings, then try again.", when: "Alert me when", question: "Needs input", permission: "Needs permission",
    longDone: "Long turn finished", anyDone: "Any turn finished", workers: "Task for another agent finished", error: "Stopped on an error", sound: "Play sounds", fromPc: (name: string) => `Alerts from ${name}`,
  },
  shortcuts: {
    editInOther: "Change shortcuts in Other settings",
    names: {
      waiting: "Open next waiting pane", search: "Command palette", face: "Switch chat / terminal", quote: "Quote in message", find: "Find in terminal", mine: "Jump to my message",
      write: "Focus pane input", up: "Scroll pane up", down: "Scroll pane down", list: "Toggle sidebar", begin: "New workspace", settings: "Settings", tabBefore: "Previous tab", tabAfter: "Next tab",
      paneBefore: "Previous pane", paneAfter: "Next pane", workspaceBefore: "Previous workspace", workspaceAfter: "Next workspace", agentBefore: "Previous agent", agentAfter: "Next agent",
      newTab: "New tab", renameTab: "Rename tab", splitRight: "Split pane right", splitDown: "Split pane down", zoom: "Zoom or unzoom pane", closePane: "Close pane", closeTab: "Close tab", reopen: "Reopen closed panel",
    },
  },
  about: {
    version: "Ovis", runtime: "Terminal runtime", running: (v: string) => `Running ${v}`,
    website: "Website", openSite: "Open ovis.sh", source: "Source code", starGithub: "Star on GitHub", community: "Questions and chat", joinDiscord: "Join Discord",
  },
};
export type SettingsWords = typeof words;
