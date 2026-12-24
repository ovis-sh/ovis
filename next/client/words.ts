import { settings } from "./settings.ts";

/**
 * Every word a person reads in the first picture, and those more than one part says, in the languages there are. What only a part says
 * that is fetched later belongs beside that part, as the words of the chat, the terminal, the boxes, the usage limits and the menus are.
 */
const en = {
  connection: { connecting: "Connecting…", live: "Connected", lost: "No connection", signed_out: "No connection", off: "No connection", update: "Update Ovis there to see it here", refused: "Does not let this PC in any more" }, cut: "Disconnected", tooOld: "The Ovis there is too old for it. Update it first.", lastSeen: (when: string) => `Last seen ${when}`,
  host: "Host", ways: { address: "Address" } as Readonly<Record<string, string>>, updateOvis: "Update Ovis", updatesOvis: "Updating Ovis there…", notUpdated: "Ovis there could not be updated.",
  signIn: "Sign in to this PC first.", openOvis: "Open Ovis", runtimeSilent: (what: string) => `${what} does not answer. Trying again.`,
  runtimeOff: { herdr: "herdr is not running. Start it on the PC.", "herdr-core": "herdr-core is not running. Open the Herdr app on the PC." },
  // why a PC is not reached
  away: {
    pc: "No answer. Is the PC awake and Ovis on?", network: "This device seems to have no network.", relay: "Relay not reached. Check your network.", places: "Open in too many windows.", other: "It cannot be opened from here just now.",
    refused: "That PC removed this PC's access. Add it again with a new pairing link.", shut: "This device is not let in there.",
  }, seeWhy: "See why", checkAgain: "Check again", checking: "Checking…",
  workspaces: "Workspaces", worktreesOf: (name: string) => `Worktrees of ${name}`, agents: "Agents", hideList: "Hide workspace list", showList: "Show workspace list", listWidth: "Width of the list. Drag it, or double-click to put it back", agentsHeight: "Height of the agents. Drag it, or double-click to put it back", nothingOpen: "Nothing is open on this PC.",
  nothingFound: "Nothing found.", search: "Search", searchOvis: "Search Ovis", settings: "Settings", back: "Back", backWaiting: (n: number) => `Back, ${n} waiting elsewhere`,
  question: "Question", done: "Done", stopped: "Stopped on an error", terminal: "Terminal", chat: "Chat", notHandedOver: "Not delivered", unsent: "Not sent yet",
  usage: "Subscription usage", counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent,
  spans: { session: "Session", day: "Daily", week: "Weekly", month: "Monthly" },
  onlyWatches: "This device can only watch.",
  justNow: "just now", ago: (time: string) => `${time} ago`,
  minutes: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d`,
  working: "Working", background: "Background", groups: { blocked: "Needs you", done: "Done", working: "Working", unknown: "Status unknown", idle: "Ready" }, helpersOf: (name: string) => `Helpers of ${name}`,
  pcs: "PCs", pcsNow: (name: string) => `PCs: ${name}`, addPc: "Add a PC", managePcs: "Manage PCs", sortAgents: "Sort agents", withinState: "Within a state",
  orders: { state: "Priority", workspace: "Grouped by workspace", waiting: "Waiting first", activity: "Activity", name: "Name" }, withins: { recent: "Recent", wait: "Longest wait", name: "Name" }, orderWays: { name: ["A to Z", "Z to A"] as [string, string], activity: ["Newest first", "Oldest first"] as [string, string] },
  gone: "This terminal is not open any more.", pick: "Pick an agent on the left.",
  more: "More", chosen: "Chosen", nextWaiting: "Open the next one that waits", toFace: { terminal: "Switch to the terminal", chat: "Switch to the chat" }, copyLink: "Copy link", openInOld: "Open in the old Ovis", toEarlier: "Back to the earlier screens",
  pulls: (n: number, state: string) => `${n} pull requests, first: ${state}`, pullState: { failing: "Checks fail", changes: "Changes requested", pending: "Checks are running", open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" },
  memory: "Memory", disk: "Disk", load: "Load", loadOf: (name: string) => `What ${name} has to do`, loadAverage: "On average over 1, 5 and 15 minutes", cores: (n: number) => n === 1 ? "1 core" : `${n} cores`, upFor: (time: string) => `up for ${time}`,
  needYou: (n: number) => n === 1 ? "1 needs you" : `${n} need you`,
  // the note on top
  news: "News from other panes", yes: "Yes", no: "No", view: "View", others: (n: number) => `${n} more`,
  // the question card
  recommended: "Recommended", grants: { once: "This time only", always: "Keep allowing", deny: "Deny" }, orOwnWords: "Or type your own answer",
  wholeQuestion: "Whole question", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", unreadable: "Ovis cannot read this dialog.", ownWords: "Say it in your own words", submit: "Send answer",
  sending: "Sending…", waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.",
  answerGone: "Too late: the question was gone. Nothing was typed.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.", dismiss: "Dismiss",
  // the chat
  loading: "Reading the conversation…", tryAgain: "Try again",
  toEnd: "To the newest",
  seconds: (n: number) => `${n}s`, needsYou: "Needs you", wrap: "Wrap lines",
  copy: "Copy", copied: "Copied",
  // the composer
  attach: "Attach files", send: "Send",
  messageWaits: "No connection. Goes out as soon as there is one.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  showMore: "Show more",
  edit: "Edit", cancel: "Cancel",
  alerts: "Alerts on this device", alertsNow: (on: boolean): string => on ? "On" : "Off", alertsOn: "Alerts are on.", alertsOff: "Alerts are off.", alertsBlocked: "This browser does not allow alerts from Ovis.", alertsFailed: "The alerts could not be turned on.",
  // files and what changed
  files: "Files", changes: "Changed files", opening: "Opening…", notLoaded: "This part of Ovis did not load.", folderAbove: "Folder above", andMore: "There are more.",
  what: { new: "New", added: "Added", changed: "Changed", renamed: "Renamed", deleted: "Deleted", conflict: "In conflict" },
  copyAll: "Copy all of it",
  changedFiles: (n: number) => `Changed files ${n}`,
  // new work
  newWork: "New work", newIn: (name: string) => `New tab in ${name}`, newHere: "New tab here", pc: "PC", folder: "Folder", browse: "Browse", recentFolders: "Recent folders", agent: "Agent", onlyTerminal: "Terminal only", lookingForAgents: "Looking for the agents on this PC…",
  goOnWith: "Go on with an earlier conversation", openNow: "open now", start: "Start", startAnyway: "Start all the same", starting: "Starting…", maybeStarted: "No answer from the PC. It may have started all the same: look in the list first.", startedAndGone: "It started, but its terminal is not there. It may have ended at once.",
  maybeClosed: "No answer from the PC. It may be closed already.", goneWorkspace: "This workspace is not open any more.", closeWorkspace: "Close workspace", closing: "Closing…", closeWhat: (name: string) => `Close ${name}?`, closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `All ${n} terminals in it end`}, with the agents and programs that run there. Files and conversations stay.`,
  close: "Close",
  webPage: "Web page",
  noFile: {
    connection: "No connection.", failed: "This could not be read.", not_found: "There is no such file.", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.",
  },
  quickReplies: ["continue", "commit and push", "retry"],
  // tabs and splits
  tab: (n: number) => `Tab ${n}`, newTab: "New tab", moreTabs: (n: number) => `${n} more tabs`, renameTab: "Rename tab", closeTab: "Close tab", closePane: "Close pane", renamePane: "Rename pane", splitRight: "Split right", splitDown: "Split down", zoomPane: "Zoom pane", unzoomPane: "Unzoom pane", resizeSplit: "Resize split",
  tabActions: (name: string) => `Actions for ${name}`, paneActions: (name: string) => `Pane actions for ${name}`, notDone: "Not done.", maybeDone: "No answer from the PC. It may have been done all the same.",
  closesAgent: "Its agent, and every command still running in it, ends with it.", closesWorkspace: (name: string) => `It is the last tab of ${name}: the workspace closes with it, and everything in it ends.`,
};
export type Words = typeof en;

