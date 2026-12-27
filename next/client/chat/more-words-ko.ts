import type { Words } from "./more-words-en.ts";

/** The words of what is fetched after the first picture. */
;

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
}
;

export const more: Words = ko;
