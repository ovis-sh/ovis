import { t as all } from "./words.ts";

/** The words of a web page in the browser of a PC, fetched with it. */
;

const zh = {
  address: "地址", addressSuch: "example.com 或 localhost:5173", pageBack: "上一页", pageForward: "下一页", anAgent: "代理",
  uses: (agent: string) => `${agent} is using it`, used: (agent: string) => `${agent} was using it`, takeOver: "接管",
  youHave: "你有这个页面", cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "回馈", handDone: "完成",
  youOpened: "您打开了这个页面", handTo: (agent: string) => `Hand it to ${agent}`,
  nobodyUses: "现在没人用了", goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, useIt: "使用", closePage: "关闭页面",
  closeWindow: "关闭窗口", backToPage: "页面打开了这个窗口。关闭它会回到那里",
  terminalClosed: "打开它的终端已关闭",
  noPage: "此处尚未打开网页", opensOn: (pc: string) => `Type an address above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "该页面已关闭。", onlyWatches: "该设备只能观看，不显示页面。",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "连接已断开，正在重新连接…",
  failed: {
    browser: "那里没有启动浏览器。检查该电脑上是否安装了 Chrome、Edge 或 Brave。", full: "该电脑打开了尽可能多的页面。先关闭一个。", address: "这不是网页地址。其中之一是 example.com。",
    gone: "该页面已关闭。", stuck: "该页面没有应答，因此刚才没有向其发送任何内容。", failed: "那没有用。再试一次。",
  },
}
;

export const t = { ...all, ...zh };
