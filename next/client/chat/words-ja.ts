import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const ja = {
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "選ぶ番号を入力 (例: 1 3)", typeAnswer: "返答を入力…",
  answerAbove: "上のカードに答えてください", allowsNothing: "未送信: ここに入力した内容は何も許可されません。上のカードに答えてください。", asMessage: "メッセージとして送信",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "ターミナルを見る", findInChat: "会話を検索", empty: "まだ何も言われていません。", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "以前のメッセージを表示する", between: "その間のメッセージは省略されます。もっと見る",
  chatFailed: "会話は読み取れませんでした。", fromScreen: "この会話の記録は見つかりませんでした。これは端末のテキストです。", newBelow: "以下の新規", toMine: "上記の私のメッセージへ", toMyLast: "最後のメッセージへ", isLate: "チャットは遅れています", workingNow: "作業中…", compactsNow: "会話をコンパクトにしています…", noPc: "PCにアクセスできません。再接続中…",
  did: { edit: "編集", write: "書き込み", read: "読み取り", search: "Searched", command: "実行", plan: "計画を更新しました", ask: "あなたに尋ねました", helper: "ヘルパーさんに手渡された" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "実行中", plan: "計画を更新する", ask: "あなたに尋ねます", helper: "ヘルパーが働いています" }, /** Of a step that waits for a yes. */ waits: { edit: "編集", write: "Write", read: "読み取り", search: "検索", command: "Command", plan: "計画", ask: "質問", helper: "ヘルパー" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "ファイル"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} searches`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} web lookups`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} commands`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} helpers`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} other tools` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `${time} in all` : `(${time} in all)`, worked: "作業完了", workedFor: (time: string) => `Worked ${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, failedTool: "失敗",
  nothingMore: "それ以上は何もありません。", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "別のセッションからのメッセージ", taskEnded: "バックグラウンドタスクが終了しました",
  noReport: "タスクは結果を返しませんでした.", endedAs: { failed: "失敗", cancelled: "キャンセル" }, newerEntry: "このバージョンの Ovis では、このエントリを表示できません。ターミナルを参照してください。", stoppedHere: "停止", cutHere: "答えはここで途切れました。プログラムが終了したか、PC のディスクがいっぱいです。", compacted: "会話を圧縮しました", showSummary: "概要を表示", hideSummary: "概要を隠す",
  requestFailed: "リクエストに失敗しました", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} requests failed, then it was tried again`, chartOpens: "ファイルを開く", limit: "使用制限に達しました", messageTo: (name: string) => `Message ${name}…`, removeFile: (name: string) => `Remove ${name}`, image: (n: number) => `Image ${n}`, goesOnceRead: "ファイルが読み取られると実行されます", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "テキストとして貼り付け",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "リストを閉じる", commandList: "コマンド", fileList: "ファイル", noCommand: "一致するコマンドがありません。入力を続けるか、語を変えてください。", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, stop: "停止", stopping: "停止しています…", stopUnclear: "まだ機能している可能性があります。ターミナルを見てください。", notStopped: "停止していません: PC にアクセスできません。",
  sent: "送信済み", sending: "送信中…", waitsForOne: "その前の人を待ちます", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} messages wait their turn`, notRead: (agent: string, n: number) => n === 1 ? `${agent} has not read this yet` : `${agent} has not read ${n} messages yet`, clearAndSend: "消して送信", opensThere: "それはターミナル内で続きます。", answersThere: "その答えはターミナルにあります。",
  why: {
    question: "未送信: 質問は回答を待っています。", draft: "未送信: 誰かの言葉が端末の入力ラインに表示されます。", no_input: "未送信: 端末には別のビューが表示されます。",
    no_agent: "未送信: ここではエージェントは実行されません。", conversation: "未送信: 端末は別の会話に進みました。", working: "未完了: エージェントは機能します。休んだときにもう一度試してください。", failed: "送信されませんでした。",
    not_installed: "未送信: コリーは、この PC にないクロード コードで動作します。インストールしてから再度送信してください。", signed_out: "未送信: この PC では誰もクロード コードにサインインしていません。そこの端末で「claude auth login」を実行し、これを再度送信します。",
    linked: "未送信: Collie が最初に読み取るファイル (ovis-collie フォルダー内の MEMORY.md ) は、リンクまたは他の人のファイルです。通常のファイルを元の場所に置き、再度送信してください。",
  },
  asksCollie: "コリーはあなたのために何ができるでしょうか？", collieMay: "コリーは何も尋ねずに本を読み、何よりもまずあなたに尋ねます。コリーに覚えておいてほしいとお願いしたことは、新しい会話 (/clear) で知られています。", stopUnheard: "コリーはまだ働いているかもしれないので、まだこのことを聞いていません。",
  modelAndEffort: "モデルと推論", changeModel: "モデルを変更", chooseModel: "モデルを選択", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "モデルを変更中…", effort: "推論レベルを変更中…" }, model: "モデル", reasoning: "推論", searchModels: "モデルを検索", clearSearch: "モデル検索を消去", allModels: "すべてのモデル",
  favorites: "お気に入り", filterModels: "モデルの絞り込み", noFavorites: "モデルの横の星を押すと、ここに表示されます。", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showLess: "折りたたむ", allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "メッセージ全体を表示", failedOnes: (n: number) => `${n} failed`, messagesGot: (n: number) => n === 1 ? "1 message received" : `${n} messages received`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} background tasks ended`,
  thinking: "考えています", told: { note: "メモ", tip: "ヒント", important: "重要", warning: "警告", caution: "注意" }, usual: "デフォルト",
  keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "モデルを読んでいます…", modelsUnread: "エージェントのモデルを読み取れませんでした。",
  changeUnclear: "エージェントは変更を確認していません。端子を確認してください。",
  notChanged: {
    question: "変更はありません: 質問は答えを待ちます。", draft: "変更なし: 誰かの言葉が端末の入力行に表示されます。", no_input: "変更なし: ターミナルには別のビューが表示されます。",
    no_agent: "変更なし: ここではエージェントは実行されません。", conversation: "変更なし: 端末は別の会話を続けました。", working: "変更なし: エージェントは機能します。休んだときにもう一度試してください。", failed: "変更されていません。",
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
