import { t as all } from "./words.ts";

/** The words of a question's card and of the note on top, fetched with them. */
;


const ja = {
  recommended: "おすすめ", planReady: "コーディングを始めますか？", mendPlan: "変更内容を入力", grants: { once: "今回のみ", always: "常に許可", deny: "拒否" }, orOwnWords: "または回答を入力", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "質問全体", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", unreadable: "Ovis cannot read this dialog.", ownWords: "Say it in your own words", submit: "回答を送信", sendsAll: "Send these answers?", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "The question before did not come. Look at the terminal.",
  waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.",
  messageWaits: "No connection. Goes out as soon as there is one.", messageWaitsBriefly: "No connection. Goes out as soon as there is one. Stops trying after 10 minutes.", messageExpired: "No connection for 10 minutes, so this message was not sent.", messageHeld: "Not sent — the message before it did not finish.", messageExpiredUnsure: "No answer for 10 minutes. It may have arrived already. Look at the terminal.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.", messageMissing: "会話に記録されていません。エージェントがエラーを出した場合はターミナルにあります。",
  mayI: { Bash: "Run this command?", Read: "Read this file?", Edit: "Change this file?", Write: "Write this file?", NotebookEdit: "Change this notebook?", WebFetch: "Read this web page?", WebSearch: "Search the web for this?" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "Nobody knows yet whether Collie heard it.", unwritten: "Not in the conversation: Collie may have ended before that.",
  news: "News from other panes", yes: "はい", no: "いいえ", view: "表示", others: (n: number) => `${n} more`,
}
;

export const t = { ...all, ...ja };
