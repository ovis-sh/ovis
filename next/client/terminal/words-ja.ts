import { t as all } from "../words.ts";

/** The words of the terminal, fetched with it. */
;

const ja = {
  opensTerminal: "ターミナルを開いて…", comesBack: "接続が切れました。再接続しています…", heldTyped: "接続がなく、まだターミナルにない状態で次のように入力しました。",
  unsureTyped: "これは入力された場合もあれば、入力されていない場合もあります。ターミナルを見てください:", typeNow: "今すぐ入力してください", drop: "Drop", notDrawn: "この端子は描画できませんでした。", openAgain: "もう一度開いてください",
  asksSecret: "入力されていません: 端末はパスワードを要求します", notPut: "未入力: すでに別のフィールドが開いています", lookFirst: "数行: 内容を確認してから送信します", insertLine: "Enterせずに入力してください", oneLine: "入れないでください: それぞれが数行実行されます", ended: "このターミナルは閉鎖されました。", exited: "この端末のプログラムは終了しました。",
  taken: "別のアプリがこのターミナルを開いています。", openHere: "ここで開く", wantsCopy: "プログラムはこのデバイスにコピーしようとしています。", notCopied: "コピーされませんでした: ブラウザーが許可しませんでした", partCopied: "表示されているものだけがコピーされます",
  cannotPaste: "貼り付けられませんでした: ブラウザが許可しませんでした", nothingCopied: "貼り付けるものがありません: クリップボードが空です", noKey: "Ctrl・Alt の組み合わせは英語キーボードに切り替えるか、キーバーの ^C を使ってください。", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "ファイルが届きませんでした",
  viewOf: (command: string) => `${command} でオープンしました`, backToChat: "チャットに戻る",
  fitHere: "ターミナルをこのウィンドウと同じ大きさにする", ownSize: "端末に独自のサイズを戻す", forAll: "PCでも", wraps: "画面の幅で折り返す", ownWidth: "元の幅で表示", markStart: "マークの始まり",
  markEnd: "マークの終わり", selectText: "テキストを選択", quote: "メッセージに引用", isQuoted: "メッセージの下書きに追加しました", noQuote: "引用なし: 草案は命令です", tooLong: "引用するには長すぎます: メッセージまたは選択範囲を短くしてください", selectHere: "ブラウザのように長押しして選択", findInTerminal: "ターミナル内を検索", emptySearch: "検索語を消去", previousPlace: "前の一致", nextPlace: "次の一致", notFoundNow: "後で",
  inputLine: "入力欄", typeLine: "行を入力してください…", password: "パスワードまたは PIN", neverKept: "決して保管されていない", terminalKeys: "ターミナルキー", showKeyboard: "キーボードを表示", hideKeyboard: "キーボードを非表示",
  arrowPad: "方向パッド", replies: "クイック返信", noReplies: "クイック返信はまだありません。", sentBefore: "前に送信されました", nothingSent: "ここからこの PC の端末にはまだ何も送信されていません。", clearSent: "Clear", paste: "貼り付け",
  enterKey: "Enter", clearLine: "ラインをクリアする", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}、ロックされています`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "メッセージをコピー",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "バックスペース", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };
