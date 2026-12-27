/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "アカウント", signedIn: "ログイン済み", expired: "期限切れ", failed: "失敗", ofHub: "ハブ", loading: "読み込み中…", unlisted: "Could not read this PC's accounts.", tryAgain: "もう一度試す", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "削除",
  removeBody: "このアカウントをOvisから削除しますか？CLIのログインと認証情報はこのPCに残り、「Ovisから削除済み」の「復元」で戻せます。",
  removed: "Ovisから削除済み", restore: "復元", restoreOf: (name: string) => `Restore ${name}`,
  others: "その他のアカウント", add: "アカウントを追加", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "プロバイダー", name: "アカウント名", nameRule: "英小文字、数字、ハイフン", showsHere: "ログインページと、そこで求められるコードはこのブラウザに表示されます。", start: "ログインを開始",
  hub: "ハブ", hubHelp: "CLIProxyAPIからアカウントを取り込む", connected: "接続済み", check: "ハブの接続を確認してください", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "編集", connect: "接続", connecting: "接続中…",
  hubTitle: "ハブを接続", keyStays: "キーはこのPCにのみ保存されます。", url: "ハブURL", key: "管理キー", keepsKey: "空欄なら保存済みキーを使用",
  hubRemove: "Remove hub", hubRemoveTitle: "ハブを削除しますか？", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
}
;
export const cw = EN;
