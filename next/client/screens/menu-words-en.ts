
/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
;

const en = {
  pinWorkspace: "Pin workspace", unpinWorkspace: "Unpin workspace", pinAgent: "Pin agent", unpinAgent: "Unpin agent", moveToGroup: (group: string) => `Move to ${group}`, leaveGroup: (group: string) => `Remove from ${group}`, mute: "Mute alerts", unmute: "Unmute alerts", newWorkspace: "New workspace", sortWorkspaces: "Sort workspaces by name", rename: "Rename…", renamePc: "Rename PC", pcName: "PC name", connect: "Connect", disconnect: "Disconnect", hidePc: "Hide on this device",
  on: "On", cut: "Disconnected", byAddress: "by its address", byRelay: "through the relay", direct: "Direct connection", runtime: (name: string) => `Runtime: ${name}`,
  removePc: "Remove PC", removeWhat: (pc: string) => `Remove PC ${pc}?`, removes: "Removes this PC here. To end its access too, revoke it under Settings → PCs & devices on that PC.", renameWorkspace: "Rename workspace", workspaceName: "Workspace name", fold: "Collapse", unfold: "Expand",
  closeGroup: "Close group", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `The workspaces of ${n} worktrees close`} with it; the checkouts stay.`,
  closePanes: (n: number) => `Close tab (${n} panes)`, moveLeft: "Move tab left", moveRight: "Move tab right", moveOut: "Move to workspace…", moveTo: (tab: string) => `Move ${tab} to`, swap: "Swap with focused pane", bring: "Bring pane here…", bringTo: (pane: string) => `Bring a pane right of ${pane}`, pinTab: "Pin tab", unpinTab: "Unpin tab", closeOthers: "Close other tabs", closeRight: "Close tabs to the right",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "Every command still running in them ends.", closeThem: (n: number) => n === 1 ? "Close tab" : `Close ${n} tabs`,
  tabName: "Tab name", paneName: "Pane name", clearName: "Clear pane name", save: "Save", openLink: "Open link", copyLink: "Copy link",
  newWorktree: "New worktree", openWorktree: "Open worktree…", deleteWorktree: "Delete worktree checkout…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `The folder at ${folder} is deleted and the workspace closes. The branch stays.`, delete: "Delete", deleting: "Deleting…", deleteAnyway: "Delete anyway",
  hasChanges: "It has changed or new files that are in no commit. They are lost if you delete it anyway.", maybeDeleted: "The PC did not answer. It may have been deleted all the same: look at the list first.",
  closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `All ${n} terminals in it end`}, with the agents and programs that run there. Files and conversations stay.`, closing: "Closing…", maybeClosed: "No answer from the PC. It may be closed already.",
}
;
export type Words = typeof en;
export const words = en;
