
/** The words of what is fetched after the first picture. */
;

const ja = {
  selection: "選択したテキスト", quote: "引用", quoteIt: "メッセージに引用", tooLong: "長すぎて引用できません。メッセージか選択を短くしてください。", noQuote: "コマンドには引用符は必要ありません。",
  comment: "コメント", commentOn: "返答にコメント", addComment: "コメントを追加", cancel: "キャンセル", save: "保存", notKept: "このブラウザではコメントを保存できませんでした。",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "サイド質問", openSide: (question: string) => `Open side question: ${question}`, asking: "エージェントに質問中…", retold: "要約で質問", retoldWhy: "このエージェントは会話のコピーを作成できないため、この会話の終わり方を知っている新しいエージェントが依頼されました。",
  addToMessage: "メッセージに追加", fold: "折りたたむ", close: "閉じる", moreActs: "その他の操作", followUp: "続けて質問…", sendFollowUp: "続けて質問を送信", sideTooLong: "サイド会話が入力欄の上限を超えるため挿入しませんでした.",
  noSideFiles: "副次的な質問ではファイルを持ち運ぶことはできません。", noSide: "/btw の後に質問を書いてください。", longSide: "副次的な質問としては長すぎます: 最大 4,000 文字。",
  asideFailed: { unsupported: "このエージェントはサイド質問に対応していません。", no_conversation: "質問できる保存済みの会話がまだありません。", conversation: "エージェントは現在別の会話中です。 /btw を使用してもう一度質問します。", unsure: "エージェントが現在どの会話に参加しているかは不明です。しばらくしてからもう一度試してください。", busy: "サイド質問が多すぎます。少し待ってからもう一度お試しください。", too_slow: "時間内に回答がありませんでした。", failed: "エージェントは答えることができませんでした。", offline: "このPCに接続できませんでした。" },
  copyMarkdown: "Markdown としてコピー", copyPlain: "プレーンテキストとしてコピー", plain: "プレーンテキスト", copyMessage: "メッセージをコピー", copyTable: "表を Markdown としてコピー", copyCsv: "表を CSV としてコピー", notCopied: "コピーできませんでした。テキストを選択して手動でコピーしてください。", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "画像", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "図", enlarge: "図を拡大", larger: "拡大", smaller: "縮小", fit: "画面に合わせる", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "アーティファクト", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "計画", behind: "バックグラウンドタスク", planAndBehind: "計画とバックグラウンドタスク", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "現在実行中のものはありません", ended: (n: number) => `${n} recently ended`, states: { runs: "実行中", now: "実行中", open: "待機中", done: "完了", failed: "失敗", cancelled: "キャンセル", lost: "消失", unknown: "状態不明" },
  goLater: "このメッセージではなく、次のメッセージと一緒に送られます", goFirst: "次のメッセージの先頭に、それぞれ引用として送られます", removeComments: "コメントをすべて削除", removeComment: "コメントを削除",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "進行中：", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "会話を検索", findPlaceholder: "メッセージと回答を検索…", findsWhat: "自分のメッセージと回答から語を探します。以前のメッセージも含みます。", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "以前のメッセージを検索しています…", you: "あなた", tryAgain: "もう一度試す",
  searchedAll: "会話全体を検索しました。", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "これを含むメッセージや回答はありません。", searchFailed: "会話を検索できませんでした。", conversationGone: "検索中に会話が置き換えられました。", noRecord: "この会話は Ovis が読める場所には保存されていないため、検索することはできません。",
  olderFind: "前の一致", newerFind: "次の一致", allFinds: "すべての試合", loadsEarlier: "以前のメッセージを読み込んでいます…", notThere: "このメッセージはもう会話にありません。", earlierFailed: "以前のメッセージを読み込めませんでした。",
  openedPage: "ページを開いた", usesBrowser: "ブラウザの使用", showInOld: "古いオーヴィスでショーをする", copyPicture: "画像をコピー", pictureCopied: "画像をコピーしました。", pictureNotCopied: "画像をコピーできませんでした。", previousPicture: "前の画像", nextPicture: "次の画像", putAway: "閉じる",
}
;

export const more = ja;
