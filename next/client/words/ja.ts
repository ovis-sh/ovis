import type { Words } from "../words.ts";
import type { Cuts } from "../../protocol/v1.ts";

export const words: Words = {
  connection: { connecting: "接続中…", live: "接続済み", lost: "接続なし", signed_out: "接続なし", off: "接続なし", update: "ここで見るには、そこで Ovis を更新してください", refused: "この PC はもう受け入れられません" }, tooOld: "そこの Ovis が古すぎます。先に更新してください。",
  host: "ホスト", ways: { address: "アドレス" } as Readonly<Record<string, string>>, updateOvis: "Ovis を更新", updatesOvis: "そこで Ovis を更新しています…",
  signIn: "先にこの PC にサインインしてください。", openOvis: "Ovis を開く",
  workspaces: "ワークスペース", worktreesOf: (name: string) => `${name} のワークツリー`, agentsOf: (name: string) => `${name} のエージェント`, agents: "エージェント", hideList: "ワークスペース一覧を非表示", showList: "ワークスペース一覧を表示", listWidth: "一覧の幅。ドラッグするか、ダブルクリックで元に戻します", agentsHeight: "エージェント欄の高さ。ドラッグするか、ダブルクリックで元に戻します", nothingOpen: "この PC では何も開いていません。",
  nothingFound: "見つかりません。", search: "検索", searchOvis: "Ovis を検索", clearSearch: "検索語を消去", settings: "設定", back: "戻る", backWaiting: (n: number) => `戻る（ほかに ${n} 件待機中）`,
  question: "質問", done: "完了", stopped: "エラーで停止", terminal: "ターミナル", chat: "チャット", notHandedOver: "未配信", unsent: "未送信",
  onlyWatches: "この端末は閲覧のみできます。", collie: "コリー",
  justNow: "たった今", ago: (time: string) => `${time} 前`,
  minutes: (n: number) => `${n}分`, hours: (n: number) => `${n}時間`, days: (n: number) => `${n}日`,
  working: "作業中", background: "バックグラウンド", pinned: "固定済み", groups: { blocked: "応答待ち", done: "完了", working: "作業中", unknown: "状態不明", idle: "準備完了" }, noGroup: "グループなし", helpersOf: (name: string) => `${name} のヘルパー`,
  pcs: "PC", pcsNow: (name: string) => `PC: ${name}`, addPc: "PC を追加", managePcs: "PC を管理", otherPcs: "アプリ内のほかの PC", sortAgents: "エージェントを並べ替え",
  muted: "通知ミュート中", planOf: (done: number, total: number) => `計画: ${total} 件中 ${done} 件完了`, detached: "分離した HEAD",
  orders: { state: "優先度", workspace: "ワークスペース別", waiting: "応答待ちを先頭", activity: "アクティビティ順", name: "名前" },
  gone: "このターミナルはもう開いていません。", pick: "左側でエージェントを選んでください。", noneOpen: "この PC では何も開いていません。", toLast: "最後に開いていたものを開く",
  more: "その他", chosen: "選択済み", nextWaiting: "次に待っているものを開く", toFace: { terminal: "ターミナルに切り替え", chat: "チャットに切り替え" }, copyLink: "リンクをコピー", openInOld: "以前の Ovis で開く", toEarlier: "以前の画面に戻る",
  pullRequests: "プルリクエスト", pulls: (n: number, state: string) => `${n} 件のプルリクエスト、先頭: ${state}`, pullState: { failing: "チェック失敗", changes: "変更を求められました", pending: "チェック中", open: "開く", draft: "ドラフト", other: "状態不明", merged: "マージ済み", closed: "閉じる" },
  needYou: (n: number) => n === 1 ? "1 件が応答を待っています" : `${n} 件が応答を待っています`,
  // an answer
  sending: "送信中…", answerGone: "遅すぎます。質問は消えていて、何も入力しませんでした。", dismiss: "閉じる",
  // the chat
  loading: "会話を読み込んでいます…", tryAgain: "もう一度試す",
  toEnd: "最新へ",
  seconds: (n: number) => `${n}秒`, needsYou: "応答待ち", atComputer: "コンピューターで行えます。", showIt: "表示", wrap: "行を折り返す",
  copy: "コピー", copied: "コピーしました",
  // the composer
  attach: "ファイルを添付", send: "送信",
  showMore: "さらに表示",
  edit: "編集", cancel: "キャンセル",
  alerts: "このデバイスの通知", alertsNow: (now: "on" | "page" | "here" | "off"): string => ({ on: "オン", page: "Ovis を開いている間", here: "アプリ内でオン", off: "オフ" })[now], alertsOn: "通知はオンです。", alertsOff: "通知はオフです。", alertsAgain: "もう一度押すと、アプリ内の通知もオフになります。", alertsBlocked: "このブラウザーは Ovis の通知を許可していません。", alertsFailed: "通知をオンにできませんでした。",
  // files and what changed
  files: "ファイル", changes: "変更されたファイル", opening: "開いています…", notLoaded: "Ovis のこの部分を読み込めませんでした。",
  what: { new: "新規", added: "追加", changed: "変更済み", renamed: "名前変更", deleted: "削除", conflict: "競合中" },
  copyAll: "すべてコピー",
  changedFiles: (n: number) => `変更されたファイル ${n}`,
  // new work
  newWork: "新しい作業", installAgent: "エージェントを入れる", connectPhone: "スマートフォンをつなぐ", newAgentTab: "エージェントで新しいタブ…", startedAndGone: "開始しましたが、ターミナルがありません。すぐ終了した可能性があります。",
  closeWorkspace: "ワークスペースを閉じる", closeWhat: (name: string, _what: "workspace" | "tab" | "pane") => `${name} を閉じますか？`,
  close: "閉じる",
  webPage: "ウェブページ",
  quickReplies: ["続行", "はい", "いいえ", "コミットしてプッシュ", "再試行"],
  // tabs and splits
  tab: (n: number) => `タブ ${n}`, newTab: "新しいタブ", moreTabs: (n: number) => `ほかのタブ ${n} 件`, renameTab: "タブの名前を変更", closeTab: "タブを閉じる", closePane: "ペインを閉じる", renamePane: "ペインの名前を変更", splitRight: "右に分割", splitDown: "下に分割", zoomPane: "ペインをズーム", unzoomPane: "ズームを解除", resizeSplit: "分割境界のサイズを変更",
  tabActions: (name: string) => `${name} の操作`, paneActions: (name: string) => `${name} のペイン操作`, notDone: "完了していません。", maybeDone: "PC から応答がありません。それでも完了している可能性があります。",
  losesUnsent: "まだ送信されていないものがあり、一緒に失われます。",
  cuts: {
    works: "エージェントが作業中です。閉じると、作業中の内容と実行中のコマンドがすべて終了します。", asks: "エージェントが回答を待っています。閉じると一緒に終了します。",
    unknown: "エージェントが何をしているか分かりません。閉じると実行中のコマンドも終了します。", goes_on: "エージェントが開始した処理がまだ実行中か、自動で続く予定です。閉じると終了します。",
    not_found_again: "この会話は以前の会話から見つからないため、閉じると続行できません。",
  } satisfies Record<Cuts, string>,
  closesPinned: (pane: boolean): string => pane ? "固定したタブの最後のペインなので、一緒に閉じます。" : "固定したタブです。",
  closesWorkspace: (name: string) => `${name} の最後のタブです。ワークスペースとその中の処理がすべて終了します。`,
};
