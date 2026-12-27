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
  page: "ページ", scriptsOff: "このページのスクリプトはオフです。", scriptsSend: "実行中に、このページはそのページ内とそのフォルダー内のファイルにあるものを送信できます。", runScripts: "スクリプトを実行", tookKeyboard: "このページがキーボード入力を奪ったため、スクリプトを再びオフにしました。",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "このページの画像は大きすぎて表示できません。", pageNotShown: "このページは表示できません。",
  copyPath: "パスをコピー", download: "ダウンロード", openAlone: "独自のタブで開く", notShown: "Ovis はこのファイルを表示できません。", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "ダウンロードに保存しました。", again: "ファイルはここにあります。もう一度「ダウンロード」を押します。", too_large: "サイズが大きすぎるため、携帯電話に保存できません。 PCにダウンロードしてください。", update: "ファイルをダウンロードするには Ovis アプリを更新してください。", failed: "ファイルを保存できませんでした。" },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "メモする行を選んでください。",
  pickByKeys: "矢印キーで 1 つを選択し、Enter で書き込みます。", addNote: "メモを追加", note: "メモ", aboutThisLine: "この行についてエージェントに伝えることは?", addToMessage: "次のメッセージに追加",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "この端末にメモを保存できませんでした。", pin: "ここに保管してください", unpin: "ここに保管しないでください",
  widthOfBoxes: "ボックスの幅。ドラッグするか、ダブルクリックして元に戻します", reload: "再度ロードする", whichPage: "このPC上のアドレス", onlyLocalPages: "ここでは、この PC がサービスを提供するページ (localhost:5173 など) のみが開きます。",
  notFramed: "このページは http 経由で送信されますが、https 経由で送信された Ovis 内ではブラウザーには表示されません。", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "保存", saving: "保存中…",
  notSaved: "未保存", dropEdit: "変更したものを削除しますか?", changedMeanwhile: "この間に、このファイルは PC 上で変更されました。どっちが残るかな？", yours: "自分のもの", onThePc: "PC 上のもの",
  fromLine: (n: number) => `from line ${n}`, putMine: "私のものはその上に保存してください", takeTheirs: "PCを奪って、私のものを捨ててください", goOnEditing: "編集を続ける", helper: "ヘルパー",
  folderAbove: "上のフォルダー", andMore: "ほかにもあります。",
  noFile: {
    connection: "接続なし。", failed: "読み取れませんでした。", not_found: "そのファイルはありません。", secret: "Ovis は、キー、パスワード、および自身の記録を公開しません。", too_large: "このテキストは長すぎるため、ここでは表示できません。",
    not_allowed: "PCはそれを許可しません。", exists: "この名前に似たものはすでに存在します。", invalid: "これはファイルやフォルダーの名前ではありません。", linked: "このファイルにはディスク上に 2 番目の名前があるため、Ovis はファイルを開きません。", older: "この PC の Ovis は、これらを比較するには古すぎます。まずそこで更新してください。", no_commit: "このリポジトリにはそのようなコミットはありません。", no_file: "これは普通のファイルではありません。", moved: "ファイルはたった今置き換えられました。もう一度やり直してください。",
    outside: "編集できるのは本端末のフォルダ以下のファイルのみです。", no_repository: "このフォルダーは Git リポジトリにありません。", not_trusted: "このフォルダーは別のユーザーに属しているため、Git はこのフォルダーを信頼しません。", no_base: "このリポジトリには比較するメイン ブランチがありません。", too_slow: "Git は時間内に応答しませんでした。", read_only: "このデバイスは視聴のみ可能です。", drive_only: "サインインしているデバイスのみがこれを行うことができます。",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };
