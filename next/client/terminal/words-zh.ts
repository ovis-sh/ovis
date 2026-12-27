import { t as all } from "../words.ts";

/** The words of the terminal, fetched with it. */
;

const zh = {
  opensTerminal: "打开终端...", comesBack: "连接已断开，正在重新连接…", heldTyped: "在没有连接时输入，并且尚未在终端中输入：",
  unsureTyped: "这可能已经输入，也可能没有输入。查看终端：", typeNow: "现在输入", drop: "Drop", notDrawn: "无法绘制该终端。", openAgain: "再次打开",
  asksSecret: "未输入：终端要求输入密码", notPut: "未放入：另一个字段现已开放", lookFirst: "几行：查看它们，然后发送", insertLine: "无需回车即可输入", oneLine: "未放入：每行运行几行", ended: "该航站楼已关闭。", exited: "该终端中的程序已结束。",
  taken: "另一个应用程序已打开此终端。", openHere: "在此打开", wantsCopy: "该程序想要复制到该设备。", notCopied: "未复制：浏览器不允许", partCopied: "仅复制显示的内容",
  cannotPaste: "未粘贴：浏览器不允许", nothingCopied: "没有可粘贴的内容：剪贴板是空的", noKey: "Ctrl、Alt 组合键请切换到英文键盘，或使用键栏的 ^C。", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "文件未到达",
  viewOf: (command: string) => `Opened for ${command}`, backToChat: "返回聊天",
  fitHere: "使终端与此窗口一样大", ownSize: "让终端恢复原来的大小", forAll: "电脑上也有", wraps: "按屏幕宽度换行", ownWidth: "按原始宽度显示", markStart: "标记的开始",
  markEnd: "标记结束", selectText: "选择文本", quote: "引用到消息", isQuoted: "已添加到消息草稿", noQuote: "未引用：草案是命令", tooLong: "引用太长：缩短消息或选择内容", selectHere: "像浏览器一样长按选择文本", findInTerminal: "在终端中查找", emptySearch: "清除搜索", previousPlace: "上一个匹配", nextPlace: "下一个匹配", notFoundNow: "稍后",
  inputLine: "输入框", typeLine: "输入一行...", password: "密码或 PIN", neverKept: "从未保存过", terminalKeys: "终端按键", showKeyboard: "显示键盘", hideKeyboard: "隐藏键盘",
  arrowPad: "方向键面板", replies: "快捷回复", noReplies: "还没有快速回复。", sentBefore: "之前发送过", nothingSent: "尚未从此处向该 PC 的终端发送任何内容。", clearSent: "Clear", paste: "粘贴",
  enterKey: "Enter", clearLine: "清除线路", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "复制消息",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "退格键", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };
