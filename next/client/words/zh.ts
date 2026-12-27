import type { Words } from "../words.ts";
import type { Cuts } from "../../protocol/v1.ts";

export const words: Words = {
  connection: { connecting: "正在连接…", live: "已连接", lost: "无连接", signed_out: "无连接", off: "无连接", update: "要在这里查看，请更新那台电脑上的 Ovis", refused: "不再允许此电脑连接" }, tooOld: "那台电脑上的 Ovis 太旧，请先更新。",
  host: "主机", ways: { address: "地址" } as Readonly<Record<string, string>>, updateOvis: "更新 Ovis", updatesOvis: "正在更新那台电脑上的 Ovis…",
  signIn: "请先登录这台电脑。", openOvis: "打开 Ovis",
  workspaces: "工作区顺序", worktreesOf: (name: string) => `${name} 的工作树`, agentsOf: (name: string) => `${name} 的 Agent`, agents: "Agent", hideList: "隐藏工作区列表", showList: "显示工作区列表", listWidth: "列表宽度。拖动调整，双击恢复", agentsHeight: "Agent 区域高度。拖动调整，双击恢复", nothingOpen: "这台电脑上没有打开任何内容。",
  nothingFound: "未找到内容。", search: "搜索", searchOvis: "搜索 Ovis", clearSearch: "清除搜索", settings: "设置", back: "返回", backWaiting: (n: number) => `返回（其他位置有 ${n} 项等待）`,
  question: "问题", done: "完成", stopped: "因错误停止", terminal: "终端", chat: "聊天", notHandedOver: "未送达", unsent: "尚未发送",
  onlyWatches: "此设备只能查看。", collie: "柯利",
  justNow: "刚刚", ago: (time: string) => `${time}前`,
  minutes: (n: number) => `${n}分钟`, hours: (n: number) => `${n}小时`, days: (n: number) => `${n}天`,
  working: "工作中", background: "后台", pinned: "已固定", groups: { blocked: "需回应", done: "完成", working: "工作中", unknown: "状态未知", idle: "就绪" }, noGroup: "无分组", helpersOf: (name: string) => `${name} 的 Helper`,
  pcs: "PC", pcsNow: (name: string) => `PC：${name}`, addPc: "添加 PC", managePcs: "管理 PC", otherPcs: "应用中的其他 PC", sortAgents: "排序 Agent",
  muted: "提醒已静音", planOf: (done: number, total: number) => `计划：完成 ${done}/${total}`, detached: "游离 HEAD",
  orders: { state: "优先级", workspace: "按工作区分组", waiting: "等待的优先", activity: "按活动", name: "名称" },
  gone: "此终端已关闭。", pick: "请在左侧选择 Agent。", noneOpen: "这台电脑上没有打开任何内容。", toLast: "打开上次的内容",
  more: "更多", chosen: "已选择", nextWaiting: "打开下一个等待中的内容", toFace: { terminal: "切换到终端", chat: "切换到聊天" }, copyLink: "复制链接", openInOld: "在旧版 Ovis 中打开", toEarlier: "返回旧页面",
  pullRequests: "拉取请求", pulls: (n: number, state: string) => `${n} 个拉取请求，首项：${state}`, pullState: { failing: "检查失败", changes: "需要修改", pending: "正在检查", open: "打开", draft: "草稿", other: "状态未知", merged: "已合并", closed: "已关闭" },
  needYou: (n: number) => n === 1 ? "有 1 项需要处理" : `${n} 项需要处理`,
  // an answer
  sending: "正在发送…", answerGone: "太晚了，问题已经消失，没有输入任何内容。", dismiss: "关闭",
  // the chat
  loading: "正在读取对话…", tryAgain: "重试",
  toEnd: "转到最新",
  seconds: (n: number) => `${n}秒`, needsYou: "需回应", atComputer: "请在电脑上完成此操作。", showIt: "显示", wrap: "自动换行",
  copy: "复制", copied: "已复制",
  // the composer
  attach: "附加文件", send: "发送",
  showMore: "显示更多",
  edit: "编辑", cancel: "取消",
  alerts: "此设备上的提醒", alertsNow: (now: "on" | "page" | "here" | "off"): string => ({ on: "已开启", page: "Ovis 打开时", here: "在应用内开启", off: "关闭" })[now], alertsOn: "提醒已开启。", alertsOff: "提醒已关闭。", alertsAgain: "再次点击也会关闭应用内提醒。", alertsBlocked: "此浏览器不允许 Ovis 发送提醒。", alertsFailed: "无法开启提醒。",
  // files and what changed
  files: "文件", changes: "已更改的文件", opening: "正在打开…", notLoaded: "Ovis 的此部分未能加载。",
  what: { new: "新建", added: "新增", changed: "已更改", renamed: "已重命名", deleted: "已删除", conflict: "冲突中" },
  copyAll: "全部复制",
  changedFiles: (n: number) => `已更改的文件 ${n}`,
  // new work
  newWork: "新建工作", installAgent: "安装代理", connectPhone: "连接手机", newAgentTab: "用 Agent 新建标签页…", startedAndGone: "已启动，但找不到终端。它可能立即结束了。",
  closeWorkspace: "关闭工作区", closeWhat: (name: string, _what: "workspace" | "tab" | "pane") => `要关闭 ${name} 吗？`,
  close: "关闭",
  webPage: "网页",
  quickReplies: ["继续", "是", "否", "提交并推送", "重试"],
  // tabs and splits
  tab: (n: number) => `标签页 ${n}`, newTab: "新建标签页", moreTabs: (n: number) => `其他 ${n} 个标签页`, renameTab: "重命名标签页", closeTab: "关闭标签页", closePane: "关闭面板", renamePane: "重命名窗格", splitRight: "向右拆分", splitDown: "向下拆分", zoomPane: "放大窗格", unzoomPane: "取消放大", resizeSplit: "调整分割边界",
  tabActions: (name: string) => `${name} 的操作`, paneActions: (name: string) => `${name} 的窗格操作`, notDone: "未完成。", maybeDone: "PC 没有响应，但操作可能已完成。",
  losesUnsent: "那里还有尚未发送的内容，关闭后会丢失。",
  cuts: {
    works: "Agent 正在工作。关闭后，正在进行的工作和命令都会结束。", asks: "Agent 正在等待你的回答。关闭后会一起结束。",
    unknown: "无法确定 Agent 正在做什么。关闭后，运行中的命令也会结束。", goes_on: "Agent 启动的工作仍在运行，或会自动继续。关闭后会结束。",
    not_found_again: "在较早的会话中找不到此对话，关闭后无法继续。",
  } satisfies Record<Cuts, string>,
  closesPinned: (pane: boolean): string => pane ? "这是固定标签页的最后一个窗格，会随之关闭。" : "这是固定标签页。",
  closesWorkspace: (name: string) => `${name} 的最后一个标签页。工作区会关闭，其中的工作也会结束。`,
};
