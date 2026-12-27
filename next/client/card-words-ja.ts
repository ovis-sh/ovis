import { t as all } from "./words.ts";

/** The words of a question's card and of the note on top, fetched with them. */
;


const ja = {
  recommended: "おすすめ", planReady: "コーディングを始めますか？", mendPlan: "変更内容を入力", grants: { once: "今回のみ", always: "常に許可", deny: "拒否" }, orOwnWords: "または回答を入力", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "質問全体", answerInTerminal: "Ovis はこのダイアログを読み取ることができません。ターミナルで答えてください。", unreadable: "Ovis はこのダイアログを読み取ることができません。", ownWords: "自分の言葉で言いましょう", submit: "回答を送信", sendsAll: "これらの回答を送信しますか?", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "先ほどの質問は来ませんでした。ターミナルを見てください。",
  waitsForConnection: "接続がありません。 15分以内になくなり次第終了します。", answerUnclear: "入力されましたが、それが取得されたことを示すものは何もありません。ターミナルを見てください。",
  answerExpired: "15 分間接続がなかったため、この回答は削除されました。質問がまだある場合は、もう一度答えてください。", answerRefused: "答えられませんでした。何も入力されていませんでした。",
  messageWaits: "接続がありません。あるとすぐに出ます。", messageWaitsBriefly: "接続がありません。あるとすぐに出ます。 10 分後に試行を停止します。", messageExpired: "10 分間接続がなかったため、このメッセージは送信されませんでした。", messageHeld: "未送信 — 完了する前のメッセージ。", messageExpiredUnsure: "10分経っても返事なし。もう届いているかもしれません。ターミナルを見てください。", messageUnsure: "PCから応答がありません。もう届いているかもしれません。もう一度尋ねます。", messageUnclear: "入力されましたが、それが取得されたことを示すものは何もありません。ターミナルを見てください。", messageMissing: "会話に記録されていません。エージェントがエラーを出した場合はターミナルにあります。",
  mayI: { Bash: "このコマンドを実行しますか?", Read: "このファイルを読みますか?", Edit: "このファイルを変更しますか?", Write: "このファイルを書き込みますか?", NotebookEdit: "このノートを変更しますか?", WebFetch: "この Web ページを読みますか?", WebSearch: "これをウェブで検索しますか?" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "コリーがそれを聞いたかどうかはまだ誰も知りません。", unwritten: "会話には含まれていません。コリーはその前に終わったのかもしれません。",
  news: "他のペインからのニュース", yes: "はい", no: "いいえ", view: "表示", others: (n: number) => `${n} more`,
}
;

export const t = { ...all, ...ja };
