import { createHighlighter, type HighlightTokenClass } from "@tanstack/highlight/core";
import { csharp } from "@tanstack/highlight/languages/csharp";
import { css } from "@tanstack/highlight/languages/css";
import { dart } from "@tanstack/highlight/languages/dart";
import { groovy } from "@tanstack/highlight/languages/groovy";
import { html } from "@tanstack/highlight/languages/html";
import { js } from "@tanstack/highlight/languages/js";
import { php } from "@tanstack/highlight/languages/php";
import { powershell } from "@tanstack/highlight/languages/powershell";
import { ruby } from "@tanstack/highlight/languages/ruby";
import { scala } from "@tanstack/highlight/languages/scala";
import type { Token } from "./colours.ts";

/** Today's highlighter, for the languages that the small one does not know. A page in PHP has the others around it. */
const highlighter = createHighlighter({ languages: [csharp, css, dart, groovy, html, js, php, powershell, ruby, scala] });
/** Its classes by the colours of style.css, as today's screens have them. */
const TYPES: Partial<Record<HighlightTokenClass, string>> = {
  keyword: "kwd", literal: "kwd", string: "str", number: "num", comment: "cmnt", function: "func", command: "func", type: "type", tag: "type", variable: "var", property: "var", attr: "var", meta: "section",
};

export const tokensOf = (code: string, lang: string): Token[] => highlighter.tokenize(code, { lang }).tokens.map(({ value, className }) => ({ text: value, type: className && TYPES[className] }));
