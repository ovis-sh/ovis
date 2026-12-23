/**
 * Japanese for why Ovis did not trust a PC's home folder (apps/host/services/machines/machine-setup.ts homeUnsafe), one
 * sentence for each reason, and that its helper could not be downloaded (helper-retry.ts): a few of the base's keys
 * (../i18n.ja.ts), kept apart so that file stays short. Both are the one base part, so a key lives in only one of them.
 */
export const HOME_REFUSALS_JA: Record<string, string> = {
  "This PC's home folder {path} can be changed by other accounts, so Ovis did not trust it. Run chmod g-w,o-w ~ on that PC, then try again.": "この PC のホームフォルダー {path} はほかのアカウントが変更できるため、Ovis は信頼しませんでした。その PC で chmod g-w,o-w ~ を実行してから、もう一度お試しください。",
  "This PC's home folder {path} belongs to another account, so Ovis did not trust it. Sign in as the account that owns it, or have its owner corrected, then try again.": "この PC のホームフォルダー {path} は別のアカウントの所有なので、Ovis は信頼しませんでした。所有しているアカウントでサインインするか、所有者を直してから、もう一度お試しください。",
  "This PC's home folder {path} has an access list that lets other accounts change it, so Ovis did not trust it. Run chmod -N ~ on that PC to remove the list, then try again.": "この PC のホームフォルダー {path} には、ほかのアカウントが変更できるアクセスリストがあるため、Ovis は信頼しませんでした。その PC で chmod -N ~ を実行してリストを消してから、もう一度お試しください。",
  "Ovis could not read the owner and permissions of this PC's home folder {path}, so it did not trust it. Check that ls -ld ~ works on that PC, then try again.": "Ovis はこの PC のホームフォルダー {path} の所有者と権限を読み取れなかったため、信頼しませんでした。その PC で ls -ld ~ が動くことを確かめてから、もう一度お試しください。",
  "The Ovis helper for this PC could not be downloaded yet. Ovis tries again by itself.": "この PC 用の Ovis ヘルパーをまだダウンロードできていません。Ovis が自動で再試行します。",
  "The Ovis helper for this PC could not be downloaded. Try again in a few minutes.": "この PC 用の Ovis ヘルパーをダウンロードできませんでした。数分後にもう一度お試しください。",
};
