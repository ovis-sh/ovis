/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "账户", signedIn: "已登录", expired: "已过期", failed: "失败", ofHub: "中心", loading: "正在加载…", unlisted: "Could not read this PC's accounts.", tryAgain: "重试", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "移除",
  removeBody: "要从 Ovis 移除此账号吗？CLI 登录状态和凭据会保留在这台电脑上，可在“已从 Ovis 移除”中点击“恢复”找回。",
  removed: "已从 Ovis 移除", restore: "恢复", restoreOf: (name: string) => `Restore ${name}`,
  others: "其他账号", add: "添加账号", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "提供商", name: "账户名称", nameRule: "小写字母、数字和连字符", showsHere: "登录页面及其要求的代码会显示在这个浏览器中。", start: "开始登录",
  hub: "中心", hubHelp: "从 CLIProxyAPI 导入账号", connected: "已连接", check: "请检查中心连接", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "编辑", connect: "连接", connecting: "正在连接…",
  hubTitle: "连接中心", keyStays: "密钥仅保存在本机。", url: "中心 URL", key: "管理密钥", keepsKey: "留空保留原密钥",
  hubRemove: "Remove hub", hubRemoveTitle: "移除中心？", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
}
;
export const cw = EN;
