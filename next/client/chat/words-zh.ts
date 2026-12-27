import { t as all } from "../words.ts";

/** The words of the chat and its composer, fetched with it. */
;

const zh = {
  typeNumber: (range: string) => `输入 ${range} 以选择...`, typeNumberOrWords: (range: string) => `输入 ${range} 或您自己的回复...`, typeNumbers: "输入所选编号，例如 1 3", typeAnswer: "输入你的回复…",
  answerAbove: "答案在上面的卡片上", allowsNothing: "未发送：此处输入的任何内容都不允许任何内容。回答在上面的卡片上。", asMessage: "作为消息发送",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "查看终端", findInChat: "搜索对话", empty: "还没说什么。", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "显示较早的消息", between: "中间的消息被省略。显示更多",
  chatFailed: "无法读取对话内容。", fromScreen: "没有找到这次谈话的记录。这是终端的文本。", newBelow: "下面是新的", toMine: "到我上面留言", toMyLast: "致我的最后一条消息", isLate: "聊天内容在后面", workingNow: "工作中…", compactsNow: "压缩对话...", noPc: "无法连接到电脑。正在重新连接...",
  did: { edit: "已编辑", write: "已写入", read: "读取", search: "Searched", command: "已运行", plan: "更新了计划", ask: "问你了", helper: "交给帮手" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "运行中", plan: "更新计划", ask: "问你", helper: "一个帮手在工作" }, /** Of a step that waits for a yes. */ waits: { edit: "编辑", write: "Write", read: "读取", search: "搜索", command: "Command", plan: "计划", ask: "问题", helper: "Helper" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "文件"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} 次搜索`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} 次网络查找`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} 个命令`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} 个助手`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} 个其他工具` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `总共 ${time}` : `（总共${time}）`, worked: "已工作", workedFor: (time: string) => `工作${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} 个文件已更改`, failedTool: "失败",
  nothingMore: "没有更多了。", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "来自另一个会话的消息", taskEnded: "后台任务已结束",
  noReport: "该任务没有返回结果.", endedAs: { failed: "失败", cancelled: "已取消" }, newerEntry: "此版本的 Ovis 无法显示此条目。查看终端。", stoppedHere: "已停止", cutHere: "答案在这里被切断：它的程序结束了，或者PC的磁盘已满。", compacted: "对话已压缩", showSummary: "显示摘要", hideSummary: "隐藏摘要",
  requestFailed: "请求失败", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} 个请求失败，然后重试`, chartOpens: "打开文件", limit: "达到使用限制", messageTo: (name: string) => `消息${name}...`, removeFile: (name: string) => `删除${name}`, image: (n: number) => `Image ${n}`, goesOnceRead: "一旦读取其文件就进入", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "改为粘贴文本",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "关闭列表", commandList: "命令", fileList: "文件", noCommand: "没有匹配的命令。继续输入，或换个词。", signsLeft: (n: number) => `还剩 ${n} 个字符`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, stop: "停止", stopping: "正在停止…", stopUnclear: "它可能仍在工作。查看终端。", notStopped: "未停止：无法访问 PC。",
  sent: "已发送", sending: "正在发送…", waitsForOne: "等待前面的那个", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} 条消息等待轮到`, notRead: (agent: string, n: number) => n === 1 ? `${agent} 尚未阅读此内容` : `${agent} 尚未读取 ${n} 条消息`, clearAndSend: "清除并发送", opensThere: "它在终端继续进行。", answersThere: "它的答案在终端中。",
  why: {
    question: "未发送：有问题等待答复。", draft: "未发送：某人的话位于终端的输入行中。", no_input: "未发送：终端显示另一个视图。",
    no_agent: "未发送：此处没有代理运行。", conversation: "未发送：终端继续另一个对话。", working: "未完成：代理起作用。休息时再试一次。", failed: "未发送。",
    not_installed: "未发送：Collie 可与 Claude Code 配合使用，但该 PC 上不存在该代码。安装它，然后再次发送。", signed_out: "未发送：没有人在此电脑上登录 Claude Code。在终端中运行“claude auth login”，然后再次发送。",
    linked: "未发送：Collie 在开始时读取的文件（如 ovis-collie 文件夹中的 MEMORY.md）是链接或其他人的。将普通文件放在原来的位置，然后再次发送。",
  },
  asksCollie: "柯利能为您做什么？", collieMay: "柯利牧羊犬阅读时不会询问，并且会先询问您。你要求柯利记住的内容在新的对话中仍然是已知的（/clear）。", stopUnheard: "柯利可能还在工作，还没有听说过这个消息。",
  modelAndEffort: "模型和推理", changeModel: "更改模型", chooseModel: "选择模型", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "正在更改模型…", effort: "正在更改推理级别…" }, model: "模型", reasoning: "推理", searchModels: "搜索模型", clearSearch: "清除模型搜索", allModels: "所有模型",
  favorites: "收藏", filterModels: "筛选模型", noFavorites: "点击模型旁的星号即可在这里查看。", star: (name: string) => `将 ${name} 添加到收藏夹`, unstar: (name: string) => `从收藏夹中删除 ${name}`,
  showLess: "收起", allLines: (n: number) => `显示所有 ${n} 行`, wholeMessage: "显示完整消息", failedOnes: (n: number) => `${n} 失败`, messagesGot: (n: number) => n === 1 ? "1 message received" : `收到 ${n} 条消息`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} 个后台任务已结束`,
  thinking: "正在思考", told: { note: "备注", tip: "提示", important: "重要", warning: "警告", caution: "注意" }, usual: "默认",
  keepsModel: (agent: string) => `${agent} 也可能会将您选择的内容保留为新会话的默认值。`, readingModels: "阅读模型...", modelsUnread: "无法读取代理的模型。",
  changeUnclear: "代理人尚未确认这一变化。检查其终端。",
  notChanged: {
    question: "不变：有问题等待答案。", draft: "没有改变：某人的话出现在终端的输入行中。", no_input: "未更改：终端显示另一个视图。",
    no_agent: "未更改：此处没有代理运行。", conversation: "没有改变：终端继续进行另一个对话。", working: "没有改变：代理有效。休息时再试一次。", failed: "没有改变。",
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
