import { language } from "./words.ts";

/** What stands in the place of something that could not be drawn. It comes with that. */
const en = { part: "This part could not be shown.", page: "Ovis stopped on a mistake of its own." };
export const broken: typeof en = language === "ko" ? { part: "이 부분을 보여 주지 못했어요.", page: "Ovis에 문제가 생겨 화면이 멈췄어요." } : en;
