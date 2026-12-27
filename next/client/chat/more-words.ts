import { language } from "../words.ts";

/** The words of what is fetched after the first picture. */
const en = {
  selection: "Selection", quote: "Quote", quoteIt: "Quote it in your message", tooLong: "Too long to quote: shorten the message or the selection.", noQuote: "A command takes no quote.",
  comment: "Comment", commentOn: "Comment on the reply", addComment: "Add a comment", cancel: "Cancel", save: "Save", notKept: "This browser could not keep the comment.",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "Side question", openSide: (question: string) => `Open side question: ${question}`, asking: "Asking the agent…", retold: "Asked with a summary", retoldWhy: "This agent cannot make a copy of its conversation, so a new one was asked that knows how this one ends.",
  addToMessage: "Add to message", fold: "Fold", close: "Close", moreActs: "More actions", followUp: "Ask a follow-up…", sendFollowUp: "Send follow-up", sideTooLong: "The side conversation does not fit in the box.",
  noSideFiles: "A side question can't carry files.", noSide: "Write your question after /btw.", longSide: "Too long for a side question: 4,000 characters at most.",
  asideFailed: { unsupported: "This agent can't take side questions.", no_conversation: "There's no saved conversation to ask about yet.", conversation: "The agent is in another conversation now. Ask again with /btw.", unsure: "It is not certain which conversation the agent is in right now. Try again in a moment.", busy: "Too many side questions at once. Try again in a moment.", too_slow: "No answer came in time.", failed: "The agent could not answer.", offline: "Couldn't reach this PC." },
  copyMarkdown: "Copy as markdown", copyPlain: "Copy as plain text", plain: "Plain text", copyMessage: "Copy message", copyTable: "Copy table as Markdown", copyCsv: "Copy table as CSV", notCopied: "Couldn't copy. Select the text and copy it manually.", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "Picture", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "Diagram", enlarge: "Enlarge diagram", larger: "Zoom in", smaller: "Zoom out", fit: "Fit to screen", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "Artifacts", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "Plan", behind: "Background tasks", planAndBehind: "Plan and background tasks", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "Nothing running right now", ended: (n: number) => `${n} recently ended`, states: { runs: "running", now: "running", open: "waiting", done: "done", failed: "failed", cancelled: "cancelled", lost: "lost", unknown: "state not known" },
  goLater: "They go with your next message, not with this one", goFirst: "They go first in your next message, each as a quote", removeComments: "Remove all comments", removeComment: "Remove comment",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "In progress:", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "Search conversation", findPlaceholder: "Search messages and answers…", findsWhat: "Finds a word in what you wrote and in the answers, earlier messages included.", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "Searching earlier messages…", you: "You", tryAgain: "Try again",
  searchedAll: "Searched the whole conversation.", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "No message or answer holds this.", searchFailed: "Couldn't search the conversation.", conversationGone: "The conversation was replaced while it was searched.", noRecord: "This conversation isn't saved anywhere Ovis can read, so it can't be searched.",
  olderFind: "Previous match", newerFind: "Next match", allFinds: "All matches", loadsEarlier: "Loading earlier messages…", notThere: "This message is no longer in the conversation.", earlierFailed: "Couldn't load the earlier messages.",
  openedPage: "Opened a page", usesBrowser: "Using a browser", showInOld: "Show in the old Ovis", copyPicture: "Copy image", pictureCopied: "Image copied.", pictureNotCopied: "The image could not be copied.", previousPicture: "Previous image", nextPicture: "Next image", putAway: "Dismiss",
};
type Words = typeof en;


