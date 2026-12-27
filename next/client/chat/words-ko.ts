import type { Words } from "./words-en.ts";
import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const ko: Words = {
  typeNumber: (range) => `${range} 중 하나를 입력…`, typeNumberOrWords: (range) => `${range} 또는 직접 답변 입력…`, typeNumbers: "고른 번호를 입력하세요. 예: 1 3", typeAnswer: "답변 입력…",
  answerAbove: "위 카드에서 답하세요", allowsNothing: "보내지 않았어요. 여기에 쓴 글로는 아무것도 허락되지 않아요. 위 카드에서 답하세요.", asMessage: "메시지로 보내기",
  chooseFirst: (range) => `위 선택지 중 하나를 고르세요. ${range}를 입력하세요.`, seeTerminal: "터미널에서 보기", findInChat: "대화 검색", empty: "아직 나눈 말이 없어요.", begins: (agent, folder) => `${folder}에서 ${agent}에게 무엇을 맡길까요?`, older: "이전 대화 보기", between: "사이의 대화는 건너뛰었어요. 이어서 보기", chatFailed: "대화를 읽지 못했어요.", fromScreen: "이 대화의 기록을 찾지 못해 터미널의 글을 보여 줘요.",
  newBelow: "새 메시지", toMine: "위의 내 말로", toMyLast: "내 마지막 메시지로", isLate: "대화가 늦게 오고 있어요", workingNow: "작업 중…", compactsNow: "대화를 압축하는 중…", did: { edit: "편집함", write: "작성함", read: "읽음", search: "검색함", command: "실행함", plan: "계획 업데이트함", ask: "질문함", helper: "도우미에게 맡김" }, does: { edit: "편집 중", write: "작성 중", read: "읽는 중", search: "검색 중", command: "실행 중", plan: "계획 업데이트 중", ask: "질문 중", helper: "도우미 작업 중" }, waits: { edit: "편집", write: "작성", read: "읽기", search: "검색", command: "명령", plan: "계획", ask: "질문", helper: "도우미" }, noPc: "PC에 닿지 않아요. 다시 연결하는 중…",
  files: (edited, read) => edited ? `파일 ${edited}개 편집${read ? `, ${read}개 읽음` : ""}` : `파일 ${read}개 읽음`, searches: (n) => `검색 ${n}회`, lookups: (n) => `웹 조회 ${n}회`, commands: (n) => `명령 ${n}개`, helpers: (n) => `도우미 ${n}명`, times: (name, n) => `${name} ${n}회`, tools: (n, beside) => `${beside ? "다른 " : ""}도구 ${n}개`, inAll: (time, alone) => alone ? `전체 ${time}` : `(전체 ${time})`, worked: "작업함", workedFor: (time) => `${time} 작업`, thought: "생각함", filesChanged: (n) => `파일 ${n}개 변경됨`, failedTool: "실패",
  nothingMore: "더 볼 것이 없어요.", fromSession: (name) => name ? `다른 세션에서 온 메시지: ${name}` : "다른 세션에서 온 메시지", taskEnded: "백그라운드 작업 끝남", noReport: "작업이 결과를 남기지 않았어요.", endedAs: { failed: "실패", cancelled: "취소됨" },
  newerEntry: "이 버전의 Ovis는 보여 줄 수 없는 항목이에요. 터미널에서 보세요.", stoppedHere: "중지됨", cutHere: "답이 여기서 끊겼어요. 프로그램이 꺼졌거나 PC의 디스크가 가득 찼어요.", compacted: "대화가 압축됨", showSummary: "요약 펼치기", hideSummary: "요약 접기", requestFailed: "요청 실패", triedAgain: (n: number) => `요청 ${n}번이 실패해 다시 시도했어요`, chartOpens: "파일 열기", limit: "사용 한도에 닿았어요", messageTo: (name) => `${name}에게 메시지…`, removeFile: (name) => `${name} 빼기`, image: (n) => `이미지 ${n}`, goesOnceRead: "파일을 다 읽으면 보내요", unread: (files) => `읽지 못해 빠졌어요: ${files}`, tooLarge: (files) => `너무 커서 붙이지 못했어요: ${files}. 파일 하나는 32MB까지예요.`, asText: "텍스트로 붙여넣기",
  cutOff: (n) => `붙여넣은 내용 중 ${n.toLocaleString()}자가 들어가지 않았습니다. 메시지는 20,000자까지 담을 수 있습니다.`, closeList: "목록 닫기", commandList: "명령", fileList: "파일", noCommand: "일치하는 명령이 없습니다. 계속 입력하거나 단어를 바꿔 보세요.", signsLeft: (n) => `${n}자 남음`, noneLeft: (most) => `${most.toLocaleString()}자 한도`, tooMuch: (most) => `다 들어가지 않아요. 메시지는 ${most.toLocaleString()}자까지 쓸 수 있어요.`,
  stop: "멈추기", stopping: "멈추는 중…", stopUnclear: "아직 일하고 있을 수 있어요. 터미널을 보세요.", notStopped: "못 멈췄어요. PC에 연결할 수 없어요.", sent: "보냈어요", sending: "보내는 중…", waitsForOne: "앞 메시지를 기다려요", waitsTurn: (n) => n === 1 ? "차례를 기다려요" : `메시지 ${n}개가 차례를 기다려요`, notRead: (agent, n) => n === 1 ? `${agent}가 아직 읽지 않았어요` : `${agent}가 메시지 ${n}개를 아직 읽지 않았어요`, clearAndSend: "지우고 보내기", opensThere: "터미널에서 이어져요.", answersThere: "답은 터미널에 있어요.",
  why: {
    question: "못 보냈어요. 답을 기다리는 질문이 있어요.", draft: "못 보냈어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 보냈어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 보냈어요. 여기에 에이전트가 없어요.", conversation: "못 보냈어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 보냈어요.",
    not_installed: "못 보냈어요. 콜리가 쓰는 Claude Code가 이 PC에 없어요. 설치한 뒤 다시 보내세요.", signed_out: "못 보냈어요. 콜리가 쓰는 Claude Code에 로그인되어 있지 않아요. 터미널에서 claude auth login을 실행한 뒤 다시 보내세요.",
    linked: "못 보냈어요. ovis-collie 폴더의 MEMORY.md처럼 콜리가 처음에 읽는 파일이 링크이거나 다른 사용자의 것이에요. 보통 파일로 바꾼 뒤 다시 보내세요.",
  },
  asksCollie: "콜리에게 무엇을 맡길까요?", collieMay: "읽는 일은 스스로 하고, 그 밖의 일은 먼저 물어봐요. 기억해 달라고 한 것은 새 대화(/clear)에서도 알아요.", stopUnheard: "아직 일하고 있을 수 있어요. 콜리가 아직 못 들었어요.",
  modelAndEffort: "모델과 추론", changeModel: "모델 바꾸기", chooseModel: "모델 고르기", effort: (level) => `추론 강도: ${level}`, changing: { model: "모델 바꾸는 중…", effort: "추론 강도 바꾸는 중…" }, model: "모델", reasoning: "추론 강도",
  searchModels: "모델 검색", clearSearch: "모델 검색어 지우기", allModels: "모든 모델", favorites: "즐겨찾기", filterModels: "모델 필터", noFavorites: "모델 옆의 별표를 누르면 여기에 나와요.", star: (name) => `${name} 즐겨찾기에 추가`,
  unstar: (name) => `${name} 즐겨찾기에서 빼기`, showLess: "접기", allLines: (n) => `${n}줄 모두 보기`, wholeMessage: "전체 메시지 보기", failedOnes: (n) => `실패 ${n}개`, messagesGot: (n) => `메시지 ${n}개 받음`, tasksEnded: (n) => `백그라운드 작업 ${n}개 끝남`, thinking: "생각",
  told: { note: "참고", tip: "팁", important: "중요", warning: "경고", caution: "주의" }, usual: "기본", keepsModel: (agent) => `${agent}는 고른 값을 새 세션의 기본값으로도 저장할 수 있어요.`, readingModels: "모델 목록을 읽는 중…",
  modelsUnread: "에이전트의 모델 목록을 읽지 못했어요.", changeUnclear: "바뀌었는지 확인하지 못했어요. 터미널을 확인하세요.",
  notChanged: {
    question: "못 바꿨어요. 답을 기다리는 질문이 있어요.", draft: "못 바꿨어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 바꿨어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 바꿨어요. 여기에 에이전트가 없어요.", conversation: "못 바꿨어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 바꿨어요.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ko };

/** How long something took, with its seconds, or its minutes where it took hours: `2m 36s`, `1h 10m`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return [hours && t.hours(hours), minutes % 60 && t.minutes(minutes % 60), !hours && (seconds % 60 || !minutes) && t.seconds(seconds % 60)].filter((part) => typeof part === "string").join(" ");
}
