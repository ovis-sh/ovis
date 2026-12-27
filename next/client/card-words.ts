import { language, t as all } from "./words.ts";

/** The words of a question's card and of the note on top, fetched with them. */
const en = {
  recommended: "Recommended", planReady: "Ready to code?", mendPlan: "Say what to change", grants: { once: "This time only", always: "Keep allowing", deny: "Deny" }, orOwnWords: "Or type your own answer", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "Whole question", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", unreadable: "Ovis cannot read this dialog.", ownWords: "Say it in your own words", submit: "Send answer", sendsAll: "Send these answers?", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "The question before did not come. Look at the terminal.",
  waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.",
  messageWaits: "No connection. Goes out as soon as there is one.", messageWaitsBriefly: "No connection. Goes out as soon as there is one. Stops trying after 10 minutes.", messageExpired: "No connection for 10 minutes, so this message was not sent.", messageHeld: "Not sent — the message before it did not finish.", messageExpiredUnsure: "No answer for 10 minutes. It may have arrived already. Look at the terminal.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.", messageMissing: "Not in the conversation. If the agent showed an error, it is in the terminal.",
  mayI: { Bash: "Run this command?", Read: "Read this file?", Edit: "Change this file?", Write: "Write this file?", NotebookEdit: "Change this notebook?", WebFetch: "Read this web page?", WebSearch: "Search the web for this?" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "Nobody knows yet whether Collie heard it.", unwritten: "Not in the conversation: Collie may have ended before that.",
  news: "News from other panes", yes: "Yes", no: "No", view: "View", others: (n: number) => `${n} more`,
};


const ja = {
  recommended: "おすすめ", planReady: "コーディングを始めますか？", mendPlan: "変更内容を入力", grants: { once: "今回のみ", always: "常に許可", deny: "拒否" }, orOwnWords: "または回答を入力", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "質問全体", answerInTerminal: "Ovis はこのダイアログを読み取ることができません。ターミナルで答えてください。", unreadable: "Ovis はこのダイアログを読み取ることができません。", ownWords: "自分の言葉で言いましょう", submit: "回答を送信", sendsAll: "これらの回答を送信しますか?", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "先ほどの質問は来ませんでした。ターミナルを見てください。",
  waitsForConnection: "接続がありません。 15分以内になくなり次第終了します。", answerUnclear: "入力されましたが、それが取得されたことを示すものは何もありません。ターミナルを見てください。",
  answerExpired: "15 分間接続がなかったため、この回答は削除されました。質問がまだある場合は、もう一度答えてください。", answerRefused: "答えられませんでした。何も入力されていませんでした。",
  messageWaits: "接続がありません。あるとすぐに出ます。", messageWaitsBriefly: "接続がありません。あるとすぐに出ます。 10 分後に試行を停止します。", messageExpired: "10 分間接続がなかったため、このメッセージは送信されませんでした。", messageHeld: "未送信 — 完了する前のメッセージ。", messageExpiredUnsure: "10分経っても返事なし。もう届いているかもしれません。ターミナルを見てください。", messageUnsure: "PCから応答がありません。もう届いているかもしれません。もう一度尋ねます。", messageUnclear: "入力されましたが、それが取得されたことを示すものは何もありません。ターミナルを見てください。", messageMissing: "会話に記録されていません。エージェントがエラーを出した場合はターミナルにあります。",
  mayI: { Bash: "このコマンドを実行しますか?", Read: "このファイルを読みますか?", Edit: "このファイルを変更しますか?", Write: "このファイルを書き込みますか?", NotebookEdit: "このノートを変更しますか?", WebFetch: "この Web ページを読みますか?", WebSearch: "これをウェブで検索しますか?" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "コリーがそれを聞いたかどうかはまだ誰も知りません。", unwritten: "会話には含まれていません。コリーはその前に終わったのかもしれません。",
  news: "他のペインからのニュース", yes: "はい", no: "いいえ", view: "表示", others: (n: number) => `${n} more`,
};

const zh = {
  recommended: "推荐", planReady: "准备开始编程？", mendPlan: "说明要修改的内容", grants: { once: "仅此一次", always: "始终允许", deny: "拒绝" }, orOwnWords: "或输入自定义回答", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "完整问题", answerInTerminal: "Ovis 无法读取此对话框。在终端中回答。", unreadable: "Ovis 无法读取此对话框。", ownWords: "用你自己的话来说", submit: "发送回答", sendsAll: "发送这些答案？", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "之前的问题没有来。查看终端。",
  waitsForConnection: "没有连接。一有就出去，15分钟之内。", answerUnclear: "已输入，但没有任何迹象表明它已被占用。查看终端。",
  answerExpired: "15分钟没有连接，所以这个答案被放弃了。如果问题仍然存在，请再次回答。", answerRefused: "没有回答。没有输入任何内容。",
  messageWaits: "没有连接。一有就出去。", messageWaitsBriefly: "没有连接。一有就出去。 10 分钟后停止尝试。", messageExpired: "10 分钟没有连接，因此该消息未发送。", messageHeld: "未发送 — 之前的消息未完成。", messageExpiredUnsure: "10分钟内无人应答。它可能已经到了。查看终端。", messageUnsure: "PC 端没有应答。它可能已经到了。又问。", messageUnclear: "已输入，但没有任何迹象表明它已被占用。查看终端。", messageMissing: "未记录在对话中。如果智能体显示了错误，它在终端里。",
  mayI: { Bash: "运行这个命令？", Read: "读这个文件吗？", Edit: "更改此文件？", Write: "写这个文件？", NotebookEdit: "换这个笔记本？", WebFetch: "阅读此网页？", WebSearch: "在网上搜索这个？" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "没人知道科利是否听到了。", unwritten: "不在对话中：柯利犬可能在那之前就结束了。",
  news: "来自其他窗格的新闻", yes: "是", no: "否", view: "查看", others: (n: number) => `${n} more`,
};

const ko: typeof en = {
  recommended: "추천", planReady: "코딩을 시작할까요?", mendPlan: "고칠 점을 적어 주세요", grants: { once: "이번만", always: "계속 허용", deny: "거부" }, orOwnWords: "또는 직접 답변 입력", inPlaceOf: (words) => `지금 답 “${words}” 대신`,
  wholeQuestion: "질문 전체", answerInTerminal: "Ovis가 읽지 못하는 질문이에요. 터미널에서 답하세요.", unreadable: "Ovis가 읽지 못하는 질문이에요.", ownWords: "직접 써서 답하기", submit: "답 보내기", sendsAll: "이 답들을 보낼까요?", endsAt: (time) => `답하지 않으면 ${time}에 저절로 거절돼요.`, notBack: "앞 질문으로 돌아가지 못했어요. 터미널을 보세요.",
  waitsForConnection: "연결이 없어요. 15분 안에 연결되면 보내요.", answerUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  answerExpired: "15분 동안 연결이 없어 이 답을 버렸어요. 질문이 아직 있으면 다시 답하세요.", answerRefused: "답하지 못했어요. 아무것도 입력하지 않았어요.",
  messageWaits: "연결이 없어요. 연결되면 바로 보내요.", messageWaitsBriefly: "연결이 없어요. 연결되면 바로 보내요. 10분이 지나면 보내지 않아요.", messageExpired: "10분 동안 연결이 없어 이 메시지를 보내지 않았어요.", messageHeld: "앞 메시지가 끝나지 않아 이 메시지는 보내지 않았어요.", messageExpiredUnsure: "10분 동안 답이 없어요. 이미 도착했을 수도 있어요. 터미널을 보세요.", messageUnsure: "PC의 답이 없어요. 이미 도착했을 수도 있어요. 다시 물어보는 중이에요.", messageUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.", messageMissing: "대화에 기록되지 않았어요. 에이전트가 오류를 보였다면 터미널에 있어요.",
  mayI: { Bash: "이 명령을 실행할까요?", Read: "이 파일을 읽을까요?", Edit: "이 파일을 고칠까요?", Write: "이 파일을 쓸까요?", NotebookEdit: "이 노트북을 고칠까요?", WebFetch: "이 웹 페이지를 읽을까요?", WebSearch: "웹에서 이것을 찾을까요?" }, mayUse: (tool) => `${tool} 도구를 쓸까요?`, unheard: "콜리가 들었는지 아직 알 수 없어요.", unwritten: "대화에 기록되지 않았어요. 콜리가 듣기 전에 꺼졌을 수 있어요.",
  news: "다른 패널의 소식", yes: "예", no: "아니요", view: "보기", others: (n) => `외 ${n}개`,
};

export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
