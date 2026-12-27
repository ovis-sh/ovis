import { t as all } from "../words.ts";

/** Of all of it a little more, so that a part is not said to be all. */
const megabytes = (bytes: number, round: (n: number) => number): string => `${round(bytes / 2 ** 20 * 10) / 10} MB`;

/** The words of the boxes: files, what changed, a page of the PC, fetched with it. */
;

const en = {
  marks: { new: "New file", changed: "Changed since the last commit" },
  show: "Show", files: "Files", changesTab: "Changes", documents: "Documents", documentsOnly: "Documents only", noDocuments: "No Markdown files in this folder.", firstDocuments: (n: number) => `Only the first ${n} documents were looked at. The others are found from a folder further down.`, homeFolder: "Home folder", readAgain: "Read the list again", openFiles: "Open files", closeFile: (name: string) => `Close ${name}`,
  compare: "Compare", staged: "Staged", commits: "Commits", branch: "Branch", fromCommit: "From commit", toCommit: "To commit", nameCommit: "Say which commit to begin with, then press Compare.", noBranch: "No branch", hideTests: "Hide test files", showTests: "Show test files", noTests: "No test files among these", testsHidden: (n: number) => `${n} test ${n === 1 ? "file" : "files"} hidden`, onlyTests: "Only test files changed here.",
  foldAll: "Close all folders", unfoldAll: "Open all folders", oneColumn: "One below the other", twoColumns: "Side by side", noRoom: "Side by side needs a wider box", findInLines: "Find in these lines", previous: "Previous match", nextMatch: "Next match", closeSearch: "Close the search", noMatch: "No matches", matchOf: (n: number, all: number) => `${n} of ${all}`, copyPatch: "Copy patch", emptyFile: "This file is empty.",
  findFile: "Find a file by its name", newFile: "New file", newFolder: "New folder", make: "Make", nameOfNew: "Name, or folder/name", showHidden: "Show hidden files", hideHidden: "Hide hidden files", onlyHidden: "Only hidden files",
  notMade: "This could not be made.", noneNamed: "No matching files.", severalNamed: (name: string, isFolder: boolean) => `Several ${isFolder ? "folders" : "files"} are named ${name}:`, moreNamed: "There are more.", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "Empty",
  openFile: (name: string) => `Open ${name}`, notCommitted: "Working tree", comparedWith: (main: string) => `Compared with ${main}`, viewed: "Viewed", viewedFile: (name: string) => `Viewed: ${name}`, seenOf: (n: number, all: number) => `${n} of ${all} viewed`, nothingChanged: "Nothing has changed.", reading: "Read", source: "Source", noWrap: "Do not wrap lines",
  page: "Page", scriptsOff: "Scripts in this page are off.", scriptsSend: "While they run, this page can send out what is in it and in files of its folder.", runScripts: "Run scripts", tookKeyboard: "This page took the keyboard, so its scripts are off again.",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "A picture on this page is too large to be shown.", pageNotShown: "This page cannot be shown.",
  copyPath: "Copy path", download: "Download", openAlone: "Open in a tab of its own", notShown: "Ovis cannot show this file.", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "Saved to Downloads.", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "Update the Ovis app to download files.", failed: "Could not save the file." },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "Pick a line to add a note.",
  pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "Add a note", note: "Note", aboutThisLine: "What should the agent know about this line?", addToMessage: "Add to next message",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "This note could not be saved on this device.", pin: "Keep it here", unpin: "Do not keep it here",
  widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.",
  notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "Save", saving: "Saving…",
  notSaved: "Not saved.", dropEdit: "Drop what you changed?", changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "Yours", onThePc: "On the PC",
  fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "Go on editing", helper: "Helper",
  folderAbove: "Folder above", andMore: "There are more.",
  noFile: {
    connection: "No connection.", failed: "This could not be read.", not_found: "There is no such file.", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", older: "The Ovis on this PC is too old to compare these. Update it there first.", no_commit: "This repository has no such commit.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.", drive_only: "Only a device that is signed in may do this.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export type Words = typeof en;
export const t = { ...all, ...en };
