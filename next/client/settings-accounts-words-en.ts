/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "Accounts", signedIn: "Signed in", expired: "Expired", failed: "Failed", ofHub: "Hub", loading: "Loading…", unlisted: "Could not read this PC's accounts.", tryAgain: "Try again", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "Remove",
  removeBody: "Remove this account from Ovis? Its CLI sign-in and credentials stay on this PC, and Restore under Removed from Ovis brings it back.",
  removed: "Removed from Ovis", restore: "Restore", restoreOf: (name: string) => `Restore ${name}`,
  others: "Other accounts", add: "Add account", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "Provider", name: "Account name", nameRule: "Lowercase letters, numbers and hyphens", showsHere: "The sign-in page, and the code it asks for, show here in the browser.", start: "Start sign-in",
  hub: "Hub", hubHelp: "Import accounts from CLIProxyAPI", connected: "Connected", check: "Check the hub connection", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "Edit", connect: "Connect", connecting: "Connecting…",
  hubTitle: "Connect a hub", keyStays: "The key stays on this PC.", url: "Hub URL", key: "Management key", keepsKey: "Blank keeps the saved key",
  hubRemove: "Remove hub", hubRemoveTitle: "Remove hub?", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
}
;
export const cw = EN;
