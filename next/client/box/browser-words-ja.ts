import { t as all } from "./words.ts";

/** The words of a web page in the browser of a PC, fetched with it. */
;

const ja = {
  address: "アドレス", addressSuch: "example.com または localhost:5173", pageBack: "前のページ", pageForward: "次のページ", anAgent: "エージェント",
  uses: (agent: string) => `${agent} が使用しています`, used: (agent: string) => `${agent} が使用していました`, takeOver: "引き継ぐ",
  youHave: "このページをお持ちです", cannotSee: (agent: string) => `その間、${agent} はそれを見ることができません`, giveBack: "恩返しする", handDone: "完了",
  youOpened: "このページを開いたあなたは", handTo: (agent: string) => `${agent} に渡してください`,
  nobodyUses: "今は誰も使ってないよ", goesOn: (agent: string) => `チャットで質問すると、${agent} がそれを続けます`, useIt: "使う", closePage: "ページを閉じる",
  closeWindow: "ウィンドウを閉じる", backToPage: "ページがこのウィンドウを開きました。閉じるとそこに戻ります",
  terminalClosed: "開いたターミナルが閉じられています",
  noPage: "ここにはまだページが開いていません", opensOn: (pc: string) => `上にアドレスを入力すると、${pc} のブラウザで開きます。`, showsToo: (agent: string) => `${agent} が開くページもここに表示されます。`,
  pageClosed: "このページは閉じられています。", onlyWatches: "このデバイスは視聴のみ可能であり、ページは表示されません。",
  keysGoThere: (key: string) => `ページ。入力した内容がそこに入力され、${key} がそのアドレスにつながります。`,
  lost: "接続が切れました。再接続しています…",
  failed: {
    browser: "そこではブラウザが起動しませんでした。その PC に Chrome、Edge、または Brave がインストールされていることを確認します。", full: "その PC ではできる限り多くのページが開かれています。まず 1 つを閉じます。", address: "これは Web ページのアドレスではありません。 1 つは example.com です。",
    gone: "ページは閉じられました。", stuck: "ページは応答しないため、現時点ではそれ以上何も送信されません。", failed: "それはうまくいきませんでした。もう一度やり直してください。",
  },
}
;

export const t = { ...all, ...ja };
