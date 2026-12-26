/**
 * A made-up order form for the live scripts, that asks what forms do: before it pays (`#pays`, a `confirm`), for a name
 * (`#names`, a `prompt`), again and again (`#greets`, an `alert` after each other), and, once something is written in its
 * note, whether it may be left. What came of it stands in `#says`.
 */
const FORM = String.raw`<!doctype html><meta charset="utf-8"><title>Order</title><style>
  body { margin: 0; font: 16px "Noto Sans KR", sans-serif; color: #1c2430; background: #f4f6fb; } body > * { position: absolute; left: 20px; box-sizing: border-box; margin: 0; }
  h1 { top: 24px; font-size: 22px; } #says { top: 66px; color: #4b5565; }
  button, input { width: 320px; height: 40px; border: 1px solid #cfd5de; border-radius: 8px; padding: 0 12px; background: #fff; font: inherit; }
  #pays { top: 110px; background: #1d4fd7; border: 0; color: #fff; } #names { top: 160px; } #greets { top: 210px; } #note { top: 260px; }
</style><h1>Order</h1><p id="says" role="status">Nothing yet</p><button id="pays">결제하기</button><button id="names">받는 분</button><button id="greets">Hello</button><input id="note" placeholder="Note" autocomplete="off">
<script>
  const say = (what) => { says.textContent = what; };
  pays.onclick = () => say(confirm("30,000원을 결제할까요?\n결제한 뒤에는 되돌릴 수 없어요.") ? "Paid" : "Not paid");
  names.onclick = () => say("For " + prompt("받는 분 이름", "김한빛"));
  greets.onclick = () => { for (let n = 1; ; n++) alert("Hello " + n); };
  note.oninput = () => { onbeforeunload = (event) => event.preventDefault(); };
</script>`;

export interface FormSite {
  readonly url: string;
  stop(): Promise<void>;
}

export function formSite(): FormSite {
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(FORM, { headers: { "content-type": "text/html; charset=utf-8" } }) });
  return { url: `http://127.0.0.1:${site.port}/`, stop: () => site.stop(true) };
}
