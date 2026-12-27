import { t as all } from "../words.ts";

/** The words of the terminal, fetched with it. */
;

const zh = {
  opensTerminal: "Opening the terminal…", comesBack: "连接已断开，正在重新连接…", heldTyped: "Typed while there was no connection, and not in the terminal yet:",
  unsureTyped: "This may or may not have been typed. Look at the terminal:", typeNow: "Type it now", drop: "Drop", notDrawn: "This terminal could not be drawn.", openAgain: "Open it again",
  asksSecret: "Not typed: the terminal asks for a password", notPut: "Not put in: another field is open by now", lookFirst: "Several lines: look them over, then send", insertLine: "Put in without Enter", oneLine: "Not put in: of several lines each would run", ended: "This terminal was closed.", exited: "The program in this terminal has ended.",
  taken: "Another app has this terminal open.", openHere: "在此打开", wantsCopy: "The program wants to copy to this device.", notCopied: "Not copied: the browser did not allow it", partCopied: "Only what shows is copied",
  cannotPaste: "Not pasted: the browser did not allow it", nothingCopied: "Nothing to paste: the clipboard is empty", noKey: "Ctrl、Alt 组合键请切换到英文键盘，或使用键栏的 ^C。", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "The file did not arrive",
  viewOf: (command: string) => `Opened for ${command}`, backToChat: "Back to chat",
  fitHere: "Make the terminal as large as this window", ownSize: "Give the terminal its own size back", forAll: "on the PC too", wraps: "按屏幕宽度换行", ownWidth: "按原始宽度显示", markStart: "Start of the mark",
  markEnd: "End of the mark", selectText: "选择文本", quote: "引用到消息", isQuoted: "已添加到消息草稿", noQuote: "Not quoted: the draft is a command", tooLong: "Too long to quote: shorten the message or the selection", selectHere: "像浏览器一样长按选择文本", findInTerminal: "在终端中查找", emptySearch: "清除搜索", previousPlace: "上一个匹配", nextPlace: "下一个匹配", notFoundNow: "稍后",
  inputLine: "输入框", typeLine: "Type a line…", password: "密码或 PIN", neverKept: "Never kept", terminalKeys: "终端按键", showKeyboard: "显示键盘", hideKeyboard: "隐藏键盘",
  arrowPad: "方向键面板", replies: "快捷回复", noReplies: "No quick replies yet.", sentBefore: "Sent before", nothingSent: "Nothing sent to this PC's terminals from here yet.", clearSent: "Clear", paste: "粘贴",
  enterKey: "Enter", clearLine: "Clear the line", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "复制消息",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "退格键", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };
