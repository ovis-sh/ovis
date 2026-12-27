import { t as all } from "./words.ts";

/** The words of a web page in the browser of a PC, fetched with it. */
;

const ja = {
  address: "アドレス", addressSuch: "example.com または localhost:5173", pageBack: "前のページ", pageForward: "次のページ", anAgent: "エージェント",
  uses: (agent: string) => `${agent} is using it`, used: (agent: string) => `${agent} was using it`, takeOver: "引き継ぐ",
  youHave: "このページをお持ちです", cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "恩返しする", handDone: "完了",
  youOpened: "このページを開いたあなたは", handTo: (agent: string) => `Hand it to ${agent}`,
  nobodyUses: "今は誰も使ってないよ", goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, useIt: "使う", closePage: "ページを閉じる",
  closeWindow: "ウィンドウを閉じる", backToPage: "ページがこのウィンドウを開きました。閉じるとそこに戻ります",
  terminalClosed: "開いたターミナルが閉じられています",
  noPage: "ここにはまだページが開いていません", opensOn: (pc: string) => `Type an address above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "このページは閉じられています。", onlyWatches: "このデバイスは視聴のみ可能であり、ページは表示されません。",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "接続が切れました。再接続しています…",
  failed: {
    browser: "そこではブラウザが起動しませんでした。その PC に Chrome、Edge、または Brave がインストールされていることを確認します。", full: "その PC ではできる限り多くのページが開かれています。まず 1 つを閉じます。", address: "これは Web ページのアドレスではありません。 1 つは example.com です。",
    gone: "ページは閉じられました。", stuck: "ページは応答しないため、現時点ではそれ以上何も送信されません。", failed: "それはうまくいきませんでした。もう一度やり直してください。",
  },
}
;

export const t = { ...all, ...ja };
