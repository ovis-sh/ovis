import { settings } from "./settings.ts";

/** Every word a person reads, in the languages there are. A new language is one more of these; what is missing is English. */
const en = {
  noConnection: "No connection", connecting: "Connecting…", lastSeen: (when: string) => `Last seen ${when}`,
  signIn: "Sign in to this PC first.", openOvis: "Open Ovis", runtimeSilent: (what: string) => `${what} does not answer. Trying again.`,
  workspaces: "Workspaces", worktreesOf: (name: string) => `Worktrees of ${name}`, agents: "Agents", needYou: (n: number) => n === 1 ? "1 needs you" : `${n} need you`, ready: (n: number) => `+${n} ready`, nothingOpen: "Nothing is open on this PC.",
  nothingFound: "Nothing found.", search: "Search", settings: "Settings", left: "Left", back: "Back", backWaiting: (n: number) => `Back, ${n} waiting elsewhere`,
  question: "Question", done: "Done", finished: "Finished.", stopped: "Stopped on an error", terminal: "Terminal", chat: "Chat", notHandedOver: "Not delivered", unsent: "Not sent yet",
  now: "now", minutes: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d`, yesterday: "yesterday",
  working: "Working", workingFor: (time: string) => `Working ${time}`,
  gone: "This terminal is not open any more.", pick: "Pick an agent on the left.",
  // the question card
  seeTerminal: "See the terminal", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", ownWords: "Say it in your own words", submit: "Send answer",
  sending: "Sending…", waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.",
  answerGone: "Too late: the question was gone. Nothing was typed.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.", dismiss: "Dismiss", answered: "Answered",
  // the chat
  loading: "Reading the conversation…", empty: "Nothing said yet.", older: "Show earlier messages", chatFailed: "The conversation could not be read.", tryAgain: "Try again",
  fromScreen: "No record of this conversation was found. This is the terminal's text.", toEnd: "To the newest", newBelow: "New below",
  workedFor: (time: string) => `Worked ${time}`, edits: (n: number) => n === 1 ? "1 edit" : `${n} edits`, commands: (n: number) => n === 1 ? "1 command" : `${n} commands`,
  reads: (n: number) => n === 1 ? "1 read" : `${n} reads`, tools: (n: number) => n === 1 ? "1 other tool" : `${n} other tools`, thought: "Thought",
  filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, copy: "Copy", copied: "Copied", failedTool: "failed", nothingMore: "There is nothing more.",
  // the composer
  messageTo: (name: string) => `Message ${name}`, attach: "Attach files", removeFile: (name: string) => `Remove ${name}`, send: "Send", stop: "Stop", stopping: "Stopping…",
  stopUnclear: "It may still be working. Look at the terminal.",
  delivered: "Delivered", messageWaits: "No connection. Goes out as soon as there is one.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", failed: "Not sent.",
  },
  edit: "Edit", cancel: "Cancel", oldOvis: "This box is still being built.", openTerminal: "Open the terminal in the old Ovis",
  quickReplies: ["continue", "commit and push", "retry"],
};
export type Words = typeof en;

const ko: Words = {
  noConnection: "연결 안 됨", connecting: "연결하는 중…", lastSeen: (when) => `${when}에 마지막으로 봄`,
  signIn: "먼저 이 PC에 로그인하세요.", openOvis: "Ovis 열기", runtimeSilent: (what) => `${what}가 대답하지 않아요. 다시 해 보는 중이에요.`,
  workspaces: "워크스페이스", worktreesOf: (name) => `${name}의 워크트리`, agents: "에이전트", needYou: (n) => `응답 필요 ${n}개`, ready: (n) => `+${n} 준비됨`, nothingOpen: "이 PC에 열린 것이 없어요.",
  nothingFound: "찾은 것이 없어요.", search: "찾기", settings: "설정", left: "남은 한도", back: "뒤로", backWaiting: (n) => `뒤로, 다른 곳에서 ${n}개가 기다려요`,
  question: "질문", done: "끝남", finished: "끝났어요.", stopped: "오류로 멈춤", terminal: "터미널", chat: "채팅", notHandedOver: "전달 안 됨", unsent: "아직 안 보냄",
  now: "방금", minutes: (n) => `${n}분`, hours: (n) => `${n}시간`, days: (n) => `${n}일`, yesterday: "어제",
  working: "일하는 중", workingFor: (time) => `${time}째`,
  gone: "이 터미널은 이제 없어요.", pick: "왼쪽에서 에이전트를 고르세요.",
  seeTerminal: "터미널에서 보기", answerInTerminal: "Ovis가 읽지 못하는 질문이에요. 터미널에서 답하세요.", ownWords: "직접 써서 답하기", submit: "답 보내기",
  sending: "보내는 중…", waitsForConnection: "연결이 없어요. 15분 안에 연결되면 보내요.",
  answerGone: "늦었어요. 질문이 이미 사라져서 아무것도 입력하지 않았어요.", answerUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  answerExpired: "15분 동안 연결이 없어 이 답을 버렸어요. 질문이 아직 있으면 다시 답하세요.", answerRefused: "답하지 못했어요. 아무것도 입력하지 않았어요.", dismiss: "닫기", answered: "답함",
  loading: "대화를 읽는 중…", empty: "아직 나눈 말이 없어요.", older: "이전 대화 보기", chatFailed: "대화를 읽지 못했어요.", tryAgain: "다시 해 보기",
  fromScreen: "이 대화의 기록을 찾지 못해 터미널의 글을 보여 줘요.", toEnd: "맨 아래로", newBelow: "아래에 새 글",
  workedFor: (time) => `${time} 일함`, edits: (n) => `편집 ${n}`, commands: (n) => `명령 ${n}`, reads: (n) => `읽기 ${n}`, tools: (n) => `다른 도구 ${n}`, thought: "생각함",
  filesChanged: (n) => `파일 ${n}개 바뀜`, copy: "복사", copied: "복사함", failedTool: "실패", nothingMore: "더 볼 것이 없어요.",
  messageTo: (name) => `${name}에게 메시지`, attach: "파일 붙이기", removeFile: (name) => `${name} 빼기`, send: "보내기", stop: "멈추기", stopping: "멈추는 중…",
  stopUnclear: "아직 일하고 있을 수 있어요. 터미널을 보세요.",
  delivered: "전달됨", messageWaits: "연결이 없어요. 연결되면 바로 보내요.", messageUnsure: "PC의 답이 없어요. 이미 도착했을 수도 있어요. 다시 물어보는 중이에요.", messageUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  why: {
    question: "못 보냈어요. 답을 기다리는 질문이 있어요.", draft: "못 보냈어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 보냈어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 보냈어요. 여기에 에이전트가 없어요.", conversation: "못 보냈어요. 터미널이 다른 대화로 넘어갔어요.", failed: "못 보냈어요.",
  },
  edit: "고치기", cancel: "취소", oldOvis: "이 상자는 아직 만드는 중이에요.", openTerminal: "이전 Ovis에서 터미널 열기",
  quickReplies: ["계속", "커밋하고 푸시", "다시"],
};

export const language = (settings.language ?? navigator.language).slice(0, 2) === "ko" ? "ko" : "en";
export const t: Words = language === "ko" ? ko : en;

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** How long something has lasted: `8m`, `3h`, `2d`; null under a minute. */
export const lasted = (ms: number): string | null =>
  ms < MINUTE ? null : ms < HOUR ? t.minutes(Math.floor(ms / MINUTE)) : ms < DAY ? t.hours(Math.floor(ms / HOUR)) : t.days(Math.floor(ms / DAY));
export const ago = (at: number, now = Date.now()): string => lasted(now - at) ?? t.now;
/** The same as the list has room for it. */
export const age = (ms: number): string => ms < MINUTE ? "<1m" : ms < HOUR ? `${Math.floor(ms / MINUTE)}m` : ms < DAY ? `${Math.floor(ms / HOUR)}h` : `${Math.floor(ms / DAY)}d`;
/** The clock's time today, with the day before that. */
export const clock = (at: number): string => new Intl.DateTimeFormat(language,
  Date.now() - at < DAY / 2 ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
