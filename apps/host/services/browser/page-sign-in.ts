/**
 * Whether somebody is signing in on a page, by the fields that can be seen there. An agent hands a page over for that, and the page itself
 * shows when it is done: nobody has to say so (browser-control.ts `signsIn`). Of anything else that a person is asked for, as to look at an order
 * and to press its last button, no page shows whether they have done it.
 */
import type { PageWindow } from "./controlled-page.ts";
import { hasThere } from "./page-parts.ts";

/** One of these, and somebody signs in there. By its name a field is that only where no other word has it in it: "footprint" has an "otp" too. */
const SIGNS = ['input[type="password" i]', 'input[autocomplete*="one-time-code" i]', ...["name", "id"].flatMap((by) => [`input[${by}^="otp" i]`, `input[${by}$="otp" i]`, `input[${by}*="passcode" i]`])].join(", ");
/** With one of these it may go on though no password is asked for any more: a code that comes to a phone. */
const CODES = [
  ...["otp", "passcode", "verif", "2fa", "mfa"].flatMap((name) => [`input[name*="${name}" i]`, `input[id*="${name}" i]`]), ...["code", "pin"].flatMap((name) => [`input[name="${name}" i]`, `input[id="${name}" i]`]),
  ...["verification", "인증번호", "認証コード", "验证码", "驗證碼"].flatMap((word) => [`input[placeholder*="${word}" i]`, `input[aria-label*="${word}" i]`]),
].join(", ");

/** `asks`: somebody signs in there. `may`: that may go on. Undefined while the page cannot say so, as it is on its way or has a dialog open. */
export async function signInOn(page: PageWindow): Promise<"asks" | "may" | "none" | undefined> {
  if (page.way().loading) return undefined;
  try {
    const asks = await hasThere(page, { selector: SIGNS });
    if (asks !== false) return asks && "asks";
    const may = await hasThere(page, { selector: CODES });
    return may === undefined ? undefined : may ? "may" : "none";
  } catch { return undefined; }
}
