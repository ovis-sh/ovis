import { settings } from "./settings.ts";

/** Every word a person reads, in the languages there are. A new language is one more of these; what is missing is English. */
const en = {
  connection: { connecting: "Connecting…", live: "Connected", lost: "No connection", signed_out: "No connection", off: "No connection", update: "Update Ovis there to see it here", refused: "Does not let this PC in any more" }, lastSeen: (when: string) => `Last seen ${when}`,
  host: "Host", ways: { address: "Address" } as Readonly<Record<string, string>>, updateOvis: "Update Ovis", updatesOvis: "Updating Ovis there…", notUpdated: "Ovis there could not be updated.",
  signIn: "Sign in to this PC first.", openOvis: "Open Ovis", runtimeSilent: (what: string) => `${what} does not answer. Trying again.`,
  workspaces: "Workspaces", worktreesOf: (name: string) => `Worktrees of ${name}`, agents: "Agents", hideList: "Hide workspace list", showList: "Show workspace list", listWidth: "Width of the list. Drag it, or double-click to put it back", agentsHeight: "Height of the agents. Drag it, or double-click to put it back", nothingOpen: "Nothing is open on this PC.",
  nothingFound: "Nothing found.", search: "Search", searchOvis: "Search Ovis", settings: "Settings", back: "Back", backWaiting: (n: number) => `Back, ${n} waiting elsewhere`,
  question: "Question", done: "Done", stopped: "Stopped on an error", terminal: "Terminal", chat: "Chat", notHandedOver: "Not delivered", unsent: "Not sent yet",
  usage: "Subscription usage", counts: { left: "Remaining", used: "Used" }, counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent, readAgain: "Refresh",
  sortAccounts: "Sort accounts", sorts: { manual: "Saved order", remaining: "Most left", used: "Most used" }, readFrom: "Read usage from", allPcs: "All PCs", noAccounts: "No accounts yet.",
  spans: { session: "Session", day: "Daily", week: "Weekly", month: "Monthly" }, resetsIn: (time: string) => `Resets in ${time}`, resetSince: "Reset since last read", modelLimits: "Model limits", noLimits: "No limits reported",
  extraUse: "Usage credits", credits: "Credits", creditsLeft: (n: string) => `${n} credits`, available: "Available", unlimited: "Unlimited", spent: (sum: string) => `${sum} spent`, readOn: (pc: string, when: string) => `Read on ${pc}, ${when}`,
  usageProblem: { signed_out: (name: string) => `Sign-in expired. Open ${name} to renew it.`, locked: () => "The server cannot open the keychain holding this sign-in.", failed: (name: string) => `Could not read ${name}'s usage.`,
    slow_down: (name: string) => `${name} asked to slow down. These are the last numbers.`, down: (name: string) => `${name} is busy or down. Try again later.`, timeout: (name: string) => `${name} took too long to answer.`,
    offline: (name: string) => `This PC could not connect to ${name}.`, unreadable: (name: string) => `${name} sent an answer Ovis cannot read.`, hub: () => "Hub could not read this account." },
  parts: {} as Readonly<Record<string, string>>, spare: "Limit resets", spareLeft: (n: number) => `${n} left`, endsIn: (time: string) => `Expires in ${time}`,
  // signing in again
  signInOver: "Sign-in expired.", signInAgain: "Sign in again", signInAgainTo: (name: string) => `Sign in again to ${name}`, signInTo: (name: string) => `Sign in to ${name}`,
  signInStarts: "Starting the sign-in on this PC…", signInPage: (name: string) => `Waiting for ${name} to show its sign-in page…`, openAndSignIn: "Open the sign-in page and sign in.", openSignInPage: "Open sign-in page",
  enterCode: "Enter this one-time code there:", copyCode: "Copy the code", waitsForPage: "Waiting for the page to approve it…", pasteCode: "Paste the code the page shows", sendCode: "Send code", codeFailed: "Could not send the code",
  codeAgain: "The sign-in asked for the code again. Paste it once more.", signInEnds: "Finishing the sign-in…", signedIn: (account: string | null) => account ? `Signed in as ${account}.` : "Signed in.",
  notSignedIn: "The sign-in ended without signing in. Try again, or sign in from a terminal.", signInFailed: "Could not start account sign-in", signInLost: "Could not follow the sign-in. Choose Open terminal to try there.",
  signInSlow: "The sign-in is taking too long. Choose Open terminal to try there.", onlyWatches: "This device can only watch.", onlyInTerminal: "This version signs in only in its terminal. Open it to finish.", inTerminal: "Open terminal", finish: "Done",
  justNow: "just now", ago: (time: string) => `${time} ago`,
  minutes: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d`, yesterday: "yesterday",
  working: "Working", background: "Background", groups: { blocked: "Needs you", done: "Done", working: "Working", unknown: "Status unknown", idle: "Ready" }, helpersOf: (name: string) => `Helpers of ${name}`, chosen: "Chosen",
  pcs: "PCs", pcsNow: (name: string) => `PCs: ${name}`, addPc: "Add a PC", managePcs: "Manage PCs", sortAgents: "Sort agents", withinState: "Within a state",
  orders: { state: "Priority", workspace: "Grouped by workspace", waiting: "Waiting first", activity: "Activity", name: "Name" }, withins: { recent: "Recent", wait: "Longest wait", name: "Name" }, orderWays: { name: ["A to Z", "Z to A"] as [string, string], activity: ["Newest first", "Oldest first"] as [string, string] },
  gone: "This terminal is not open any more.", pick: "Pick an agent on the left.",
  more: "More", nextWaiting: "Open the next one that waits", toFace: { terminal: "Switch to the terminal", chat: "Switch to the chat" }, copyLink: "Copy link", openInOld: "Open in the old Ovis", toEarlier: "Back to the earlier screens",
  pulls: (n: number, state: string) => `${n} pull requests, first: ${state}`, pullState: { failing: "Checks fail", changes: "Changes requested", pending: "Checks are running", open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" },
  memory: "Memory", disk: "Disk", load: "Load", loadOf: (name: string) => `What ${name} has to do`, loadAverage: "On average over 1, 5 and 15 minutes", cores: (n: number) => n === 1 ? "1 core" : `${n} cores`, upFor: (time: string) => `up for ${time}`,
  needYou: (n: number) => n === 1 ? "1 needs you" : `${n} need you`,
  // the note on top
  news: "News from other panes", yes: "Yes", no: "No", view: "View", others: (n: number) => `${n} more`,
  // the question card
  grants: { once: "This time only", always: "Keep allowing", deny: "Deny" }, orOwnWords: "Or type your own answer",
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "Type the numbers you choose, e.g. 1 3", typeAnswer: "Type your reply…",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`,
  seeTerminal: "See the terminal", wholeQuestion: "Whole question", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", unreadable: "Ovis cannot read this dialog.", ownWords: "Say it in your own words", submit: "Send answer",
  sending: "Sending…", waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.",
  answerGone: "Too late: the question was gone. Nothing was typed.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.", dismiss: "Dismiss", answered: "Answered",
  // the chat
  loading: "Reading the conversation…", empty: "Nothing said yet.", older: "Show earlier messages", chatFailed: "The conversation could not be read.", tryAgain: "Try again",
  fromScreen: "No record of this conversation was found. This is the terminal's text.", toEnd: "To the newest", newBelow: "New below",
  seconds: (n: number) => `${n}s`, workingNow: "Working…", needsYou: "Needs you", did: { edit: "Edited", write: "Wrote", read: "Read", command: "Ran" }, does: { edit: "Editing", write: "Writing", read: "Reading", command: "Running" }, wrap: "Wrap lines",
  worked: "Worked", workedFor: (time: string) => `Worked ${time}`, edits: (n: number) => n === 1 ? "1 edit" : `${n} edits`, commands: (n: number) => n === 1 ? "1 command" : `${n} commands`,
  reads: (n: number) => n === 1 ? "1 read" : `${n} reads`, tools: (n: number) => n === 1 ? "1 other tool" : `${n} other tools`, thought: "Thought",
  filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, copy: "Copy", copied: "Copied", failedTool: "failed", nothingMore: "There is nothing more.",
  fromSession: (name?: string) => name ? `Message from another session: ${name}` : "Message from another session", taskEnded: "Background task ended", noReport: "The task reported no result.", endedAs: { failed: "failed", cancelled: "cancelled" },
  stoppedHere: "Stopped", compacted: "Conversation compacted", showSummary: "Show summary", hideSummary: "Hide summary", requestFailed: "Request failed",
  // the composer
  messageTo: (name: string) => `Message ${name}…`, attach: "Attach files", removeFile: (name: string) => `Remove ${name}`, asText: "Paste as text", noCommand: "No command matches. Keep typing, or change the word.", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`, tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, send: "Send", stop: "Stop", stopping: "Stopping…",
  stopUnclear: "It may still be working. Look at the terminal.",
  delivered: "Delivered", messageWaits: "No connection. Goes out as soon as there is one.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", working: "Not done: the agent works. Try again when it rests.", failed: "Not sent.",
  },
  modelAndEffort: "Model and reasoning", changeModel: "Change the model", chooseModel: "Select model", effort: (level: string) => `Reasoning effort: ${level}`, changing: { model: "Changing the model…", effort: "Changing the reasoning level…" },
  model: "Model", reasoning: "Reasoning", searchModels: "Search models", clearSearch: "Clear model search", allModels: "All models", favorites: "Favorites", filterModels: "Filter models", noFavorites: "Star a model to find it here.", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showMore: "Show more", showLess: "Show less", lines: (n: number) => n === 1 ? "1 line" : `${n} lines`, allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "Show full message", failedOnes: (n: number) => `${n} failed`, thinking: "Thinking", told: { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" }, usual: "Default", keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "Reading the models…", modelsUnread: "Could not read the agent's models.",
  changeUnclear: "The agent has not confirmed the change. Check its terminal.",
  notChanged: {
    question: "Not changed: a question waits for an answer.", draft: "Not changed: somebody's words stand in the terminal's input line.", no_input: "Not changed: the terminal shows another view.",
    no_agent: "Not changed: no agent runs here.", conversation: "Not changed: the terminal went on to another conversation.", working: "Not changed: the agent works. Try again when it rests.", failed: "Not changed.",
  },
  edit: "Edit", cancel: "Cancel",
  alerts: "Alerts on this device", alertsNow: (on: boolean): string => on ? "On" : "Off", alertsOn: "Alerts are on.", alertsOff: "Alerts are off.", alertsBlocked: "This browser does not allow alerts from Ovis.", alertsFailed: "The alerts could not be turned on.",
  // files and what changed
  files: "Files", changes: "Changed files", opening: "Opening…", notLoaded: "This part of Ovis did not load.", folderAbove: "Folder above", findFile: "Find a file by its name", newFile: "New file", newFolder: "New folder", nameOfNew: "Name, or folder/name", showHidden: "Show hidden files", hideHidden: "Hide hidden files", onlyHidden: "Only hidden files", notMade: "This could not be made.", noneNamed: "No matching files.", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "Empty", andMore: "There are more.", openFile: (name: string) => `Open ${name}`,
  notCommitted: "Not committed", wholeBranch: "Whole branch", nothingChanged: "Nothing has changed.", what: { new: "New", added: "Added", changed: "Changed", renamed: "Renamed", deleted: "Deleted", conflict: "In conflict" },
  reading: "Read", source: "Source", noWrap: "Do not wrap lines", copyAll: "Copy all of it", copyPath: "Copy path", download: "Download", openAlone: "Open in a tab of its own", notShown: "Ovis cannot show this file.",
  changedFiles: (n: number) => `Changed files ${n}`, unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…", downloaded: { saved: "Saved to Downloads.", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "Update the Ovis app to download files.", failed: "Could not save the file." },
  // new work
  newWork: "New work", newIn: (name: string) => `New tab in ${name}`, newHere: "New tab here", pc: "PC", folder: "Folder", browse: "Browse", recentFolders: "Recent folders", agent: "Agent", onlyTerminal: "Terminal only", lookingForAgents: "Looking for the agents on this PC…",
  goOnWith: "Go on with an earlier conversation", openNow: "open now", start: "Start", startAnyway: "Start all the same", starting: "Starting…", maybeStarted: "No answer from the PC. It may have started all the same: look in the list first.", startedAndGone: "It started, but its terminal is not there. It may have ended at once.",
  maybeClosed: "No answer from the PC. It may be closed already.", goneWorkspace: "This workspace is not open any more.", closeWorkspace: "Close workspace", closing: "Closing…", closeWhat: (name: string) => `Close ${name}?`, closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `All ${n} terminals in it end`}, with the agents and programs that run there. Files and conversations stay.`,
  // a note on a changed line
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "Pick a line to add a note.", pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "Add a note", note: "Note",
  aboutThisLine: "What should the agent know about this line?", addToMessage: "Add to next message", noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "This note could not be saved on this device.",
  close: "Close", pin: "Keep it here", unpin: "Do not keep it here", widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back",
  webPage: "Web page", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.", notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`,
  save: "Save", saving: "Saving…", notSaved: "Not saved.", dropEdit: "Drop what you changed?",
  changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "Yours", onThePc: "On the PC", fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "Go on editing",
  noFile: {
    connection: "No connection.", failed: "This could not be read.", not_found: "There is no such file.", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.",
  },
  quickReplies: ["continue", "commit and push", "retry"],
  // tabs and splits
  tab: (n: number) => `Tab ${n}`, newTab: "New tab", renameTab: "Rename tab", closeTab: "Close tab", closePane: "Close pane", renamePane: "Rename pane", splitRight: "Split right", splitDown: "Split down", zoomPane: "Zoom pane", unzoomPane: "Unzoom pane", resizeSplit: "Resize split",
  tabActions: (name: string) => `Actions for ${name}`, paneActions: (name: string) => `Pane actions for ${name}`, notDone: "Not done.", maybeDone: "No answer from the PC. It may have been done all the same.",
  closesAgent: "Its agent, and every command still running in it, ends with it.", closesWorkspace: (name: string) => `It is the last tab of ${name}: the workspace closes with it, and everything in it ends.`,
  // the terminal
  opensTerminal: "Opening the terminal…", comesBack: "Connection lost. Coming back…", heldTyped: "Typed while there was no connection, and not in the terminal yet:", unsureTyped: "This may or may not have been typed. Look at the terminal:", typeNow: "Type it now", drop: "Drop",
  notDrawn: "This terminal could not be drawn.", openAgain: "Open it again", asksSecret: "Not typed: the terminal asks for a password", notPut: "Not put in: another field is open by now", lookFirst: "Several lines: look them over, then send",
  exited: "The program in this terminal has ended.", taken: "Another app has this terminal open.", openHere: "Open here",
  wantsCopy: "The program wants to copy to this device.", notCopied: "Not copied: the browser did not allow it", cannotPaste: "Not pasted: the browser did not allow it", noKey: "For Ctrl or Alt keys, switch to the English keyboard or use the key bar's ^C.", uploading: "Uploading…", notUploaded: "The file did not arrive",
  fitHere: "Make the terminal as large as this window", ownSize: "Give the terminal its own size back", forAll: "on the PC too", wraps: "Wrap to screen", ownWidth: "Original width", markStart: "Start of the mark", markEnd: "End of the mark", selectText: "Select text", selectHere: "Select text as in a browser",
  findInTerminal: "Find in terminal", previousPlace: "Previous match", nextPlace: "Next match", notFoundNow: "Not now",
  inputLine: "Input line", typeLine: "Type a line…", password: "Password or PIN", neverKept: "Never kept",
  terminalKeys: "Terminal keys", showKeyboard: "Show keyboard", hideKeyboard: "Hide keyboard", arrowPad: "Arrow pad", replies: "Quick replies", noReplies: "No quick replies yet.", sentBefore: "Sent before", nothingSent: "Nothing sent to this PC's terminals from here yet.", clearSent: "Clear",
  paste: "Paste", enterKey: "Enter", clearLine: "Clear the line", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`, typeText: (text: string) => `Type ${text}`,
  keys: { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Backspace: "Backspace", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
};
export type Words = typeof en;

const ko: Words = {
  connection: { connecting: "연결하는 중…", live: "연결됨", lost: "연결 안 됨", signed_out: "연결 안 됨", off: "연결 안 됨", update: "여기서 보려면 그 PC의 Ovis를 업데이트하세요", refused: "이 PC를 더는 들여보내지 않아요" }, lastSeen: (when) => `${when}에 마지막으로 봄`,
  host: "호스트", ways: { address: "주소" }, updateOvis: "Ovis 업데이트", updatesOvis: "그 PC의 Ovis를 업데이트하는 중…", notUpdated: "그 PC의 Ovis를 업데이트하지 못했어요.",
  signIn: "먼저 이 PC에 로그인하세요.", openOvis: "Ovis 열기", runtimeSilent: (what) => `${what}가 대답하지 않아요. 다시 해 보는 중이에요.`,
  workspaces: "워크스페이스", worktreesOf: (name) => `${name}의 워크트리`, agents: "에이전트", hideList: "워크스페이스 목록 숨기기", showList: "워크스페이스 목록 보이기", listWidth: "목록 너비. 끌어서 바꾸고, 두 번 누르면 처음대로", agentsHeight: "에이전트 칸 높이. 끌어서 바꾸고, 두 번 누르면 처음대로", nothingOpen: "이 PC에 열린 것이 없어요.",
  nothingFound: "찾은 것이 없어요.", search: "찾기", searchOvis: "Ovis에서 찾기", settings: "설정", back: "뒤로", backWaiting: (n) => `뒤로, 다른 곳에서 ${n}개가 기다려요`,
  question: "질문", done: "끝남", stopped: "오류로 멈춤", terminal: "터미널", chat: "채팅", notHandedOver: "전달 안 됨", unsent: "아직 안 보냄",
  usage: "구독 사용량", counts: { left: "남은 양", used: "사용량" }, counted: (percent, count) => count === "left" ? `${percent} 남음` : percent, readAgain: "새로 고침",
  sortAccounts: "계정 정렬", sorts: { manual: "기본 순서", remaining: "여유 순", used: "사용량 순" }, readFrom: "사용량 출처 PC", allPcs: "모든 PC", noAccounts: "아직 계정이 없어요.",
  spans: { session: "세션", day: "일간", week: "주간", month: "월간" }, resetsIn: (time) => `${time} 후 초기화`, resetSince: "마지막 확인 뒤 초기화됨", modelLimits: "모델별 한도", noLimits: "보고된 한도 없음",
  extraUse: "사용 크레딧", credits: "크레딧", creditsLeft: (n) => `${n} 크레딧`, available: "사용 가능", unlimited: "무제한", spent: (sum) => `${sum} 사용`, readOn: (pc, when) => `${pc}에서 읽음, ${when}`,
  usageProblem: { signed_out: (name) => `로그인이 만료되었습니다. 갱신하려면 ${name}에서 다시 로그인하세요.`, locked: () => "서버가 이 로그인 정보가 든 키체인을 열 수 없습니다.", failed: (name) => `${name} 사용량을 읽지 못했습니다.`,
    slow_down: (name) => `${name}에서 요청 속도 제한을 걸었습니다. 마지막으로 읽은 값입니다.`, down: (name) => `${name} 서버가 바쁘거나 멈췄습니다. 잠시 뒤 다시 시도하세요.`, timeout: (name) => `${name} 응답 시간이 초과되었습니다.`,
    offline: (name) => `이 PC에서 ${name}에 연결하지 못했습니다.`, unreadable: (name) => `${name}에서 Ovis가 읽을 수 없는 응답이 왔습니다.`, hub: () => "허브에서 이 계정을 읽지 못했습니다." },
  parts: { "Cursor models": "Cursor 모델", "Other models": "기타 모델" }, spare: "한도 초기화권", spareLeft: (n) => `${n}회 남음`, endsIn: (time) => `${time} 후 만료`,
  // signing in again
  signInOver: "로그인이 만료되었습니다.", signInAgain: "다시 로그인", signInAgainTo: (name) => `${name}에 다시 로그인`, signInTo: (name) => `${name}에 로그인`,
  signInStarts: "이 PC에서 로그인을 시작하는 중…", signInPage: (name) => `${name}이(가) 로그인 페이지를 보여 주기를 기다리는 중…`, openAndSignIn: "로그인 페이지를 열고 로그인하세요.", openSignInPage: "로그인 페이지 열기",
  enterCode: "그 페이지에 이 일회용 코드를 입력하세요:", copyCode: "코드 복사", waitsForPage: "페이지에서 승인하기를 기다리는 중…", pasteCode: "페이지에 표시된 코드를 붙여 넣으세요", sendCode: "코드 보내기", codeFailed: "코드를 보내지 못했습니다",
  codeAgain: "로그인에서 코드를 다시 요청했습니다. 한 번 더 붙여 넣으세요.", signInEnds: "로그인을 마무리하는 중…", signedIn: (account) => account ? `${account}(으)로 로그인했습니다.` : "로그인했습니다.",
  notSignedIn: "로그인하지 않은 채 끝났습니다. 다시 시도하거나 터미널에서 로그인하세요.", signInFailed: "계정 로그인을 시작하지 못했습니다", signInLost: "로그인 진행 상황을 따라갈 수 없습니다. 터미널 열기를 선택해 그곳에서 시도하세요.",
  signInSlow: "로그인이 너무 오래 걸립니다. 터미널 열기를 선택해 그곳에서 시도하세요.", onlyWatches: "이 기기는 보기만 할 수 있습니다.", onlyInTerminal: "이 버전은 터미널에서만 로그인합니다. 터미널을 열어 마무리하세요.", inTerminal: "터미널 열기", finish: "완료",
  justNow: "방금", ago: (time) => `${time} 전`,
  minutes: (n) => `${n}분`, hours: (n) => `${n}시간`, days: (n) => `${n}일`, yesterday: "어제",
  working: "일하는 중", background: "백그라운드", groups: { blocked: "응답 필요", done: "완료", working: "작업 중", unknown: "상태 알 수 없음", idle: "준비됨" }, helpersOf: (name) => `${name}의 도우미`, chosen: "선택됨",
  pcs: "PC", pcsNow: (name) => `PC: ${name}`, addPc: "PC 추가", managePcs: "PC 관리", sortAgents: "에이전트 정렬", withinState: "같은 상태 안에서",
  orders: { state: "급한 순", workspace: "워크스페이스별", waiting: "응답 필요 먼저", activity: "활동순", name: "이름순" }, withins: { recent: "최근", wait: "오래 기다린 순", name: "이름" }, orderWays: { name: ["가나다순", "가나다 역순"], activity: ["최근 변경 먼저", "오래된 변경 먼저"] },
  gone: "이 터미널은 이제 없어요.", pick: "왼쪽에서 에이전트를 고르세요.",
  more: "더 보기", nextWaiting: "다음 응답 필요 패널 열기", toFace: { terminal: "터미널로 바꾸기", chat: "채팅으로 바꾸기" }, copyLink: "링크 복사", openInOld: "이전 Ovis에서 열기", toEarlier: "이전 화면으로 돌아가기",
  pulls: (n, state) => `PR ${n}개, 먼저 볼 것: ${state}`, pullState: { failing: "검사 실패", changes: "수정 요청됨", pending: "검사 중", open: "열림", draft: "초안", merged: "병합됨", closed: "닫힘" },
  memory: "메모리", disk: "디스크", load: "부하", loadOf: (name) => `${name}의 상태`, loadAverage: "1분, 5분, 15분 평균", cores: (n) => `코어 ${n}개`, upFor: (time) => `켜진 지 ${time}`,
  needYou: (n) => `응답 필요 ${n}개`,
  news: "다른 패널의 소식", yes: "예", no: "아니요", view: "보기", others: (n) => `외 ${n}개`,
  grants: { once: "이번만", always: "계속 허용", deny: "거부" }, orOwnWords: "또는 직접 답변 입력",
  typeNumber: (range) => `${range} 중 하나를 입력…`, typeNumberOrWords: (range) => `${range} 또는 직접 답변 입력…`, typeNumbers: "고른 번호를 입력하세요. 예: 1 3", typeAnswer: "답변 입력…",
  chooseFirst: (range) => `위 선택지 중 하나를 고르세요. ${range}를 입력하세요.`,
  seeTerminal: "터미널에서 보기", wholeQuestion: "질문 전체", answerInTerminal: "Ovis가 읽지 못하는 질문이에요. 터미널에서 답하세요.", unreadable: "Ovis가 읽지 못하는 질문이에요.", ownWords: "직접 써서 답하기", submit: "답 보내기",
  sending: "보내는 중…", waitsForConnection: "연결이 없어요. 15분 안에 연결되면 보내요.",
  answerGone: "늦었어요. 질문이 이미 사라져서 아무것도 입력하지 않았어요.", answerUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  answerExpired: "15분 동안 연결이 없어 이 답을 버렸어요. 질문이 아직 있으면 다시 답하세요.", answerRefused: "답하지 못했어요. 아무것도 입력하지 않았어요.", dismiss: "닫기", answered: "답함",
  loading: "대화를 읽는 중…", empty: "아직 나눈 말이 없어요.", older: "이전 대화 보기", chatFailed: "대화를 읽지 못했어요.", tryAgain: "다시 해 보기",
  fromScreen: "이 대화의 기록을 찾지 못해 터미널의 글을 보여 줘요.", toEnd: "맨 아래로", newBelow: "새 메시지",
  seconds: (n) => `${n}초`, workingNow: "작업 중…", needsYou: "응답 필요", did: { edit: "편집함", write: "작성함", read: "읽음", command: "실행함" }, does: { edit: "편집 중", write: "작성 중", read: "읽는 중", command: "실행 중" }, wrap: "줄 바꿈",
  worked: "작업함", workedFor: (time) => `${time} 작업`, edits: (n) => `편집 ${n}개`, commands: (n) => `명령 ${n}개`, reads: (n) => `파일 읽기 ${n}개`, tools: (n) => `다른 도구 ${n}개`, thought: "생각함",
  filesChanged: (n) => `파일 ${n}개 변경됨`, copy: "복사", copied: "복사함", failedTool: "실패", nothingMore: "더 볼 것이 없어요.",
  fromSession: (name) => name ? `다른 세션에서 온 메시지: ${name}` : "다른 세션에서 온 메시지", taskEnded: "백그라운드 작업 끝남", noReport: "작업이 결과를 남기지 않았어요.", endedAs: { failed: "실패", cancelled: "취소됨" },
  stoppedHere: "중지됨", compacted: "대화가 압축됨", showSummary: "요약 펼치기", hideSummary: "요약 접기", requestFailed: "요청 실패",
  messageTo: (name) => `${name}에게 메시지…`, attach: "파일 붙이기", removeFile: (name) => `${name} 빼기`, asText: "텍스트로 붙여넣기", noCommand: "일치하는 명령이 없습니다. 계속 입력하거나 단어를 바꿔 보세요.", signsLeft: (n) => `${n}자 남음`, noneLeft: (most) => `${most.toLocaleString()}자 한도`, tooMuch: (most) => `다 들어가지 않아요. 메시지는 ${most.toLocaleString()}자까지 쓸 수 있어요.`, send: "보내기", stop: "멈추기", stopping: "멈추는 중…",
  stopUnclear: "아직 일하고 있을 수 있어요. 터미널을 보세요.",
  delivered: "전달됨", messageWaits: "연결이 없어요. 연결되면 바로 보내요.", messageUnsure: "PC의 답이 없어요. 이미 도착했을 수도 있어요. 다시 물어보는 중이에요.", messageUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  why: {
    question: "못 보냈어요. 답을 기다리는 질문이 있어요.", draft: "못 보냈어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 보냈어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 보냈어요. 여기에 에이전트가 없어요.", conversation: "못 보냈어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 보냈어요.",
  },
  modelAndEffort: "모델과 추론", changeModel: "모델 바꾸기", chooseModel: "모델 고르기", effort: (level) => `추론 강도: ${level}`, changing: { model: "모델 바꾸는 중…", effort: "추론 강도 바꾸는 중…" },
  model: "모델", reasoning: "추론 강도", searchModels: "모델 검색", clearSearch: "모델 검색어 지우기", allModels: "모든 모델", favorites: "즐겨찾기", filterModels: "모델 필터", noFavorites: "모델 옆의 별표를 누르면 여기에 나와요.", star: (name) => `${name} 즐겨찾기에 추가`, unstar: (name) => `${name} 즐겨찾기에서 빼기`,
  showMore: "더 보기", showLess: "접기", lines: (n) => `${n}줄`, allLines: (n) => `${n}줄 모두 보기`, wholeMessage: "전체 메시지 보기", failedOnes: (n) => `실패 ${n}개`, thinking: "생각", told: { note: "참고", tip: "팁", important: "중요", warning: "경고", caution: "주의" }, usual: "기본", keepsModel: (agent) => `${agent}는 고른 값을 새 세션의 기본값으로도 저장할 수 있어요.`, readingModels: "모델 목록을 읽는 중…", modelsUnread: "에이전트의 모델 목록을 읽지 못했어요.",
  changeUnclear: "바뀌었는지 확인하지 못했어요. 터미널을 확인하세요.",
  notChanged: {
    question: "못 바꿨어요. 답을 기다리는 질문이 있어요.", draft: "못 바꿨어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 바꿨어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 바꿨어요. 여기에 에이전트가 없어요.", conversation: "못 바꿨어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 바꿨어요.",
  },
  edit: "고치기", cancel: "취소",
  alerts: "이 기기의 알림", alertsNow: (on) => on ? "켜짐" : "꺼짐", alertsOn: "알림을 켰어요.", alertsOff: "알림을 껐어요.", alertsBlocked: "이 브라우저가 Ovis의 알림을 막고 있어요.", alertsFailed: "알림을 켜지 못했어요.",
  files: "파일", changes: "바뀐 파일", opening: "여는 중…", notLoaded: "Ovis의 이 부분을 불러오지 못했어요.", folderAbove: "위 폴더", findFile: "파일 이름으로 찾기", newFile: "새 파일", newFolder: "새 폴더", nameOfNew: "이름, 또는 폴더/이름", showHidden: "숨김 파일 보기", hideHidden: "숨김 파일 숨기기", onlyHidden: "숨김 파일만 있음", notMade: "만들지 못했어요.", noneNamed: "맞는 파일이 없어요.", bestNamed: (n) => `가장 잘 맞는 ${n}개까지만 봐요. 이름을 더 적어 보세요.`, emptyFolder: "비어 있음", andMore: "더 있어요.", openFile: (name) => `${name} 열기`,
  notCommitted: "커밋 전", wholeBranch: "브랜치 전체", nothingChanged: "바뀐 것이 없어요.", what: { new: "새 파일", added: "추가됨", changed: "바뀜", renamed: "이름 바뀜", deleted: "지워짐", conflict: "충돌" },
  reading: "읽기", source: "원문", noWrap: "줄 바꿈 끄기", copyAll: "전체 복사", copyPath: "경로 복사", download: "내려받기", openAlone: "새 탭에서 열기", notShown: "Ovis가 보여 줄 수 없는 파일이에요.",
  changedFiles: (n) => `바뀐 파일 ${n}`, unchanged: (n) => `그대로인 줄 ${n}개`,
  downloading: "내려받는 중…", downloaded: { saved: "다운로드 폴더에 저장했어요.", again: "파일을 받았어요. 내려받기를 한 번 더 눌러 주세요.", too_large: "휴대폰에 저장하기에는 너무 커요. PC에서 내려받으세요.", update: "Ovis 앱을 업데이트하면 파일을 내려받을 수 있어요.", failed: "파일을 저장하지 못했어요." },
  newWork: "새 작업", newIn: (name) => `${name}에 새 탭`, newHere: "여기에 새 탭", pc: "PC", folder: "폴더", browse: "찾아보기", recentFolders: "최근 폴더", agent: "에이전트", onlyTerminal: "터미널만", lookingForAgents: "이 PC에 있는 에이전트를 찾는 중…",
  goOnWith: "이전 대화 이어서 하기", openNow: "열려 있음", start: "시작", startAnyway: "그래도 시작", starting: "시작하는 중…", maybeStarted: "PC가 답하지 않았어요. 그래도 시작됐을 수 있으니 먼저 목록을 보세요.", startedAndGone: "시작했지만 터미널이 보이지 않아요. 바로 끝났을 수 있어요.",
  maybeClosed: "PC가 답하지 않았어요. 이미 닫혔을 수도 있어요.", goneWorkspace: "이 워크스페이스는 이제 없어요.", closeWorkspace: "워크스페이스 닫기", closing: "닫는 중…", closeWhat: (name) => `${name} 닫기`, closesAll: (n) => `안에 있는 터미널 ${n}개와 거기서 돌던 에이전트, 프로그램이 모두 끝나요. 파일과 대화 기록은 남아요.`,
  lineAt: { added: (n) => `추가된 줄 ${n}`, removed: (n) => `삭제된 줄 ${n}`, unchanged: (n) => `변경 없는 줄 ${n}` }, pickLine: "메모할 줄을 선택하세요.", pickByKeys: "화살표 키로 고르고 Enter로 씁니다.", addNote: "메모 추가", note: "메모",
  aboutThisLine: "이 줄에 대해 에이전트가 알아야 할 점은?", addToMessage: "다음 메시지에 추가", noteAdded: (chat) => `메모를 추가했습니다. “${chat}”에 보내는 다음 메시지 맨 앞에 들어갑니다.`, noteNotKept: "이 기기에 메모를 저장할 수 없습니다.",
  close: "닫기", pin: "여기에 고정", unpin: "고정 풀기", widthOfBoxes: "상자 너비. 끌어서 바꾸고, 두 번 누르면 처음대로",
  webPage: "웹 페이지", reload: "다시 불러오기", whichPage: "이 PC에서의 주소", onlyLocalPages: "이 PC가 띄운 페이지만 여기서 열려요. 예: localhost:5173", notFramed: "http로 오는 페이지라서, https로 연 Ovis 안에는 브라우저가 보여 주지 않아요.", onOtherPc: (name) => `${name}에서만 열리는 페이지예요.`,
  save: "저장", saving: "저장하는 중…", notSaved: "저장하지 못했어요.", dropEdit: "고친 내용을 버릴까요?",
  changedMeanwhile: "그사이 PC에서 이 파일이 바뀌었어요. 어느 쪽을 남길까요?", yours: "내가 고친 것", onThePc: "PC에 있는 것", fromLine: (n) => `${n}번째 줄부터`, putMine: "내 것으로 저장", takeTheirs: "PC의 것을 쓰고 내 것은 버리기", goOnEditing: "계속 고치기",
  noFile: {
    connection: "연결이 없어요.", failed: "읽지 못했어요.", not_found: "그런 파일이 없어요.", secret: "키, 비밀번호, Ovis의 기록은 열지 않아요.", too_large: "여기서 보기에는 너무 긴 글이에요.",
    not_allowed: "PC가 허락하지 않아요.", exists: "같은 이름이 이미 있어요.", invalid: "파일이나 폴더에 쓸 수 없는 이름이에요.", linked: "디스크에 이름이 둘인 파일이라 Ovis가 열지 않아요.", no_file: "보통 파일이 아니에요.", moved: "파일이 방금 다른 것으로 바뀌었어요. 다시 해 보세요.",
    outside: "이 터미널의 폴더 아래에 있는 파일만 고칠 수 있어요.", no_repository: "Git 저장소가 아닌 폴더예요.", not_trusted: "다른 사용자의 폴더라서 Git이 믿지 않아요.", no_base: "견주어 볼 메인 브랜치가 없어요.", too_slow: "Git이 제때 대답하지 않았어요.", read_only: "이 기기는 보기만 할 수 있어요.",
  },
  quickReplies: ["계속", "커밋하고 푸시", "다시"],
  tab: (n) => `탭 ${n}`, newTab: "새 탭", renameTab: "탭 이름 바꾸기", closeTab: "탭 닫기", closePane: "패널 닫기", renamePane: "패널 이름 바꾸기", splitRight: "오른쪽으로 분할", splitDown: "아래로 분할", zoomPane: "패널 확대", unzoomPane: "패널 확대 해제", resizeSplit: "분할 경계 크기 조절",
  tabActions: (name) => `${name} 메뉴`, paneActions: (name) => `${name} 패널 메뉴`, notDone: "하지 못했어요.", maybeDone: "PC가 답하지 않았어요. 그래도 됐을 수 있어요.",
  closesAgent: "그 안의 에이전트와 실행 중인 명령도 함께 끝나요.", closesWorkspace: (name) => `${name}의 마지막 탭이에요. 워크스페이스도 함께 닫히고 그 안의 것이 모두 끝나요.`,
  opensTerminal: "터미널을 여는 중…", comesBack: "연결이 끊겼어요. 다시 잇는 중…", heldTyped: "연결이 없을 때 친 글이에요. 아직 터미널에 넣지 않았어요.", unsureTyped: "이 글이 들어갔는지 알 수 없어요. 터미널을 보세요.", typeNow: "지금 입력", drop: "버리기",
  notDrawn: "이 터미널을 화면에 그리지 못했어요.", openAgain: "다시 열기", asksSecret: "입력하지 않았어요. 터미널이 비밀번호를 묻고 있어요.", notPut: "넣지 않았어요. 그사이 입력하는 칸이 바뀌었어요.", lookFirst: "여러 줄이에요. 확인하고 보내세요.",
  exited: "이 터미널의 프로그램이 끝났어요.", taken: "다른 앱이 이 터미널을 열고 있어요.", openHere: "여기서 열기",
  wantsCopy: "프로그램이 이 기기에 복사하려고 해요.", notCopied: "복사하지 못했어요. 브라우저가 막았어요.", cannotPaste: "붙여넣지 못했어요. 브라우저가 막았어요.", noKey: "Ctrl·Alt 조합은 영문 자판으로 바꾸거나 키 바의 ^C를 쓰세요.", uploading: "올리는 중…", notUploaded: "파일을 올리지 못했어요.",
  fitHere: "터미널을 이 창 크기로 맞추기", ownSize: "터미널을 원래 크기로", forAll: "PC에서도", wraps: "화면 폭에 맞춰 줄바꿈", ownWidth: "원래 폭으로 보기", markStart: "선택 시작", markEnd: "선택 끝", selectText: "텍스트 선택", selectHere: "브라우저처럼 길게 눌러 선택하세요",
  findInTerminal: "터미널에서 찾기", previousPlace: "이전 결과", nextPlace: "다음 결과", notFoundNow: "지금은 못 찾아요",
  inputLine: "입력 줄", typeLine: "한 줄 입력…", password: "비밀번호 또는 PIN", neverKept: "저장하지 않아요",
  terminalKeys: "터미널 키", showKeyboard: "키보드 보이기", hideKeyboard: "키보드 숨기기", arrowPad: "방향 패드", replies: "빠른 답장", noReplies: "아직 빠른 답장이 없어요.", sentBefore: "보낸 줄", nothingSent: "여기서 이 PC의 터미널로 보낸 줄이 아직 없어요.", clearSent: "지우기",
  paste: "붙여넣기", enterKey: "Enter", clearLine: "줄 지우기", pressKey: (key) => `${key} 누르기`, keyLocked: (key) => `${key}, 고정됨`, sendText: (text) => `${text} 보내기`, typeText: (text) => `${text} 입력`,
  keys: { ArrowUp: "위", ArrowDown: "아래", ArrowLeft: "왼쪽", ArrowRight: "오른쪽", Backspace: "지우기", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" },
};

export const language = (settings.language ?? navigator.language).slice(0, 2) === "ko" ? "ko" : "en";
export const t: Words = language === "ko" ? ko : en;

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** How long something has lasted: `8m`, `3h`, `2d`; null under a minute. */
export const lasted = (ms: number): string | null =>
  ms < MINUTE ? null : ms < HOUR ? t.minutes(Math.floor(ms / MINUTE)) : ms < DAY ? t.hours(Math.floor(ms / HOUR)) : t.days(Math.floor(ms / DAY));
/** The same as the list has room for it. */
export const age = (ms: number): string => ms < MINUTE ? "<1m" : ms < HOUR ? `${Math.floor(ms / MINUTE)}m` : ms < DAY ? `${Math.floor(ms / HOUR)}h` : `${Math.floor(ms / DAY)}d`;
/** How long ago something was read, which is good for two minutes. */
export const since = (at: number, now: number): string => now - at < 2 * MINUTE ? t.justNow : t.ago(lasted(now - at)!);
/** How long until then, in two steps: `2h 5m`, `3d 4h`. */
export function until(at: number, now: number): string {
  const minutes = Math.ceil((at - now) / MINUTE), hours = Math.floor(minutes / 60);
  return minutes < 60 ? t.minutes(minutes) : hours < 24 ? `${t.hours(hours)} ${t.minutes(minutes % 60)}` : `${t.days(Math.floor(hours / 24))} ${t.hours(hours % 24)}`;
}
/** Under one percent the first place after the point counts: it is not nothing. */
export const percent = (value: number): string => `${value > 0 && value < 1 ? value.toFixed(1) : Math.round(value)}%`;
/** Money, or credits of a service's own. */
export function amount(sum: number, currency: string | null): string {
  try { return new Intl.NumberFormat(language, currency ? { style: "currency", currency } : { maximumFractionDigits: 0 }).format(sum); } catch { return `${sum} ${currency}`; }
}
/** The clock's time today, with the day before that. */
export const clock = (at: number): string => new Intl.DateTimeFormat(language,
  Date.now() - at < DAY / 2 ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
/** How long something took, with its seconds: `2m 36s`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), rest = seconds % 60, whole = lasted((seconds - rest) * 1000);
  return [...whole ? [whole] : [], ...!whole || (rest > 0 && seconds < 3600) ? [t.seconds(rest)] : []].join(" ");
}
