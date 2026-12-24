import { expect, it } from "bun:test";
import { addressIn } from "./webAddress.ts";

it("ends an address where Korean, Japanese or Chinese go on right behind it, and leaves it the letters that are its own", () => {
  for (const [written, address = written] of [
    ["https://a.kr/pull/7907에서", "https://a.kr/pull/7907"], ["https://a.kr/pull/7907에서,", "https://a.kr/pull/7907"], ["https://a.kr/x)입니다.", "https://a.kr/x)"],
    ["http://localhost:3000/에서는", "http://localhost:3000/"], ["http://localhost:3000입니다", "http://localhost:3000"], ["https://a.kr/x?a=1&b=2까지", "https://a.kr/x?a=1&b=2"],
    ["https://a.jp/guide。", "https://a.jp/guide"], ["https://a.jp/guideを参照", "https://a.jp/guide"], ["https://a.cn，然后点击", "https://a.cn"], ["https://a.cn/guide（说明）", "https://a.cn/guide"],
    ["https://ko.wikipedia.org/wiki/한글"], ["https://ko.wikipedia.org/wiki/한글。", "https://ko.wikipedia.org/wiki/한글"], ["https://zh.wikipedia.org/wiki/你好，李焕英"],
    ["https://velog.io/@a/React에서-배우기"], ["https://a.kr/2024년.pdf"], ["https://a.kr/?q=한글"], ["https://a.kr/x_(y)?z=1#b"],
  ] as const) expect(addressIn(written)).toBe(address);
});
