/**
 * Chinese for the keys only the one-time move suggestion uses: components/MoveSuggestion.tsx.
 * Register and fixed terms follow ../i18n.zh.ts; a key another feature also uses goes there.
 */
export const MOVE_SUGGESTION_ZH: Record<string, string> = {
  "herdr-core uses several times less CPU and keys respond faster. Move this PC's terminals and agents to it?": "herdr-core 的 CPU 占用只有几分之一，按键响应也更快。要把这台 PC 的终端和 Agent 迁移过去吗？",
  "Move…|move suggestion": "迁移…",
  "herdr-core is installed, but the move is not offered yet. Try it from Settings → Runtime.": "herdr-core 已安装，但暂时还不能迁移。请在设置 → 运行时中再试。",
  "Move to herdr-core?": "迁移到 herdr-core？",
  "Moves": "会迁移",
  "Workspaces, tabs and splits": "工作区、标签页和分屏",
  "Your terminals and agents, recreated on herdr-core": "终端和 Agent 会在 herdr-core 上重新创建",
  "Terminals, as new shells in the same folders: {count}": "终端（在同一文件夹中以新的 Shell 打开）：{count} 个",
  "Agents, closed in herdr and reopened on herdr-core where Ovis can: {names}": "Agent（在 herdr 中关闭，尽可能在 herdr-core 中重新打开）：{names}",
  "Stays behind": "不会迁移",
  "Scrollback (earlier output)": "滚动记录（之前的终端输出）",
  "Programs running in a shell": "Shell 中运行的程序",
  "Busy agents and running commands: the move waits until they finish.": "正在工作的 Agent 和正在运行的命令：迁移会等它们结束。",
  "An agent with a draft in its input, or one Ovis cannot close, waits for you to close it.": "输入框里有草稿的 Agent，或 Ovis 无法关闭的 Agent，会等你自己关闭。",
  "Settings → Runtime shows the wait.": "可在设置 → 运行时中查看等待状态。",
  "First installs herdr-core {version} into ~/.local/bin.": "先将 herdr-core {version} 安装到 ~/.local/bin。",
  "To go back, switch to herdr in Settings → Runtime. That changes which engine Ovis shows: it does not move terminals back or reopen the agents the move closed.": "要撤回，请在设置 → 运行时中切换到 herdr。这只会改变 Ovis 显示的引擎，不会把终端移回去，也不会重新打开迁移时关闭的 Agent。",
  "Move to herdr-core": "迁移到 herdr-core",
};
