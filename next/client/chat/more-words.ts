import { language } from "../words.ts";

/** The words of what is fetched after the first picture. */
const en = {
  selection: "Selection", quote: "Quote", quoteIt: "Quote it in your message", tooLong: "Too long to quote: shorten the message or the selection.", noQuote: "A command takes no quote.",
  comment: "Comment", commentOn: "Comment on the reply", addComment: "Add a comment", cancel: "Cancel", save: "Save", notKept: "This browser could not keep the comment.",
  commentsWait: (n: number) => n === 1 ? "1 comment waiting" : `${n} comments waiting`, comments: (n: number) => n === 1 ? "1 comment" : `${n} comments`, commentsOnReply: (n: number) => n === 1 ? "1 comment on the reply" : `${n} comments on the reply`,
  goLater: "They go with your next message, not with this one", goFirst: "They go first in your next message, each as a quote", removeComments: "Remove all comments", removeComment: "Remove comment",
};
type Words = typeof en;

const ko: Words = {
  selection: "선택한 텍스트", quote: "인용", quoteIt: "메시지에 인용", tooLong: "인용하기에 너무 깁니다. 메시지나 선택을 줄이세요.", noQuote: "명령에는 인용을 넣을 수 없습니다.",
  comment: "코멘트", commentOn: "답변에 코멘트", addComment: "코멘트 추가", cancel: "취소", save: "저장", notKept: "이 브라우저가 코멘트를 저장하지 못했어요.",
  commentsWait: (n) => `코멘트 ${n}개 대기 중`, comments: (n) => `코멘트 ${n}개`, commentsOnReply: (n) => `답변에 단 코멘트 ${n}개`,
  goLater: "이 메시지가 아니라 다음 메시지와 함께 보냅니다", goFirst: "다음 메시지 앞에 각각 인용으로 붙여 보냅니다", removeComments: "코멘트 모두 삭제", removeComment: "코멘트 삭제",
};

export const more: Words = language === "ko" ? ko : en;
