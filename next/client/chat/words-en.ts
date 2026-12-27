import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const en = {
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "Type the numbers you choose, e.g. 1 3", typeAnswer: "Type your reply…",
  answerAbove: "Answer on the card above", allowsNothing: "Not sent: nothing typed here allows anything. Answer on the card above.", asMessage: "Send as a message",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "See the terminal", findInChat: "Search conversation", empty: "Nothing said yet.", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "Show earlier messages", between: "Messages in between are left out. Show more",
  chatFailed: "The conversation could not be read.", fromScreen: "No record of this conversation was found. This is the terminal's text.", newBelow: "New below", toMine: "To my message above", toMyLast: "To my last message", isLate: "The chat is behind", workingNow: "Working…", compactsNow: "Compacting the conversation…", noPc: "Can't reach the PC. Reconnecting…",
  did: { edit: "Edited", write: "Wrote", read: "Read", search: "Searched", command: "Ran", plan: "Updated the plan", ask: "Asked you", helper: "Handed to a helper" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "Running", plan: "Updating the plan", ask: "Asking you", helper: "A helper works" }, /** Of a step that waits for a yes. */ waits: { edit: "Edit", write: "Write", read: "Read", search: "Search", command: "Command", plan: "Plan", ask: "Question", helper: "Helper" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "files"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} searches`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} web lookups`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} commands`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} helpers`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} other tools` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `${time} in all` : `(${time} in all)`, worked: "Worked", workedFor: (time: string) => `Worked ${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, failedTool: "failed",
  nothingMore: "There is nothing more.", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "Message from another session", taskEnded: "Background task ended",
  noReport: "The task reported no result.", endedAs: { failed: "failed", cancelled: "cancelled" }, newerEntry: "This version of Ovis cannot show this entry. See the terminal.", stoppedHere: "Stopped", cutHere: "The answer was cut off here: its program ended, or the disk of the PC is full.", compacted: "Conversation compacted", showSummary: "Show summary", hideSummary: "Hide summary",
  requestFailed: "Request failed", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} requests failed, then it was tried again`, chartOpens: "Open file", limit: "Usage limit reached", messageTo: (name: string) => `Message ${name}…`, removeFile: (name: string) => `Remove ${name}`, image: (n: number) => `Image ${n}`, goesOnceRead: "Goes once its files are read", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "Paste as text",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "Close the list", commandList: "Commands", fileList: "Files", noCommand: "No command matches. Keep typing, or change the word.", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, stop: "Stop", stopping: "Stopping…", stopUnclear: "It may still be working. Look at the terminal.", notStopped: "Not stopped: the PC cannot be reached.",
  sent: "Sent", sending: "Sending…", waitsForOne: "Waits for the one before it", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} messages wait their turn`, notRead: (agent: string, n: number) => n === 1 ? `${agent} has not read this yet` : `${agent} has not read ${n} messages yet`, clearAndSend: "Clear it and send", opensThere: "It goes on in the terminal.", answersThere: "Its answer is in the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", working: "Not done: the agent works. Try again when it rests.", failed: "Not sent.",
    not_installed: "Not sent: Collie works with Claude Code, which is not on this PC. Install it, then send this again.", signed_out: "Not sent: nobody is signed in to Claude Code on this PC. Run “claude auth login” in a terminal there, then send this again.",
    linked: "Not sent: a file that Collie reads at its start, as MEMORY.md in its folder ovis-collie, is a link or somebody else's. Put an ordinary file in its place, then send this again.",
  },
  asksCollie: "What can Collie do for you?", collieMay: "Collie reads without asking, and asks you before anything else. What you ask Collie to remember is still known in a new conversation (/clear).", stopUnheard: "Collie may still be working, and has not heard this yet.",
  modelAndEffort: "Model and reasoning", changeModel: "Change the model", chooseModel: "Select model", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "Changing the model…", effort: "Changing the reasoning level…" }, model: "Model", reasoning: "Reasoning", searchModels: "Search models", clearSearch: "Clear model search", allModels: "All models",
  favorites: "Favorites", filterModels: "Filter models", noFavorites: "Star a model to find it here.", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showLess: "Show less", allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "Show full message", failedOnes: (n: number) => `${n} failed`, messagesGot: (n: number) => n === 1 ? "1 message received" : `${n} messages received`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} background tasks ended`,
  thinking: "Thinking", told: { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" }, usual: "Default",
  keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "Reading the models…", modelsUnread: "Could not read the agent's models.",
  changeUnclear: "The agent has not confirmed the change. Check its terminal.",
  notChanged: {
    question: "Not changed: a question waits for an answer.", draft: "Not changed: somebody's words stand in the terminal's input line.", no_input: "Not changed: the terminal shows another view.",
    no_agent: "Not changed: no agent runs here.", conversation: "Not changed: the terminal went on to another conversation.", working: "Not changed: the agent works. Try again when it rests.", failed: "Not changed.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export type Words = typeof en;
export const t = { ...all, ...en };

/** How long something took, with its seconds, or its minutes where it took hours: `2m 36s`, `1h 10m`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return [hours && t.hours(hours), minutes % 60 && t.minutes(minutes % 60), !hours && (seconds % 60 || !minutes) && t.seconds(seconds % 60)].filter((part) => typeof part === "string").join(" ");
}