const ko: Words = {
  connection: { connecting: "연결하는 중…", live: "연결됨", lost: "연결 안 됨", signed_out: "연결 안 됨", off: "연결 안 됨", update: "여기서 보려면 그 PC의 Ovis를 업데이트하세요", refused: "이 PC를 더는 들여보내지 않아요" }, cut: "연결 끊김", tooOld: "그 PC의 Ovis가 오래돼서 할 수 없어요. 먼저 업데이트하세요.", lastSeen: (when) => `${when}에 마지막으로 봄`,
  host: "호스트", ways: { address: "주소" }, updateOvis: "Ovis 업데이트", updatesOvis: "그 PC의 Ovis를 업데이트하는 중…", notUpdated: "그 PC의 Ovis를 업데이트하지 못했어요.",
  signIn: "먼저 이 PC에 로그인하세요.", openOvis: "Ovis 열기", runtimeSilent: (what) => `${what}가 대답하지 않아요. 다시 해 보는 중이에요.`,
  runtimeOff: { herdr: "herdr가 꺼져 있어요. PC에서 herdr를 시작하세요.", "herdr-core": "herdr-core가 꺼져 있어요. PC에서 Herdr 앱을 여세요." },
  away: {
    pc: "대답이 없어요. PC가 깨어 있고 Ovis가 켜져 있나요?", network: "이 기기에 네트워크가 없는 것 같아요.", relay: "릴레이에 닿지 못했어요. 네트워크를 확인하세요.", places: "창을 너무 많이 열었어요.", other: "지금은 여기서 열 수 없어요.",
    refused: "그 PC가 이 PC의 접근을 해제했어요. 새 페어링 링크로 다시 추가하세요.", shut: "그 PC에는 이 기기로 들어갈 수 없어요.",
  }, seeWhy: "까닭 보기", checkAgain: "다시 확인", checking: "확인 중…",
  workspaces: "워크스페이스", worktreesOf: (name) => `${name}의 워크트리`, agents: "에이전트", hideList: "워크스페이스 목록 숨기기", showList: "워크스페이스 목록 보이기", listWidth: "목록 너비. 끌어서 바꾸고, 두 번 누르면 처음대로", agentsHeight: "에이전트 칸 높이. 끌어서 바꾸고, 두 번 누르면 처음대로", nothingOpen: "이 PC에 열린 것이 없어요.",
  nothingFound: "찾은 것이 없어요.", search: "찾기", searchOvis: "Ovis에서 찾기", settings: "설정", back: "뒤로", backWaiting: (n) => `뒤로, 다른 곳에서 ${n}개가 기다려요`,
  question: "질문", done: "끝남", stopped: "오류로 멈춤", terminal: "터미널", chat: "채팅", notHandedOver: "전달 안 됨", unsent: "아직 안 보냄",
  usage: "구독 사용량", counted: (percent, count) => count === "left" ? `${percent} 남음` : percent,
  spans: { session: "세션", day: "일간", week: "주간", month: "월간" },
  onlyWatches: "이 기기는 보기만 할 수 있습니다.",
  justNow: "방금", ago: (time) => `${time} 전`,
  minutes: (n) => `${n}분`, hours: (n) => `${n}시간`, days: (n) => `${n}일`,
  working: "일하는 중", background: "백그라운드", groups: { blocked: "응답 필요", done: "완료", working: "작업 중", unknown: "상태 알 수 없음", idle: "준비됨" }, helpersOf: (name) => `${name}의 도우미`,
  pcs: "PC", pcsNow: (name) => `PC: ${name}`, addPc: "PC 추가", managePcs: "PC 관리", sortAgents: "에이전트 정렬", withinState: "같은 상태 안에서",
  orders: { state: "급한 순", workspace: "워크스페이스별", waiting: "응답 필요 먼저", activity: "활동순", name: "이름순" }, withins: { recent: "최근", wait: "오래 기다린 순", name: "이름" }, orderWays: { name: ["가나다순", "가나다 역순"], activity: ["최근 변경 먼저", "오래된 변경 먼저"] },
  gone: "이 터미널은 이제 없어요.", pick: "왼쪽에서 에이전트를 고르세요.",
  more: "더 보기", chosen: "선택됨", nextWaiting: "다음 응답 필요 패널 열기", toFace: { terminal: "터미널로 바꾸기", chat: "채팅으로 바꾸기" }, copyLink: "링크 복사", openInOld: "이전 Ovis에서 열기", toEarlier: "이전 화면으로 돌아가기",
  pulls: (n, state) => `PR ${n}개, 먼저 볼 것: ${state}`, pullState: { failing: "검사 실패", changes: "수정 요청됨", pending: "검사 중", open: "열림", draft: "초안", merged: "병합됨", closed: "닫힘" },
  memory: "메모리", disk: "디스크", load: "부하", loadOf: (name) => `${name}의 상태`, loadAverage: "1분, 5분, 15분 평균", cores: (n) => `코어 ${n}개`, upFor: (time) => `켜진 지 ${time}`,
  needYou: (n) => `응답 필요 ${n}개`,
  news: "다른 패널의 소식", yes: "예", no: "아니요", view: "보기", others: (n) => `외 ${n}개`,
  recommended: "추천", grants: { once: "이번만", always: "계속 허용", deny: "거부" }, orOwnWords: "또는 직접 답변 입력",
  wholeQuestion: "질문 전체", answerInTerminal: "Ovis가 읽지 못하는 질문이에요. 터미널에서 답하세요.", unreadable: "Ovis가 읽지 못하는 질문이에요.", ownWords: "직접 써서 답하기", submit: "답 보내기",
  sending: "보내는 중…", waitsForConnection: "연결이 없어요. 15분 안에 연결되면 보내요.",
  answerGone: "늦었어요. 질문이 이미 사라져서 아무것도 입력하지 않았어요.", answerUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  answerExpired: "15분 동안 연결이 없어 이 답을 버렸어요. 질문이 아직 있으면 다시 답하세요.", answerRefused: "답하지 못했어요. 아무것도 입력하지 않았어요.", dismiss: "닫기",
  loading: "대화를 읽는 중…", tryAgain: "다시 해 보기",
  toEnd: "맨 아래로",
  seconds: (n) => `${n}초`, needsYou: "응답 필요", wrap: "줄 바꿈",
  copy: "복사", copied: "복사함",
  attach: "파일 붙이기", send: "보내기",
  messageWaits: "연결이 없어요. 연결되면 바로 보내요.", messageUnsure: "PC의 답이 없어요. 이미 도착했을 수도 있어요. 다시 물어보는 중이에요.", messageUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  showMore: "더 보기",
  edit: "고치기", cancel: "취소",
  alerts: "이 기기의 알림", alertsNow: (on) => on ? "켜짐" : "꺼짐", alertsOn: "알림을 켰어요.", alertsOff: "알림을 껐어요.", alertsBlocked: "이 브라우저가 Ovis의 알림을 막고 있어요.", alertsFailed: "알림을 켜지 못했어요.",
  files: "파일", changes: "바뀐 파일", opening: "여는 중…", notLoaded: "Ovis의 이 부분을 불러오지 못했어요.", folderAbove: "위 폴더", andMore: "더 있어요.",
  what: { new: "새 파일", added: "추가됨", changed: "바뀜", renamed: "이름 바뀜", deleted: "지워짐", conflict: "충돌" },
  copyAll: "전체 복사",
  changedFiles: (n) => `바뀐 파일 ${n}`,
  newWork: "새 작업", newIn: (name) => `${name}에 새 탭`, newHere: "여기에 새 탭", pc: "PC", folder: "폴더", browse: "찾아보기", recentFolders: "최근 폴더", agent: "에이전트", onlyTerminal: "터미널만", lookingForAgents: "이 PC에 있는 에이전트를 찾는 중…",
  goOnWith: "이전 대화 이어서 하기", openNow: "열려 있음", start: "시작", startAnyway: "그래도 시작", starting: "시작하는 중…", maybeStarted: "PC가 답하지 않았어요. 그래도 시작됐을 수 있으니 먼저 목록을 보세요.", startedAndGone: "시작했지만 터미널이 보이지 않아요. 바로 끝났을 수 있어요.",
  maybeClosed: "PC가 답하지 않았어요. 이미 닫혔을 수도 있어요.", goneWorkspace: "이 워크스페이스는 이제 없어요.", closeWorkspace: "워크스페이스 닫기", closing: "닫는 중…", closeWhat: (name) => `${name} 닫기`, closesAll: (n) => `안에 있는 터미널 ${n}개와 거기서 돌던 에이전트, 프로그램이 모두 끝나요. 파일과 대화 기록은 남아요.`,
  close: "닫기",
  webPage: "웹 페이지",
  noFile: {
    connection: "연결이 없어요.", failed: "읽지 못했어요.", not_found: "그런 파일이 없어요.", secret: "키, 비밀번호, Ovis의 기록은 열지 않아요.", too_large: "여기서 보기에는 너무 긴 글이에요.",
    not_allowed: "PC가 허락하지 않아요.", exists: "같은 이름이 이미 있어요.", invalid: "파일이나 폴더에 쓸 수 없는 이름이에요.", linked: "디스크에 이름이 둘인 파일이라 Ovis가 열지 않아요.", no_file: "보통 파일이 아니에요.", moved: "파일이 방금 다른 것으로 바뀌었어요. 다시 해 보세요.",
    outside: "이 터미널의 폴더 아래에 있는 파일만 고칠 수 있어요.", no_repository: "Git 저장소가 아닌 폴더예요.", not_trusted: "다른 사용자의 폴더라서 Git이 믿지 않아요.", no_base: "견주어 볼 메인 브랜치가 없어요.", too_slow: "Git이 제때 대답하지 않았어요.", read_only: "이 기기는 보기만 할 수 있어요.",
  },
  quickReplies: ["계속", "커밋하고 푸시", "다시"],
  tab: (n) => `탭 ${n}`, newTab: "새 탭", moreTabs: (n) => `탭 ${n}개 더 보기`, renameTab: "탭 이름 바꾸기", closeTab: "탭 닫기", closePane: "패널 닫기", renamePane: "패널 이름 바꾸기", splitRight: "오른쪽으로 분할", splitDown: "아래로 분할", zoomPane: "패널 확대", unzoomPane: "패널 확대 해제", resizeSplit: "분할 경계 크기 조절",
  tabActions: (name) => `${name} 메뉴`, paneActions: (name) => `${name} 패널 메뉴`, notDone: "하지 못했어요.", maybeDone: "PC가 답하지 않았어요. 그래도 됐을 수 있어요.",
  closesAgent: "그 안의 에이전트와 실행 중인 명령도 함께 끝나요.", closesWorkspace: (name) => `${name}의 마지막 탭이에요. 워크스페이스도 함께 닫히고 그 안의 것이 모두 끝나요.`,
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