const ja = {
  selection: "選択したテキスト", quote: "引用", quoteIt: "メッセージに引用", tooLong: "長すぎて引用できません。メッセージか選択を短くしてください。", noQuote: "A command takes no quote.",
  comment: "コメント", commentOn: "返答にコメント", addComment: "コメントを追加", cancel: "キャンセル", save: "保存", notKept: "This browser could not keep the comment.",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "サイド質問", openSide: (question: string) => `Open side question: ${question}`, asking: "エージェントに質問中…", retold: "要約で質問", retoldWhy: "This agent cannot make a copy of its conversation, so a new one was asked that knows how this one ends.",
  addToMessage: "メッセージに追加", fold: "折りたたむ", close: "閉じる", moreActs: "その他の操作", followUp: "続けて質問…", sendFollowUp: "続けて質問を送信", sideTooLong: "サイド会話が入力欄の上限を超えるため挿入しませんでした.",
  noSideFiles: "A side question can't carry files.", noSide: "/btw の後に質問を書いてください。", longSide: "Too long for a side question: 4,000 characters at most.",
  asideFailed: { unsupported: "このエージェントはサイド質問に対応していません。", no_conversation: "質問できる保存済みの会話がまだありません。", conversation: "The agent is in another conversation now. Ask again with /btw.", unsure: "It is not certain which conversation the agent is in right now. Try again in a moment.", busy: "サイド質問が多すぎます。少し待ってからもう一度お試しください。", too_slow: "時間内に回答がありませんでした。", failed: "The agent could not answer.", offline: "このPCに接続できませんでした。" },
  copyMarkdown: "Markdown としてコピー", copyPlain: "プレーンテキストとしてコピー", plain: "プレーンテキスト", copyMessage: "メッセージをコピー", copyTable: "表を Markdown としてコピー", copyCsv: "表を CSV としてコピー", notCopied: "コピーできませんでした。テキストを選択して手動でコピーしてください。", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "画像", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "図", enlarge: "図を拡大", larger: "拡大", smaller: "縮小", fit: "画面に合わせる", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "アーティファクト", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "計画", behind: "バックグラウンドタスク", planAndBehind: "計画とバックグラウンドタスク", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "現在実行中のものはありません", ended: (n: number) => `${n} recently ended`, states: { runs: "実行中", now: "実行中", open: "待機中", done: "完了", failed: "失敗", cancelled: "キャンセル", lost: "消失", unknown: "state not known" },
  goLater: "このメッセージではなく、次のメッセージと一緒に送られます", goFirst: "次のメッセージの先頭に、それぞれ引用として送られます", removeComments: "コメントをすべて削除", removeComment: "コメントを削除",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "In progress:", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "会話を検索", findPlaceholder: "メッセージと回答を検索…", findsWhat: "自分のメッセージと回答から語を探します。以前のメッセージも含みます。", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "以前のメッセージを検索しています…", you: "あなた", tryAgain: "もう一度試す",
  searchedAll: "会話全体を検索しました。", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "これを含むメッセージや回答はありません。", searchFailed: "会話を検索できませんでした。", conversationGone: "検索中に会話が置き換えられました。", noRecord: "This conversation isn't saved anywhere Ovis can read, so it can't be searched.",
  olderFind: "前の一致", newerFind: "次の一致", allFinds: "All matches", loadsEarlier: "以前のメッセージを読み込んでいます…", notThere: "このメッセージはもう会話にありません。", earlierFailed: "以前のメッセージを読み込めませんでした。",
  openedPage: "Opened a page", usesBrowser: "Using a browser", showInOld: "Show in the old Ovis", copyPicture: "画像をコピー", pictureCopied: "画像をコピーしました。", pictureNotCopied: "The image could not be copied.", previousPicture: "前の画像", nextPicture: "次の画像", putAway: "閉じる",
};

