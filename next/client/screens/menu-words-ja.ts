
/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
;

const ja = {
  pinWorkspace: "ワークスペースを固定", unpinWorkspace: "ワークスペースの固定を解除", pinAgent: "エージェントを固定", unpinAgent: "エージェントの固定を解除", moveToGroup: (group: string) => `${group} に移動`, leaveGroup: (group: string) => `${group} から削除`, mute: "通知をミュート", unmute: "通知のミュートを解除", newWorkspace: "新しいワークスペース", sortWorkspaces: "ワークスペースを名前順に並べ替え", rename: "名前を変更…", renamePc: "PCの名前を変更する", pcName: "PC 名", connect: "接続", disconnect: "切断", hidePc: "このデバイスで非表示",
  on: "オン", cut: "切断済み", byAddress: "アドレス経由", byRelay: "リレー経由", direct: "直接接続", runtime: (name: string) => `Runtime: ${name}`,
  removePc: "PC を削除", removeWhat: (pc: string) => `Remove PC ${pc}?`, removes: "この PC からだけ削除します。アクセスも止めるには、その PC の 設定 → PCとデバイス で取り消してください。", renameWorkspace: "ワークスペース名を変更", workspaceName: "ワークスペース名", fold: "折りたたむ", unfold: "展開",
  closeGroup: "グループを閉じる", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `${n} ワークツリーのワークスペースが閉じられます`} with it; the checkouts stay.`,
  closePanes: (n: number) => `タブを閉じる (${n} ペイン)`, moveLeft: "タブを左に移動", moveRight: "タブを右に移動", moveOut: "ワークスペースへ移動…", moveTo: (tab: string) => `${tab} を次の場所に移動します`, swap: "フォーカス中のペインと入れ替え", bring: "ここにペインを移動…", bringTo: (pane: string) => `ペインを ${pane} の右に移動します`, pinTab: "タブを固定", unpinTab: "タブの固定を解除", closeOthers: "ほかのタブを閉じる", closeRight: "右側のタブを閉じる",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "それらの中でまだ実行中のすべてのコマンドは終了します。", closeThem: (n: number) => n === 1 ? "Close tab" : `${n} 個のタブを閉じます`,
  tabName: "タブ名", paneName: "ペイン名", clearName: "ペイン名をクリア", save: "保存", openLink: "リンクを開く", copyLink: "リンクをコピー",
  newWorktree: "新しいワークツリー", openWorktree: "ワークツリーを開く…", deleteWorktree: "ワークツリーのチェックアウトを削除…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `${folder} のフォルダーが削除され、ワー​​クスペースが閉じます。支店はそのままです。`, delete: "削除", deleting: "Deleting…", deleteAnyway: "それでも削除",
  hasChanges: "変更されたファイル、またはコミットされていない新しいファイルがあります。いずれにしても削除すると、それらは失われます。", maybeDeleted: "PCは応答しませんでした。削除されている可能性もありますので、まずリストを見てください。",
  closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `その中のすべての ${n} 端子が終了します`}, with the agents and programs that run there. Files and conversations stay.`, closing: "Closing…", maybeClosed: "PCから応答がありません。もう閉店しているかもしれません。",
}
;
export const words = ja;
