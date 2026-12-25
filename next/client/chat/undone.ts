import type { Receipt } from "../../protocol/v1.ts";
import { language, t } from "../words.ts";

const WORDS = {
  en: { failed: "Not done. Try again.", question: "Not done: a question waits for an answer.", draft: "Not done: somebody's words stand in the terminal's input line.", no_input: "Not done: the terminal shows another view." },
  ko: { failed: "하지 못했어요. 다시 눌러 주세요.", question: "하지 못했어요. 답을 기다리는 질문이 있어요.", draft: "하지 못했어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "하지 못했어요. 터미널에 다른 화면이 열려 있어요." },
}[language];

/** Why nothing came of a press, by what the PC said of it; null where it could not be asked. */
export function undone(receipt: Receipt | null): string {
  if (!receipt) return t.connection.lost;
  const why = receipt.result === "refused" ? receipt.why : "failed";
  return why === "question" || why === "draft" || why === "no_input" ? WORDS[why] : WORDS.failed;
}
