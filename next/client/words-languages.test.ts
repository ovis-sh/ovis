import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "bun:test";

const HERE = import.meta.dirname;
const PARTS = [
  "box/words", "box/browser-words", "card-words", "chat/words", "chat/more-words", "limits-words", "screens/menu-words", "terminal/words",
  "settings-accounts-words", "settings-devices-words",
] as const;

it("has one fetched word file for every supported language in each split part", () => {
  for (const part of PARTS) for (const language of ["en", "ko", "ja", "zh"]) {
    const file = join(HERE, `${part}-${language}.ts`);
    expect(existsSync(file), file).toBe(true);
  }
});

it("has entry and settings words for Japanese and simplified Chinese", () => {
  for (const file of ["words/ja.ts", "words/zh.ts", "words/settings/ja.ts", "words/settings/zh.ts", "words/settings/agents-ja.ts", "words/settings/agents-zh.ts"]) {
    expect(existsSync(join(HERE, file)), file).toBe(true);
  }
});
