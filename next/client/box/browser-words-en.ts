import { t as all } from "./words.ts";

/** The words of a web page in the browser of a PC, fetched with it. */
;

const en = {
  address: "Address", addressSuch: "example.com or localhost:5173", pageBack: "Previous page", pageForward: "Next page", anAgent: "An agent",
  uses: (agent: string) => `${agent} is using it`, used: (agent: string) => `${agent} was using it`, takeOver: "Take over",
  youHave: "You have this page", cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "Give back", handDone: "Done",
  youOpened: "You opened this page", handTo: (agent: string) => `Hand it to ${agent}`,
  nobodyUses: "Nobody uses it now", goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, useIt: "Use it", closePage: "Close page",
  closeWindow: "Close window", backToPage: "The page opened this window. Closing it leads back there",
  terminalClosed: "The terminal it was opened from is closed",
  noPage: "No page is open here yet", opensOn: (pc: string) => `Type an address above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "This page is closed.", onlyWatches: "This device may only watch, and is not shown the page.",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "Connection lost. Coming back…",
  failed: {
    browser: "No browser started there. Check that Chrome, Edge or Brave is installed on that PC.", full: "That PC has as many pages open as it can. Close one first.", address: "This is no address of a web page. One is example.com.",
    gone: "The page was closed.", stuck: "The page does not answer, so nothing more is sent to it just now.", failed: "That did not work. Try again.",
  },
}
;

export type Words = typeof en;
export const t = { ...all, ...en };
