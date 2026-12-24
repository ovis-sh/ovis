import { expect, it } from "bun:test";
import { attachedIn, sentAs } from "./attached.ts";

it("tells the files of a message from its words", () => {
  const one = "/home/sam/My Shop/.ovis/0a1b2c3d-my shot.png", two = "C:\\shop\\.ovis\\1a1b2c3d-IMG_2034.jpg", kept = "/srv/kept/2a1b2c3d-b.png";
  expect(attachedIn(`Which?\n\nThe left?\n${one}`)).toEqual({ words: "Which?\n\nThe left?", files: [one] });
  expect(attachedIn(`Image 1: ${kept}\n${one}\nImage 2: ${two}`)).toEqual({ words: "", files: [kept, one, two] });
  expect([one, two, kept].map(sentAs)).toEqual(["my shot.png", "IMG_2034.jpg", "b.png"]);
  // what somebody writes about such a file, or of another one, stays with their words
  for (const words of [`Read ${one}`, `${one}\nis gone`, "Which?\n/var/log/20261104-shop.log", "Image 1: the left one", "/clear", ""]) expect(attachedIn(words)).toEqual({ words, files: [] });
});
