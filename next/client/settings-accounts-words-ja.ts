/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "アカウント", signedIn: "ログイン済み", expired: "期限切れ", failed: "失敗", ofHub: "ハブ", loading: "読み込み中…", unlisted: "この PC のアカウントを読み取ることができませんでした。", tryAgain: "もう一度試す", changed: "途中で変更されたため、何も削除されませんでした。これが今の状況です。", limitsOff: "プランの制限が表示されている間、それらはここにリストされます。",
  removeOf: (name: string) => `${name} を削除します`, removeTitle: (name: string) => `Remove ${name}?`, remove: "削除",
  removeBody: "このアカウントをOvisから削除しますか？CLIのログインと認証情報はこのPCに残り、「Ovisから削除済み」の「復元」で戻せます。",
  removed: "Ovisから削除済み", restore: "復元", restoreOf: (name: string) => `${name} を復元します`,
  others: "その他のアカウント", add: "アカウントを追加", addHelp: "この PC 上の別のクロードまたはコーデックス アカウント。他のプログラムは、ターミナルで独自のコマンドを使用してサインインし、ここにリストされます。",
  provider: "プロバイダー", name: "アカウント名", nameRule: "英小文字、数字、ハイフン", showsHere: "ログインページと、そこで求められるコードはこのブラウザに表示されます。", start: "ログインを開始",
  hub: "ハブ", hubHelp: "CLIProxyAPIからアカウントを取り込む", connected: "接続済み", check: "ハブの接続を確認してください", hubUnread: "この PC のハブを読み取れませんでした。", keyUnsure: "PC から応答がないため、新しいキーが保存されたかどうかは不明です。キーを入力して再度接続してください。", edit: "編集", connect: "接続", connecting: "接続中…",
  hubTitle: "ハブを接続", keyStays: "キーはこのPCにのみ保存されます。", url: "ハブURL", key: "管理キー", keepsKey: "空欄なら保存済みキーを使用",
  hubRemove: "ハブを取り外します", hubRemoveTitle: "ハブを削除しますか？", hubRemoveBody: (url: string) => `${url} のアカウントがこのリストから消えます。ハブ自体は変更されていません。`,
}
;
export const cw = EN;
