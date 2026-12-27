import { language } from "../words.ts";
import { t as all } from "./words.ts";

/** The words of a web page in the browser of a PC, fetched with it. */
const en = {
  address: "Address", addressSuch: "example.com or localhost:5173", pageBack: "Previous page", pageForward: "Next page", anAgent: "An agent",
  uses: (agent: string) => `${agent} is using it`, used: (agent: string) => `${agent} was using it`, takeOver: "Take over",
  youHave: "You have this page", cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "Give back", handDone: "Done",
  youOpened: "You opened this page", handTo: (agent: string) => `Hand it to ${agent}`,
  nobodyUses: "Nobody uses it now", goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, useIt: "Use it", closePage: "Close page",
  closeWindow: "Close window", backToPage: "The page opened this window. Closing it leads back there",
  terminalClosed: "The terminal it was opened from is closed",
  noPage: "No page is open here yet", opensOn: (pc: string) => `Type an address above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "This page is closed.", onlyWatches: "This device may only watch, and is not shown the page.",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "Connection lost. Coming back…",
  failed: {
    browser: "No browser started there. Check that Chrome, Edge or Brave is installed on that PC.", full: "That PC has as many pages open as it can. Close one first.", address: "This is no address of a web page. One is example.com.",
    gone: "The page was closed.", stuck: "The page does not answer, so nothing more is sent to it just now.", failed: "That did not work. Try again.",
  },
};
type Words = typeof en;

/** Whether a name ends in a consonant as Korean says it, which the word behind it goes by: of the agents' English names hardly one does. */
const closes = (name: string): boolean => { const last = name.charCodeAt(name.length - 1) - 0xac00; return last >= 0 && last < 11_172 ? last % 28 > 0 : /(?:cline|copilot)$/i.test(name); };
const does = (name: string): string => name + (closes(name) ? "이" : "가"), is = (name: string): string => name + (closes(name) ? "은" : "는");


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
};

const zh = {
  address: "地址", addressSuch: "example.com 或 localhost:5173", pageBack: "上一页", pageForward: "下一页", anAgent: "代理",
  uses: (agent: string) => `${agent} is using it`, used: (agent: string) => `${agent} was using it`, takeOver: "接管",
  youHave: "你有这个页面", cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "回馈", handDone: "完成",
  youOpened: "您打开了这个页面", handTo: (agent: string) => `Hand it to ${agent}`,
  nobodyUses: "现在没人用了", goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, useIt: "使用", closePage: "关闭页面",
  closeWindow: "关闭窗口", backToPage: "页面打开了这个窗口。关闭它会回到那里",
  terminalClosed: "打开它的终端已关闭",
  noPage: "此处尚未打开网页", opensOn: (pc: string) => `Type an address above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "该页面已关闭。", onlyWatches: "该设备只能观看，不显示页面。",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "连接已断开，正在重新连接…",
  failed: {
    browser: "那里没有启动浏览器。检查该电脑上是否安装了 Chrome、Edge 或 Brave。", full: "该电脑打开了尽可能多的页面。先关闭一个。", address: "这不是网页地址。其中之一是 example.com。",
    gone: "该页面已关闭。", stuck: "该页面没有应答，因此刚才没有向其发送任何内容。", failed: "那没有用。再试一次。",
  },
};

const ko: Words = {
  address: "주소", addressSuch: "example.com 또는 localhost:5173", pageBack: "이전 페이지", pageForward: "다음 페이지", anAgent: "에이전트",
  uses: (agent) => `${does(agent)} 쓰는 중`, used: (agent) => `${does(agent)} 쓰던 페이지예요`, takeOver: "넘겨받기",
  youHave: "내가 쓰고 있어요", cannotSee: (agent) => `그동안 ${is(agent)} 이 화면을 보지 못해요`, giveBack: "돌려주기", handDone: "다 했어요",
  youOpened: "내가 연 페이지예요", handTo: (agent) => `${agent}에게 맡기기`,
  nobodyUses: "지금은 아무도 안 써요", goesOn: (agent) => `대화에서 시키면 ${does(agent)} 이어서 써요`, useIt: "직접 쓰기", closePage: "페이지 닫기",
  closeWindow: "창 닫기", backToPage: "페이지가 연 창이에요. 닫으면 원래 페이지로 돌아가요",
  terminalClosed: "이 페이지를 연 터미널은 닫혔어요",
  noPage: "아직 열린 페이지가 없어요", opensOn: (pc) => `위에 주소를 적으면 ${pc}의 브라우저에서 열려요.`, showsToo: (agent) => `${does(agent)} 여는 페이지도 여기에 보여요.`,
  pageClosed: "닫힌 페이지예요.", onlyWatches: "이 기기는 보기만 할 수 있어서 페이지를 보여 주지 않아요.",
  keysGoThere: (key) => `페이지. 누르는 키는 페이지로 가고, ${key}은 주소로 가요`,
  lost: "연결이 끊겼어요. 다시 잇는 중…",
  failed: {
    browser: "그 PC에서 브라우저를 시작하지 못했어요. Chrome, Edge, Brave 중 하나가 설치되어 있는지 확인해 주세요.", full: "그 PC에서 열 수 있는 페이지를 다 썼어요. 먼저 다른 페이지를 닫아 주세요.", address: "웹 페이지의 주소가 아니에요. 예: example.com",
    gone: "페이지가 닫혔어요.", stuck: "페이지가 대답하지 않아서 지금은 더 보내지 않아요.", failed: "하지 못했어요. 다시 해 보세요.",
  },
};

export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
