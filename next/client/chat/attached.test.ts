import { expect, it } from "bun:test";
import { attachedIn, sentAs } from "./attached.ts";

it("tells the files of a message from its words", () => {
  const one = "/home/sam/My Shop/.ovis/0a1b2c3d-shot.png", two = "C:\\My Shop\\.ovis\\1a1b2c3d-나의_그림.jpg", three = "\\\\till\\srv\\.ovis\\2a1b2c3d-b.txt";
  expect(attachedIn(`Which?\n\nThe left?\n${one}`)).toEqual({ words: "Which?\n\nThe left?", files: [one] });
  expect(attachedIn(`Image 1: ${two}\n${three}\nImage 2: ${one}`)).toEqual({ words: "", files: [two, three, one] });
  expect([one, two, three].map(sentAs)).toEqual(["shot.png", "나의_그림.jpg", "b.txt"]);
  // what somebody writes about such a file, or of another one, stays with their words
  for (const words of [
    `Read ${one}`, `${one}\nis gone`, "/review ./.ovis/0a1b2c3d-shot.png", "/review shop/.ovis/0a1b2c3d-shot.png", `/review ${two}`, `/review ${one}`, `/goal make it look like '${one}' but in blue`, `/goal make it look like '${one}'`, `${one} is the old one`, `Image 1: ${one} is better`,
    "Which?\n/var/log/20261104-shop.log", "Image 1: /srv/photos/20261104-beach.jpg", "Image 1: the left one", "/clear", "",
  ]) expect(attachedIn(words)).toEqual({ words, files: [] });
});
