import { t as all } from "../words.ts";

/** The words of the terminal, fetched with it. */
;

const en = {
  opensTerminal: "Opening the terminal…", comesBack: "Connection lost. Coming back…", heldTyped: "Typed while there was no connection, and not in the terminal yet:",
  unsureTyped: "This may or may not have been typed. Look at the terminal:", typeNow: "Type it now", drop: "Drop", notDrawn: "This terminal could not be drawn.", openAgain: "Open it again",
  asksSecret: "Not typed: the terminal asks for a password", notPut: "Not put in: another field is open by now", lookFirst: "Several lines: look them over, then send", insertLine: "Put in without Enter", oneLine: "Not put in: of several lines each would run", ended: "This terminal was closed.", exited: "The program in this terminal has ended.",
  taken: "Another app has this terminal open.", openHere: "Open here", wantsCopy: "The program wants to copy to this device.", notCopied: "Not copied: the browser did not allow it", partCopied: "Only what shows is copied",
  cannotPaste: "Not pasted: the browser did not allow it", nothingCopied: "Nothing to paste: the clipboard is empty", noKey: "For Ctrl or Alt keys, switch to the English keyboard or use the key bar's ^C.", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "The file did not arrive",
  viewOf: (command: string) => `Opened for ${command}`, backToChat: "Back to chat",
  fitHere: "Make the terminal as large as this window", ownSize: "Give the terminal its own size back", forAll: "on the PC too", wraps: "Wrap to screen", ownWidth: "Original width", markStart: "Start of the mark",
  markEnd: "End of the mark", selectText: "Select text", quote: "Quote in message", isQuoted: "Added to the message draft", noQuote: "Not quoted: the draft is a command", tooLong: "Too long to quote: shorten the message or the selection", selectHere: "Select text as in a browser", findInTerminal: "Find in terminal", emptySearch: "Clear search", previousPlace: "Previous match", nextPlace: "Next match", notFoundNow: "Not now",
  inputLine: "Input line", typeLine: "Type a line…", password: "Password or PIN", neverKept: "Never kept", terminalKeys: "Terminal keys", showKeyboard: "Show keyboard", hideKeyboard: "Hide keyboard",
  arrowPad: "Arrow pad", replies: "Quick replies", noReplies: "No quick replies yet.", sentBefore: "Sent before", nothingSent: "Nothing sent to this PC's terminals from here yet.", clearSent: "Clear", paste: "Paste",
  enterKey: "Enter", clearLine: "Clear the line", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "Copy message",
  keys: { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Backspace: "Backspace", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export type Words = typeof en;
export const t = { ...all, ...en };