const zh = {
  selection: "所选文本", quote: "引用", quoteIt: "引用到消息中", tooLong: "太长，无法引用：请缩短消息或所选内容。", noQuote: "A command takes no quote.",
  comment: "备注", commentOn: "评论回复", addComment: "添加评论", cancel: "取消", save: "保存", notKept: "This browser could not keep the comment.",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  side: "旁支问题", openSide: (question: string) => `Open side question: ${question}`, asking: "正在询问代理…", retold: "通过摘要提问", retoldWhy: "This agent cannot make a copy of its conversation, so a new one was asked that knows how this one ends.",
  addToMessage: "添加到消息", fold: "折叠", close: "关闭", moreActs: "更多操作", followUp: "继续追问…", sendFollowUp: "发送追问", sideTooLong: "旁支对话超出输入框上限，未插入.",
  noSideFiles: "A side question can't carry files.", noSide: "请在 /btw 后写下问题。", longSide: "Too long for a side question: 4,000 characters at most.",
  asideFailed: { unsupported: "此代理不支持旁支问题。", no_conversation: "还没有可询问的已保存对话。", conversation: "The agent is in another conversation now. Ask again with /btw.", unsure: "It is not certain which conversation the agent is in right now. Try again in a moment.", busy: "同时提出的旁支问题太多。请稍后再试。", too_slow: "未能及时得到回答。", failed: "The agent could not answer.", offline: "无法连接到这台电脑。" },
  copyMarkdown: "复制为 Markdown", copyPlain: "复制为纯文本", plain: "纯文本", copyMessage: "复制消息", copyTable: "复制为 Markdown", copyCsv: "复制为 CSV", notCopied: "无法复制。请选中文本并手动复制。", yesterdayAt: (time: string) => `yesterday at ${time}`,
  picture: "图片", pictureOf: (n: number, all: number) => all === 1 ? "Picture" : `Picture ${n} of ${all}`, diagram: "图表", enlarge: "放大图表", larger: "放大", smaller: "缩小", fit: "适应屏幕", unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`,
  pages: "Artifact", pagesOf: (n: number) => n === 1 ? "1 artifact" : `${n} artifacts`,
  plan: "计划", behind: "后台任务", planAndBehind: "计划和后台任务", doneOf: (done: number, all: number) => `${done} of ${all} done`, run: (n: number) => n === 1 ? "1 background task" : `${n} background tasks`,
  noneRuns: "当前没有正在运行的任务", ended: (n: number) => `${n} recently ended`, states: { runs: "运行中", now: "运行中", open: "等待中", done: "完成", failed: "失败", cancelled: "已取消", lost: "已丢失", unknown: "state not known" },
  goLater: "它们会随下一条消息发送，而不是这一条", goFirst: "它们会以引用形式放在下一条消息的开头", removeComments: "删除所有评论", removeComment: "删除评论",
  allSigns: (n: number) => `Show all ${n.toLocaleString()} characters`, stepIs: { done: "Done:", now: "In progress:", open: "To do:", dropped: "Cancelled:" }, answer: "Answer:",
  findInChat: "搜索对话", findPlaceholder: "搜索消息和回答…", findsWhat: "在你写的消息和回答中查找词语，包括更早的消息。", atLeast: (n: number) => `Type at least ${n} characters.`, searching: "正在搜索更早的消息…", you: "你", tryAgain: "重试",
  searchedAll: "已搜索整个对话。", newestFinds: (n: number) => `Showing the newest ${n} matches.`, noFinds: "没有包含此内容的消息或回答。", searchFailed: "无法搜索对话。", conversationGone: "搜索期间对话已被替换。", noRecord: "This conversation isn't saved anywhere Ovis can read, so it can't be searched.",
  olderFind: "上一个匹配", newerFind: "下一个匹配", allFinds: "All matches", loadsEarlier: "正在加载更早的消息…", notThere: "此消息已不在对话中。", earlierFailed: "无法加载更早的消息。",
  openedPage: "Opened a page", usesBrowser: "Using a browser", showInOld: "Show in the old Ovis", copyPicture: "复制图片", pictureCopied: "图片已复制。", pictureNotCopied: "The image could not be copied.", previousPicture: "上一张图片", nextPicture: "下一张图片", putAway: "关闭",
};

const ko: Words = {
  selection: "선택한 텍스트", quote: "인용", quoteIt: "메시지에 인용", tooLong: "인용하기에 너무 깁니다. 메시지나 선택을 줄이세요.", noQuote: "명령에는 인용을 넣을 수 없습니다.",
  comment: "코멘트", commentOn: "답변에 코멘트", addComment: "코멘트 추가", cancel: "취소", save: "저장", notKept: "이 브라우저가 코멘트를 저장하지 못했어요.",
  commentsWait: (n) => `코멘트 ${n}개 대기 중`, comments: (n) => `코멘트 ${n}개`, commentsOnReply: (n) => `답변에 단 코멘트 ${n}개`,
  side: "곁가지 질문", openSide: (question) => `곁가지 질문 열기: ${question}`, asking: "에이전트에게 묻는 중…", retold: "요약으로 물음", retoldWhy: "이 에이전트는 대화를 복사할 수 없어서, 이 대화의 끝부분을 담은 새 대화에 물었습니다.",
  addToMessage: "본 대화에 붙이기", fold: "접기", close: "닫기", moreActs: "다른 동작", followUp: "이어서 묻기…", sendFollowUp: "이어서 묻기 보내기", sideTooLong: "곁가지 대화가 길어 입력창에 다 들어가지 않습니다.",
  noSideFiles: "곁가지 질문에는 파일을 붙일 수 없습니다.", noSide: "/btw 뒤에 질문을 쓰세요.", longSide: "곁가지 질문은 4,000자까지 쓸 수 있습니다.",
  asideFailed: { unsupported: "이 에이전트는 곁가지 질문을 지원하지 않습니다.", no_conversation: "아직 물어볼 저장된 대화가 없습니다.", conversation: "에이전트가 이제 다른 대화를 하고 있습니다. /btw로 다시 물어보세요.", unsure: "에이전트가 지금 어느 대화를 하는지 확실하지 않습니다. 잠시 뒤 다시 하세요.", busy: "곁가지 질문이 한꺼번에 너무 많습니다. 잠시 뒤 다시 하세요.", too_slow: "제시간에 답이 오지 않았습니다.", failed: "에이전트가 답하지 못했습니다.", offline: "이 PC에 연결하지 못했습니다." },
  copyMarkdown: "마크다운으로 복사", copyPlain: "일반 텍스트로 복사", plain: "일반 텍스트", copyMessage: "메시지 복사", copyTable: "표를 Markdown으로 복사", copyCsv: "표를 CSV로 복사", notCopied: "복사하지 못했습니다. 텍스트를 선택해 직접 복사하세요.", yesterdayAt: (time) => `어제 ${time}`,
  picture: "사진", pictureOf: (n, all) => all === 1 ? "사진" : `사진 ${all}장 중 ${n}번째`, diagram: "다이어그램", enlarge: "다이어그램 확대", larger: "확대", smaller: "축소", fit: "화면에 맞추기", unchanged: (names) => `이 브라우저는 HEIC를 JPEG로 바꾸지 못해 원본 그대로 보내요: ${names}. 찍은 장소가 들어 있을 수 있어요.`,
  pages: "아티팩트", pagesOf: (n) => `아티팩트 ${n}개`,
  plan: "계획", behind: "백그라운드 작업", planAndBehind: "계획과 백그라운드 작업", doneOf: (done, all) => `${all}개 중 ${done}개 완료`, run: (n) => `백그라운드 작업 ${n}개`,
  noneRuns: "지금 실행 중인 작업이 없어요", ended: (n) => `최근 끝난 작업 ${n}개`, states: { runs: "실행 중", now: "하는 중", open: "대기", done: "완료", failed: "실패", cancelled: "취소됨", lost: "끊김", unknown: "상태 모름" },
  goLater: "이 메시지가 아니라 다음 메시지와 함께 보냅니다", goFirst: "다음 메시지 앞에 각각 인용으로 붙여 보냅니다", removeComments: "코멘트 모두 삭제", removeComment: "코멘트 삭제",
  allSigns: (n) => `${n.toLocaleString()}자 모두 보기`, stepIs: { done: "완료:", now: "진행 중:", open: "할 일:", dropped: "취소됨:" }, answer: "답:",
  findInChat: "대화 검색", findPlaceholder: "메시지와 답변 검색…", findsWhat: "내가 쓴 메시지와 답변에서 단어를 찾습니다. 이전 메시지도 포함합니다.", atLeast: (n) => `${n}자 이상 입력하세요.`, searching: "이전 메시지 검색 중…", you: "나", tryAgain: "다시 시도",
  searchedAll: "대화 전체를 검색했습니다.", newestFinds: (n) => `가장 최근에 일치한 ${n}개를 표시합니다.`, noFinds: "이 내용이 있는 메시지나 답변이 없습니다.", searchFailed: "대화를 검색하지 못했습니다.", conversationGone: "검색하는 동안 대화가 바뀌었습니다.", noRecord: "이 대화는 Ovis가 읽을 수 있는 기록이 없어 검색할 수 없습니다.",
  olderFind: "이전 결과", newerFind: "다음 결과", allFinds: "결과 모두 보기", loadsEarlier: "이전 메시지 불러오는 중…", notThere: "이 메시지는 더 이상 대화에 없습니다.", earlierFailed: "이전 메시지를 불러오지 못했습니다.",
  openedPage: "페이지를 열었습니다", usesBrowser: "브라우저를 쓰는 중", showInOld: "옛 화면에서 보기", copyPicture: "이미지 복사", pictureCopied: "이미지를 복사했습니다.", pictureNotCopied: "이미지를 복사하지 못했습니다.", previousPicture: "이전 이미지", nextPicture: "다음 이미지", putAway: "닫기",
};

export const more: Words = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;
