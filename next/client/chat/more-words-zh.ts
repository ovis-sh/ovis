
/** The words of what is fetched after the first picture. */
;

const zh = {
  selection: "所选文本", quote: "引用", quoteIt: "引用到消息中", tooLong: "太长，无法引用：请缩短消息或所选内容。", noQuote: "命令不带引号。",
  comment: "备注", commentOn: "评论回复", addComment: "添加评论", cancel: "取消", save: "保存", notKept: "该浏览器无法保留评论。",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "旁支问题", openSide: (question: string) => `Open side question: ${question}`, asking: "正在询问代理…", retold: "通过摘要提问", retoldWhy: "该代理无法复制其对话，因此需要一位知道此对话如何结束的新代理。",
  addToMessage: "添加到消息", fold: "折叠", close: "关闭", moreActs: "更多操作", followUp: "继续追问…", sendFollowUp: "发送追问", sideTooLong: "旁支对话超出输入框上限，未插入.",
  noSideFiles: "附带问题不能携带文件。", noSide: "请在 /btw 后写下问题。", longSide: "附带问题太长：最多 4,000 个字符。",
  asideFailed: { unsupported: "此代理不支持旁支问题。", no_conversation: "还没有可询问的已保存对话。", conversation: "特工现在正在进行另一场谈话。用 /btw 再次询问。", unsure: "不确定代理现在正在进行哪个对话。稍后再试一次。", busy: "同时提出的旁支问题太多。请稍后再试。", too_slow: "未能及时得到回答。", failed: "代理人无法回答。", offline: "无法连接到这台电脑。" },
  copyMarkdown: "复制为 Markdown", copyPlain: "复制为纯文本", plain: "纯文本", copyMessage: "复制消息", copyTable: "复制为 Markdown", copyCsv: "复制为 CSV", notCopied: "无法复制。请选中文本并手动复制。", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "图片", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "图表", enlarge: "放大图表", larger: "放大", smaller: "缩小", fit: "适应屏幕", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "Artifact", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "计划", behind: "后台任务", planAndBehind: "计划和后台任务", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "当前没有正在运行的任务", ended: (n: number) => `${n} recently ended`, states: { runs: "运行中", now: "运行中", open: "等待中", done: "完成", failed: "失败", cancelled: "已取消", lost: "已丢失", unknown: "状态未知" },
  goLater: "它们会随下一条消息发送，而不是这一条", goFirst: "它们会以引用形式放在下一条消息的开头", removeComments: "删除所有评论", removeComment: "删除评论",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "进行中：", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "搜索对话", findPlaceholder: "搜索消息和回答…", findsWhat: "在你写的消息和回答中查找词语，包括更早的消息。", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "正在搜索更早的消息…", you: "你", tryAgain: "重试",
  searchedAll: "已搜索整个对话。", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "没有包含此内容的消息或回答。", searchFailed: "无法搜索对话。", conversationGone: "搜索期间对话已被替换。", noRecord: "此对话不会保存在 Ovis 可以读取的任何位置，因此无法对其进行搜索。",
  olderFind: "上一个匹配", newerFind: "下一个匹配", allFinds: "所有比赛", loadsEarlier: "正在加载更早的消息…", notThere: "此消息已不在对话中。", earlierFailed: "无法加载更早的消息。",
  openedPage: "打开了一个页面", usesBrowser: "使用浏览器", showInOld: "在老Ovis中展示", copyPicture: "复制图片", pictureCopied: "图片已复制。", pictureNotCopied: "无法复制该图像。", previousPicture: "上一张图片", nextPicture: "下一张图片", putAway: "关闭",
}
;

export const more = zh;
