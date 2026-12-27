import { t as all } from "./words.ts";

/** The words of a question's card and of the note on top, fetched with them. */
;


const zh = {
  recommended: "推荐", planReady: "准备开始编程？", mendPlan: "说明要修改的内容", grants: { once: "仅此一次", always: "始终允许", deny: "拒绝" }, orOwnWords: "或输入自定义回答", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "完整问题", answerInTerminal: "Ovis 无法读取此对话框。在终端中回答。", unreadable: "Ovis 无法读取此对话框。", ownWords: "用你自己的话来说", submit: "发送回答", sendsAll: "发送这些答案？", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, notBack: "之前的问题没有来。查看终端。",
  waitsForConnection: "没有连接。一有就出去，15分钟之内。", answerUnclear: "已输入，但没有任何迹象表明它已被占用。查看终端。",
  answerExpired: "15分钟没有连接，所以这个答案被放弃了。如果问题仍然存在，请再次回答。", answerRefused: "没有回答。没有输入任何内容。",
  messageWaits: "没有连接。一有就出去。", messageWaitsBriefly: "没有连接。一有就出去。 10 分钟后停止尝试。", messageExpired: "10 分钟没有连接，因此该消息未发送。", messageHeld: "未发送 — 之前的消息未完成。", messageExpiredUnsure: "10分钟内无人应答。它可能已经到了。查看终端。", messageUnsure: "PC 端没有应答。它可能已经到了。又问。", messageUnclear: "已输入，但没有任何迹象表明它已被占用。查看终端。", messageMissing: "未记录在对话中。如果智能体显示了错误，它在终端里。",
  mayI: { Bash: "运行这个命令？", Read: "读这个文件吗？", Edit: "更改此文件？", Write: "写这个文件？", NotebookEdit: "换这个笔记本？", WebFetch: "阅读此网页？", WebSearch: "在网上搜索这个？" } as Readonly<Record<string, string>>, mayUse: (tool: string) => `Use ${tool}?`, unheard: "没人知道科利是否听到了。", unwritten: "不在对话中：柯利犬可能在那之前就结束了。",
  news: "来自其他窗格的新闻", yes: "是", no: "否", view: "查看", others: (n: number) => `${n} more`,
}
;

export const t = { ...all, ...zh };
