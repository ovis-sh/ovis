
/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
;

const zh = {
  pinWorkspace: "固定工作区", unpinWorkspace: "取消固定工作区", pinAgent: "固定 Agent", unpinAgent: "取消固定 Agent", moveToGroup: (group: string) => `移至${group}`, leaveGroup: (group: string) => `从 ${group} 中删除`, mute: "静音提醒", unmute: "取消静音提醒", newWorkspace: "新建工作区", sortWorkspaces: "按名称排序工作区", rename: "重命名…", renamePc: "重命名电脑", pcName: "PC 名称", connect: "连接", disconnect: "断开连接", hidePc: "在此设备上隐藏",
  on: "已开启", cut: "已断开", byAddress: "通过地址", byRelay: "通过中继", direct: "直接连接", runtime: (name: string) => `Runtime: ${name}`,
  removePc: "移除 PC", removeWhat: (pc: string) => `Remove PC ${pc}?`, removes: "仅从这台 PC 移除。要同时取消它的访问权限，请在那台 PC 的 设置 → 电脑和设备 中撤销。", renameWorkspace: "重命名工作区", workspaceName: "工作区名称", fold: "折叠", unfold: "展开",
  closeGroup: "关闭分组", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `${n} 个工作树的工作区关闭`} with it; the checkouts stay.`,
  closePanes: (n: number) => `关闭选项卡（${n} 个窗格）`, moveLeft: "向左移动标签页", moveRight: "向右移动标签页", moveOut: "移动到工作区…", moveTo: (tab: string) => `将 ${tab} 移至`, swap: "与当前面板交换位置", bring: "将面板移到此处…", bringTo: (pane: string) => `在 ${pane} 右侧添加一个窗格`, pinTab: "固定标签页", unpinTab: "取消固定标签页", closeOthers: "关闭其他标签页", closeRight: "关闭右侧标签页",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "仍在其中运行的每个命令都会结束。", closeThem: (n: number) => n === 1 ? "Close tab" : `关闭 ${n} 个标签`,
  tabName: "标签页名称", paneName: "窗格名称", clearName: "清除面板名称", save: "保存", openLink: "打开链接", copyLink: "复制链接",
  newWorktree: "新建工作树", openWorktree: "打开工作树…", deleteWorktree: "删除工作树检出…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `${folder} 处的文件夹被删除并且工作区关闭。分支留下来。`, delete: "删除", deleting: "Deleting…", deleteAnyway: "仍然删除",
  hasChanges: "它已更改或未提交的新文件。如果您无论如何删除它们，它们就会丢失。", maybeDeleted: "电脑没有回答。它可能仍然被删除：首先查看列表。",
  closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `所有${n}个终端都结束`}, with the agents and programs that run there. Files and conversations stay.`, closing: "Closing…", maybeClosed: "PC 端没有应答。它可能已经关闭了。",
}
;
export const words = zh;
