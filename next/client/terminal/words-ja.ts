import { t as all } from "../words.ts";

/** The words of the terminal, fetched with it. */
;

const ja = {
  opensTerminal: "Opening the terminal…", comesBack: "接続が切れました。再接続しています…", heldTyped: "Typed while there was no connection, and not in the terminal yet:",
  unsureTyped: "This may or may not have been typed. Look at the terminal:", typeNow: "Type it now", drop: "Drop", notDrawn: "This terminal could not be drawn.", openAgain: "Open it again",
  asksSecret: "Not typed: the terminal asks for a password", notPut: "Not put in: another field is open by now", lookFirst: "Several lines: look them over, then send", insertLine: "Put in without Enter", oneLine: "Not put in: of several lines each would run", ended: "This terminal was closed.", exited: "The program in this terminal has ended.",
  taken: "Another app has this terminal open.", openHere: "ここで開く", wantsCopy: "The program wants to copy to this device.", notCopied: "Not copied: the browser did not allow it", partCopied: "Only what shows is copied",
  cannotPaste: "Not pasted: the browser did not allow it", nothingCopied: "Nothing to paste: the clipboard is empty", noKey: "Ctrl・Alt の組み合わせは英語キーボードに切り替えるか、キーバーの ^C を使ってください。", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "The file did not arrive",
  viewOf: (command: string) => `Opened for ${command}`, backToChat: "Back to chat",
  fitHere: "Make the terminal as large as this window", ownSize: "Give the terminal its own size back", forAll: "on the PC too", wraps: "画面の幅で折り返す", ownWidth: "元の幅で表示", markStart: "Start of the mark",
  markEnd: "End of the mark", selectText: "テキストを選択", quote: "メッセージに引用", isQuoted: "メッセージの下書きに追加しました", noQuote: "Not quoted: the draft is a command", tooLong: "Too long to quote: shorten the message or the selection", selectHere: "ブラウザのように長押しして選択", findInTerminal: "ターミナル内を検索", emptySearch: "検索語を消去", previousPlace: "前の一致", nextPlace: "次の一致", notFoundNow: "後で",
  inputLine: "入力欄", typeLine: "Type a line…", password: "パスワードまたは PIN", neverKept: "Never kept", terminalKeys: "ターミナルキー", showKeyboard: "キーボードを表示", hideKeyboard: "キーボードを非表示",
  arrowPad: "方向パッド", replies: "クイック返信", noReplies: "No quick replies yet.", sentBefore: "Sent before", nothingSent: "Nothing sent to this PC's terminals from here yet.", clearSent: "Clear", paste: "貼り付け",
  enterKey: "Enter", clearLine: "Clear the line", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "メッセージをコピー",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "バックスペース", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };
