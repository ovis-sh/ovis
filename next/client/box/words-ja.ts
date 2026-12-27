import { t as all } from "../words.ts";

/** Of all of it a little more, so that a part is not said to be all. */
const megabytes = (bytes: number, round: (n: number) => number): string => `${round(bytes / 2 ** 20 * 10) / 10} MB`;

/** The words of the boxes: files, what changed, a page of the PC, fetched with it. */
;

const ja = {
  marks: { new: "新しいファイル", changed: "最後のコミット以降に変更あり" },
  show: "表示", files: "ファイル", changesTab: "変更", documents: "ドキュメント", documentsOnly: "文書のみ", noDocuments: "このフォルダーに Markdown ファイルはありません。", firstDocuments: (n: number) => `Only the first ${n} documents were looked at. The others are found from a folder further down.`, homeFolder: "ホームフォルダー", readAgain: "一覧をもう一度読み込む", openFiles: "ファイルを開く", closeFile: (name: string) => `Close ${name}`,
  compare: "比較", staged: "ステージ済み", commits: "コミット", branch: "ブランチ", fromCommit: "比較元のコミット", toCommit: "比較先のコミット", nameCommit: "開始するコミットを指定してから［比較］を押してください。", noBranch: "ブランチなし", hideTests: "テストファイルを隠す", showTests: "テストファイルを表示", noTests: "この中にテストファイルはありません", testsHidden: (n: number) => `${n} test ${n === 1 ? "file" : "ファイル"} hidden`, onlyTests: "変更されたのはテストファイルのみです。",
  foldAll: "すべてのフォルダーを閉じる", unfoldAll: "すべてのフォルダーを開く", oneColumn: "上下に並べる", twoColumns: "左右に並べる", noRoom: "左右に並べるにはボックスを広げてください", findInLines: "この行から検索", previous: "前の一致", nextMatch: "次の一致", closeSearch: "検索を閉じる", noMatch: "一致なし", matchOf: (n: number, all: number) => `${n} of ${all}`, copyPatch: "パッチをコピー", emptyFile: "このファイルは空です。",
  findFile: "名前でファイルを検索", newFile: "新しいファイル", newFolder: "新しいフォルダー", make: "作成", nameOfNew: "名前、またはフォルダー/名前", showHidden: "隠しファイルを表示", hideHidden: "隠しファイルを非表示", onlyHidden: "隠しファイルのみ",
  notMade: "作成できませんでした。", noneNamed: "一致するファイルはありません。", severalNamed: (name: string, isFolder: boolean) => `Several ${isFolder ? "folders" : "ファイル"} are named ${name}:`, moreNamed: "ほかにもあります。", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "空",
  openFile: (name: string) => `Open ${name}`, notCommitted: "作業ツリー", comparedWith: (main: string) => `Compared with ${main}`, viewed: "表示済み", viewedFile: (name: string) => `Viewed: ${name}`, seenOf: (n: number, all: number) => `${n} of ${all} viewed`, nothingChanged: "変更はありません。", reading: "読み取り", source: "ソース", noWrap: "行を折り返さない",
  page: "ページ", scriptsOff: "このページのスクリプトはオフです。", scriptsSend: "While they run, this page can send out what is in it and in files of its folder.", runScripts: "スクリプトを実行", tookKeyboard: "このページがキーボード入力を奪ったため、スクリプトを再びオフにしました。",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "A picture on this page is too large to be shown.", pageNotShown: "This page cannot be shown.",
  copyPath: "パスをコピー", download: "ダウンロード", openAlone: "Open in a tab of its own", notShown: "Ovis cannot show this file.", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "ダウンロードに保存しました。", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "ファイルをダウンロードするには Ovis アプリを更新してください。", failed: "Could not save the file." },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "メモする行を選んでください。",
  pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "メモを追加", note: "メモ", aboutThisLine: "この行についてエージェントに伝えることは?", addToMessage: "次のメッセージに追加",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "この端末にメモを保存できませんでした。", pin: "Keep it here", unpin: "Do not keep it here",
  widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.",
  notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "保存", saving: "保存中…",
  notSaved: "未保存", dropEdit: "Drop what you changed?", changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "自分のもの", onThePc: "PC 上のもの",
  fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "編集を続ける", helper: "ヘルパー",
  folderAbove: "上のフォルダー", andMore: "ほかにもあります。",
  noFile: {
    connection: "接続なし。", failed: "読み取れませんでした。", not_found: "そのファイルはありません。", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", older: "The Ovis on this PC is too old to compare these. Update it there first.", no_commit: "This repository has no such commit.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.", drive_only: "Only a device that is signed in may do this.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };
