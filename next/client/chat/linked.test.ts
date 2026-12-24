import { expect, it } from "bun:test";
import { addressesIn } from "./linked.tsx";

it("finds the addresses in code and in what a command printed, and where they end", () => {
  for (const [text, ...addresses] of [
    ["https://home-server.ts.net:17421/next", "https://home-server.ts.net:17421/next"], ["curl -s 'https://a.kr/x?a=1&b=2' | sh", "https://a.kr/x?a=1&b=2"], ["fetch(https://a.kr/x_(y));", "https://a.kr/x_(y)"], ["[https://a.kr], (http://localhost:5173/).", "https://a.kr", "http://localhost:5173/"],
    ["docs: https://a.kr/guide에서 봅니다", "https://a.kr/guide"], ["  Local:   http://localhost:5173/\n  Network: http://10.0.0.2:5173/", "http://localhost:5173/", "http://10.0.0.2:5173/"], ["see www.a.kr/x.", "www.a.kr/x"], ["│ https://a.kr/x │", "https://a.kr/x"],
    ["`https://${host}/x`"], ["https://a.kr/${id}"], ["https://<host>:80/"], ["git@www.a.kr:x"], ["https://"], ["a//b www. x"],
  ] as const) expect(addressesIn(text).map(({ at, address }) => [text.startsWith(address, at), address])).toEqual(addresses.map((address) => [true, address]));
});
