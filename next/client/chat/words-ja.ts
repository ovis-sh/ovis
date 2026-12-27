import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const ja = {
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "選ぶ番号を入力 (例: 1 3)", typeAnswer: "返答を入力…",
  answerAbove: "Answer on the card above", allowsNothing: "Not sent: nothing typed here allows anything. Answer on the card above.", asMessage: "Send as a message",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "See the terminal", findInChat: "会話を検索", empty: "Nothing said yet.", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "Show earlier messages", between: "Messages in between are left out. Show more",
  chatFailed: "The conversation could not be read.", fromScreen: "No record of this conversation was found. This is the terminal's text.", newBelow: "New below", toMine: "To my message above", toMyLast: "To my last message", isLate: "The chat is behind", workingNow: "作業中…", compactsNow: "Compacting the conversation…", noPc: "Can't reach the PC. Reconnecting…",
  did: { edit: "編集", write: "書き込み", read: "読み取り", search: "Searched", command: "実行", plan: "Updated the plan", ask: "Asked you", helper: "Handed to a helper" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "実行中", plan: "Updating the plan", ask: "Asking you", helper: "A helper works" }, /** Of a step that waits for a yes. */ waits: { edit: "編集", write: "Write", read: "読み取り", search: "検索", command: "Command", plan: "計画", ask: "質問", helper: "ヘルパー" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "ファイル"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} searches`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} web lookups`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} commands`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} helpers`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} other tools` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `${time} in all` : `(${time} in all)`, worked: "作業完了", workedFor: (time: string) => `Worked ${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, failedTool: "失敗",
  nothingMore: "There is nothing more.", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "別のセッションからのメッセージ", taskEnded: "バックグラウンドタスクが終了しました",
  noReport: "タスクは結果を返しませんでした.", endedAs: { failed: "失敗", cancelled: "キャンセル" }, newerEntry: "This version of Ovis cannot show this entry. See the terminal.", stoppedHere: "停止", cutHere: "The answer was cut off here: its program ended, or the disk of the PC is full.", compacted: "会話を圧縮しました", showSummary: "概要を表示", hideSummary: "概要を隠す",
  requestFailed: "リクエストに失敗しました", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} requests failed, then it was tried again`, chartOpens: "ファイルを開く", limit: "Usage limit reached", messageTo: (name: string) => `Message ${name}…`, removeFile: (name: string) => `Remove ${name}`, image: (n: number) => `Image ${n}`, goesOnceRead: "Goes once its files are read", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "テキストとして貼り付け",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "Close the list", commandList: "コマンド", fileList: "ファイル", noCommand: "一致するコマンドがありません。入力を続けるか、語を変えてください。", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, stop: "停止", stopping: "停止しています…", stopUnclear: "It may still be working. Look at the terminal.", notStopped: "Not stopped: the PC cannot be reached.",
  sent: "送信済み", sending: "送信中…", waitsForOne: "Waits for the one before it", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} messages wait their turn`, notRead: (agent: string, n: number) => n === 1 ? `${agent} has not read this yet` : `${agent} has not read ${n} messages yet`, clearAndSend: "消して送信", opensThere: "It goes on in the terminal.", answersThere: "Its answer is in the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", working: "Not done: the agent works. Try again when it rests.", failed: "Not sent.",
    not_installed: "Not sent: Collie works with Claude Code, which is not on this PC. Install it, then send this again.", signed_out: "Not sent: nobody is signed in to Claude Code on this PC. Run “claude auth login” in a terminal there, then send this again.",
    linked: "Not sent: a file that Collie reads at its start, as MEMORY.md in its folder ovis-collie, is a link or somebody else's. Put an ordinary file in its place, then send this again.",
  },
  asksCollie: "What can Collie do for you?", collieMay: "Collie reads without asking, and asks you before anything else. What you ask Collie to remember is still known in a new conversation (/clear).", stopUnheard: "Collie may still be working, and has not heard this yet.",
  modelAndEffort: "モデルと推論", changeModel: "モデルを変更", chooseModel: "モデルを選択", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "モデルを変更中…", effort: "推論レベルを変更中…" }, model: "モデル", reasoning: "推論", searchModels: "モデルを検索", clearSearch: "モデル検索を消去", allModels: "すべてのモデル",
  favorites: "お気に入り", filterModels: "モデルの絞り込み", noFavorites: "モデルの横の星を押すと、ここに表示されます。", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showLess: "折りたたむ", allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "メッセージ全体を表示", failedOnes: (n: number) => `${n} failed`, messagesGot: (n: number) => n === 1 ? "1 message received" : `${n} messages received`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} background tasks ended`,
  thinking: "考えています", told: { note: "メモ", tip: "ヒント", important: "重要", warning: "警告", caution: "注意" }, usual: "デフォルト",
  keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "Reading the models…", modelsUnread: "Could not read the agent's models.",
  changeUnclear: "The agent has not confirmed the change. Check its terminal.",
  notChanged: {
    question: "Not changed: a question waits for an answer.", draft: "Not changed: somebody's words stand in the terminal's input line.", no_input: "Not changed: the terminal shows another view.",
    no_agent: "Not changed: no agent runs here.", conversation: "Not changed: the terminal went on to another conversation.", working: "Not changed: the agent works. Try again when it rests.", failed: "Not changed.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };

/** How long something took, with its seconds, or its minutes where it took hours: `2m 36s`, `1h 10m`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return [hours && t.hours(hours), minutes % 60 && t.minutes(minutes % 60), !hours && (seconds % 60 || !minutes) && t.seconds(seconds % 60)].filter((part) => typeof part === "string").join(" ");
}
