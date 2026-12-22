/**
 * Simplified Chinese for why Ovis did not trust a PC's home folder (apps/host/services/machines/machine-setup.ts
 * homeUnsafe), one sentence for each reason, and that its helper could not be downloaded (helper-retry.ts): a few of
 * the base's keys (../i18n.zh.ts), kept apart so that file stays short. Both are the one base part, so a key lives in
 * only one of them.
 */
export const HOME_REFUSALS_ZH: Record<string, string> = {
  "This PC's home folder {path} can be changed by other accounts, so Ovis did not trust it. Run chmod g-w,o-w ~ on that PC, then try again.": "此 PC 的主文件夹 {path} 可以被其他账户修改，因此 Ovis 没有信任它。请在该 PC 上运行 chmod g-w,o-w ~，然后重试。",
  "This PC's home folder {path} belongs to another account, so Ovis did not trust it. Sign in as the account that owns it, or have its owner corrected, then try again.": "此 PC 的主文件夹 {path} 属于其他账户，因此 Ovis 没有信任它。请用拥有该文件夹的账户登录，或更正其所有者，然后重试。",
  "This PC's home folder {path} has an access list that lets other accounts change it, so Ovis did not trust it. Run chmod -N ~ on that PC to remove the list, then try again.": "此 PC 的主文件夹 {path} 带有允许其他账户修改它的访问列表，因此 Ovis 没有信任它。请在该 PC 上运行 chmod -N ~ 移除该列表，然后重试。",
  "Ovis could not read the owner and permissions of this PC's home folder {path}, so it did not trust it. Check that ls -ld ~ works on that PC, then try again.": "Ovis 无法读取此 PC 的主文件夹 {path} 的所有者和权限，因此没有信任它。请确认 ls -ld ~ 在该 PC 上可用，然后重试。",
  "The Ovis helper for this PC could not be downloaded yet. Ovis tries again by itself.": "此 PC 所需的 Ovis 助手暂时未能下载。Ovis 会自动重试。",
  "The Ovis helper for this PC could not be downloaded. Try again in a few minutes.": "此 PC 所需的 Ovis 助手未能下载。请几分钟后重试。",
};
