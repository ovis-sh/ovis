/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "账户", signedIn: "已登录", expired: "已过期", failed: "失败", ofHub: "中心", loading: "正在加载…", unlisted: "无法读取这台电脑的帐户。", tryAgain: "重试", changed: "同时它也发生了变化，所以没有删除任何内容。现在的情况就是这样。", limitsOff: "它们列于此处，同时显示计划限制。",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "移除",
  removeBody: "要从 Ovis 移除此账号吗？CLI 登录状态和凭据会保留在这台电脑上，可在“已从 Ovis 移除”中点击“恢复”找回。",
  removed: "已从 Ovis 移除", restore: "恢复", restoreOf: (name: string) => `Restore ${name}`,
  others: "其他账号", add: "添加账号", addHelp: "此电脑上的另一个 Claude 或 Codex 帐户。任何其他程序在终端中使用自己的命令登录，然后在此处列出。",
  provider: "提供商", name: "账户名称", nameRule: "小写字母、数字和连字符", showsHere: "登录页面及其要求的代码会显示在这个浏览器中。", start: "开始登录",
  hub: "中心", hubHelp: "从 CLIProxyAPI 导入账号", connected: "已连接", check: "请检查中心连接", hubUnread: "无法读取这台电脑的集线器。", keyUnsure: "PC 没有回复，因此不知道它是否保存了新密钥。输入密钥并再次连接。", edit: "编辑", connect: "连接", connecting: "正在连接…",
  hubTitle: "连接中心", keyStays: "密钥仅保存在本机。", url: "中心 URL", key: "管理密钥", keepsKey: "留空保留原密钥",
  hubRemove: "拆下轮毂", hubRemoveTitle: "移除中心？", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
}
;
export const cw = EN;
