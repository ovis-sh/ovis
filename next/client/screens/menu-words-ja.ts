
/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
;

const ja = {
  pinWorkspace: "ワークスペースを固定", unpinWorkspace: "ワークスペースの固定を解除", pinAgent: "エージェントを固定", unpinAgent: "エージェントの固定を解除", moveToGroup: (group: string) => `Move to ${group}`, leaveGroup: (group: string) => `Remove from ${group}`, mute: "通知をミュート", unmute: "通知のミュートを解除", newWorkspace: "新しいワークスペース", sortWorkspaces: "ワークスペースを名前順に並べ替え", rename: "名前を変更…", renamePc: "Rename PC", pcName: "PC 名", connect: "接続", disconnect: "切断", hidePc: "このデバイスで非表示",
  on: "オン", cut: "切断済み", byAddress: "アドレス経由", byRelay: "リレー経由", direct: "直接接続", runtime: (name: string) => `Runtime: ${name}`,
  removePc: "PC を削除", removeWhat: (pc: string) => `Remove PC ${pc}?`, removes: "この PC からだけ削除します。アクセスも止めるには、その PC の 設定 → PCとデバイス で取り消してください。", renameWorkspace: "ワークスペース名を変更", workspaceName: "ワークスペース名", fold: "折りたたむ", unfold: "展開",
  closeGroup: "グループを閉じる", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `The workspaces of ${n} worktrees close`} with it; the checkouts stay.`,
  closePanes: (n: number) => `Close tab (${n} panes)`, moveLeft: "タブを左に移動", moveRight: "タブを右に移動", moveOut: "ワークスペースへ移動…", moveTo: (tab: string) => `Move ${tab} to`, swap: "フォーカス中のペインと入れ替え", bring: "ここにペインを移動…", bringTo: (pane: string) => `Bring a pane right of ${pane}`, pinTab: "タブを固定", unpinTab: "タブの固定を解除", closeOthers: "ほかのタブを閉じる", closeRight: "右側のタブを閉じる",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "Every command still running in them ends.", closeThem: (n: number) => n === 1 ? "Close tab" : `Close ${n} tabs`,
  tabName: "タブ名", paneName: "ペイン名", clearName: "ペイン名をクリア", save: "保存", openLink: "リンクを開く", copyLink: "リンクをコピー",
  newWorktree: "新しいワークツリー", openWorktree: "ワークツリーを開く…", deleteWorktree: "ワークツリーのチェックアウトを削除…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `The folder at ${folder} is deleted and the workspace closes. The branch stays.`, delete: "削除", deleting: "Deleting…", deleteAnyway: "それでも削除",
  hasChanges: "It has changed or new files that are in no commit. They are lost if you delete it anyway.", maybeDeleted: "The PC did not answer. It may have been deleted all the same: look at the list first.",
  closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `All ${n} terminals in it end`}, with the agents and programs that run there. Files and conversations stay.`, closing: "Closing…", maybeClosed: "No answer from the PC. It may be closed already.",
}
;
export const words = ja;
