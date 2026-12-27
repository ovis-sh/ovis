import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const zh = {
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "输入所选编号，例如 1 3", typeAnswer: "输入你的回复…",
  answerAbove: "Answer on the card above", allowsNothing: "Not sent: nothing typed here allows anything. Answer on the card above.", asMessage: "Send as a message",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "See the terminal", findInChat: "搜索对话", empty: "Nothing said yet.", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "Show earlier messages", between: "Messages in between are left out. Show more",
  chatFailed: "The conversation could not be read.", fromScreen: "No record of this conversation was found. This is the terminal's text.", newBelow: "New below", toMine: "To my message above", toMyLast: "To my last message", isLate: "The chat is behind", workingNow: "工作中…", compactsNow: "Compacting the conversation…", noPc: "Can't reach the PC. Reconnecting…",
  did: { edit: "已编辑", write: "已写入", read: "读取", search: "Searched", command: "已运行", plan: "Updated the plan", ask: "Asked you", helper: "Handed to a helper" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "运行中", plan: "Updating the plan", ask: "Asking you", helper: "A helper works" }, /** Of a step that waits for a yes. */ waits: { edit: "编辑", write: "Write", read: "读取", search: "搜索", command: "Command", plan: "计划", ask: "问题", helper: "Helper" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "文件"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} searches`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} web lookups`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} commands`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} helpers`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} other tools` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `${time} in all` : `(${time} in all)`, worked: "已工作", workedFor: (time: string) => `Worked ${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, failedTool: "失败",
  nothingMore: "There is nothing more.", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "来自另一个会话的消息", taskEnded: "后台任务已结束",
  noReport: "该任务没有返回结果.", endedAs: { failed: "失败", cancelled: "已取消" }, newerEntry: "This version of Ovis cannot show this entry. See the terminal.", stoppedHere: "已停止", cutHere: "The answer was cut off here: its program ended, or the disk of the PC is full.", compacted: "对话已压缩", showSummary: "显示摘要", hideSummary: "隐藏摘要",
  requestFailed: "请求失败", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} requests failed, then it was tried again`, chartOpens: "打开文件", limit: "Usage limit reached", messageTo: (name: string) => `Message ${name}…`, removeFile: (name: string) => `Remove ${name}`, image: (n: number) => `Image ${n}`, goesOnceRead: "Goes once its files are read", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "改为粘贴文本",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "Close the list", commandList: "命令", fileList: "文件", noCommand: "没有匹配的命令。继续输入，或换个词。", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, stop: "停止", stopping: "正在停止…", stopUnclear: "It may still be working. Look at the terminal.", notStopped: "Not stopped: the PC cannot be reached.",
  sent: "已发送", sending: "正在发送…", waitsForOne: "Waits for the one before it", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} messages wait their turn`, notRead: (agent: string, n: number) => n === 1 ? `${agent} has not read this yet` : `${agent} has not read ${n} messages yet`, clearAndSend: "清除并发送", opensThere: "It goes on in the terminal.", answersThere: "Its answer is in the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", working: "Not done: the agent works. Try again when it rests.", failed: "Not sent.",
    not_installed: "Not sent: Collie works with Claude Code, which is not on this PC. Install it, then send this again.", signed_out: "Not sent: nobody is signed in to Claude Code on this PC. Run “claude auth login” in a terminal there, then send this again.",
    linked: "Not sent: a file that Collie reads at its start, as MEMORY.md in its folder ovis-collie, is a link or somebody else's. Put an ordinary file in its place, then send this again.",
  },
  asksCollie: "What can Collie do for you?", collieMay: "Collie reads without asking, and asks you before anything else. What you ask Collie to remember is still known in a new conversation (/clear).", stopUnheard: "Collie may still be working, and has not heard this yet.",
  modelAndEffort: "模型和推理", changeModel: "更改模型", chooseModel: "选择模型", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "正在更改模型…", effort: "正在更改推理级别…" }, model: "模型", reasoning: "推理", searchModels: "搜索模型", clearSearch: "清除模型搜索", allModels: "所有模型",
  favorites: "收藏", filterModels: "筛选模型", noFavorites: "点击模型旁的星号即可在这里查看。", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showLess: "收起", allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "显示完整消息", failedOnes: (n: number) => `${n} failed`, messagesGot: (n: number) => n === 1 ? "1 message received" : `${n} messages received`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} background tasks ended`,
  thinking: "正在思考", told: { note: "备注", tip: "提示", important: "重要", warning: "警告", caution: "注意" }, usual: "默认",
  keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "Reading the models…", modelsUnread: "Could not read the agent's models.",
  changeUnclear: "The agent has not confirmed the change. Check its terminal.",
  notChanged: {
    question: "Not changed: a question waits for an answer.", draft: "Not changed: somebody's words stand in the terminal's input line.", no_input: "Not changed: the terminal shows another view.",
    no_agent: "Not changed: no agent runs here.", conversation: "Not changed: the terminal went on to another conversation.", working: "Not changed: the agent works. Try again when it rests.", failed: "Not changed.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };

/** How long something took, with its seconds, or its minutes where it took hours: `2m 36s`, `1h 10m`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return [hours && t.hours(hours), minutes % 60 && t.minutes(minutes % 60), !hours && (seconds % 60 || !minutes) && t.seconds(seconds % 60)].filter((part) => typeof part === "string").join(" ");
}
