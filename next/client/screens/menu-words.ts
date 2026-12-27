import { language } from "../words.ts";

/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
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
};
type Words = typeof en;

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
};

const zh = {
  pinWorkspace: "固定工作区", unpinWorkspace: "取消固定工作区", pinAgent: "固定 Agent", unpinAgent: "取消固定 Agent", moveToGroup: (group: string) => `Move to ${group}`, leaveGroup: (group: string) => `Remove from ${group}`, mute: "静音提醒", unmute: "取消静音提醒", newWorkspace: "新建工作区", sortWorkspaces: "按名称排序工作区", rename: "重命名…", renamePc: "Rename PC", pcName: "PC 名称", connect: "连接", disconnect: "断开连接", hidePc: "在此设备上隐藏",
  on: "已开启", cut: "已断开", byAddress: "通过地址", byRelay: "通过中继", direct: "直接连接", runtime: (name: string) => `Runtime: ${name}`,
  removePc: "移除 PC", removeWhat: (pc: string) => `Remove PC ${pc}?`, removes: "仅从这台 PC 移除。要同时取消它的访问权限，请在那台 PC 的 设置 → 电脑和设备 中撤销。", renameWorkspace: "重命名工作区", workspaceName: "工作区名称", fold: "折叠", unfold: "展开",
  closeGroup: "关闭分组", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `The workspaces of ${n} worktrees close`} with it; the checkouts stay.`,
  closePanes: (n: number) => `Close tab (${n} panes)`, moveLeft: "向左移动标签页", moveRight: "向右移动标签页", moveOut: "移动到工作区…", moveTo: (tab: string) => `Move ${tab} to`, swap: "与当前面板交换位置", bring: "将面板移到此处…", bringTo: (pane: string) => `Bring a pane right of ${pane}`, pinTab: "固定标签页", unpinTab: "取消固定标签页", closeOthers: "关闭其他标签页", closeRight: "关闭右侧标签页",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "Every command still running in them ends.", closeThem: (n: number) => n === 1 ? "Close tab" : `Close ${n} tabs`,
  tabName: "标签页名称", paneName: "窗格名称", clearName: "清除面板名称", save: "保存", openLink: "打开链接", copyLink: "复制链接",
  newWorktree: "新建工作树", openWorktree: "打开工作树…", deleteWorktree: "删除工作树检出…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `The folder at ${folder} is deleted and the workspace closes. The branch stays.`, delete: "删除", deleting: "Deleting…", deleteAnyway: "仍然删除",
  hasChanges: "It has changed or new files that are in no commit. They are lost if you delete it anyway.", maybeDeleted: "The PC did not answer. It may have been deleted all the same: look at the list first.",
  closesAll: (n: number) => `${n === 1 ? "The terminal in it ends" : `All ${n} terminals in it end`}, with the agents and programs that run there. Files and conversations stay.`, closing: "Closing…", maybeClosed: "No answer from the PC. It may be closed already.",
};

const ko: Words = {
  pinWorkspace: "워크스페이스 고정", unpinWorkspace: "워크스페이스 고정 해제", pinAgent: "에이전트 고정", unpinAgent: "에이전트 고정 해제", moveToGroup: (group) => `${group}(으)로 옮기기`, leaveGroup: (group) => `${group}에서 빼기`, mute: "알림 끄기", unmute: "알림 켜기", newWorkspace: "새 워크스페이스", sortWorkspaces: "워크스페이스 이름순 정렬", rename: "이름 바꾸기…", renamePc: "PC 이름 바꾸기", pcName: "PC 이름", connect: "연결", disconnect: "연결 끊기", hidePc: "이 기기에서 숨기기",
  on: "켜짐", cut: "연결 끊김", byAddress: "주소로 연결", byRelay: "릴레이 경유", direct: "직접 연결", runtime: (name) => `런타임: ${name}`,
  removePc: "PC 제거", removeWhat: (pc) => `${pc} PC를 제거할까요?`, removes: "이 PC에서만 지웁니다. 접근까지 끊으려면 그 PC의 설정 → PC와 기기에서 취소하세요.", renameWorkspace: "워크스페이스 이름 바꾸기", workspaceName: "워크스페이스 이름", fold: "접기", unfold: "펼치기",
  closeGroup: "그룹 닫기", withWorktrees: (n) => `워크트리 워크스페이스 ${n}개도 함께 닫혀요. 체크아웃한 폴더는 남아요.`,
  closePanes: (n) => `탭 닫기 (패널 ${n}개)`, moveLeft: "탭을 왼쪽으로 이동", moveRight: "탭을 오른쪽으로 이동", moveOut: "워크스페이스로 이동…", moveTo: (tab) => `${tab} 이동 위치`, swap: "선택된 패널과 자리 바꾸기", bring: "여기로 패널 가져오기…", bringTo: (pane) => `${pane} 오른쪽으로 가져올 패널`, pinTab: "탭 고정", unpinTab: "탭 고정 해제", closeOthers: "다른 탭 닫기", closeRight: "오른쪽 탭 닫기",
  closeTabs: (n) => `탭 ${n}개를 닫을까요?`, closesTabs: (agents) => agents > 0 ? `그중 ${agents}개에 에이전트가 있어요. 그 안의 에이전트와 실행 중인 명령이 모두 끝나요.` : "그 안에서 실행 중인 명령이 모두 끝나요.", closeThem: (n) => n === 1 ? "탭 닫기" : `탭 ${n}개 닫기`,
  tabName: "탭 이름", paneName: "패널 이름", clearName: "패널 이름 지우기", save: "저장", openLink: "링크 열기", copyLink: "링크 복사",
  newWorktree: "새 워크트리", openWorktree: "워크트리 열기…", deleteWorktree: "워크트리 체크아웃 삭제…", deleteWhat: (name) => `${name}의 체크아웃을 삭제할까요?`,
  deletes: (folder) => `${folder} 폴더가 삭제되고 워크스페이스가 닫힙니다. 브랜치는 남습니다.`, delete: "삭제", deleting: "삭제하는 중…", deleteAnyway: "그래도 삭제",
  hasChanges: "커밋하지 않은 변경이나 새 파일이 있습니다. 그래도 삭제하면 사라집니다.", maybeDeleted: "PC가 답하지 않았습니다. 이미 삭제됐을 수 있으니 목록을 먼저 확인하세요.",
  closesAll: (n) => `안에 있는 터미널 ${n}개와 거기서 돌던 에이전트, 프로그램이 모두 끝나요. 파일과 대화 기록은 남아요.`, closing: "닫는 중…", maybeClosed: "PC가 답하지 않았어요. 이미 닫혔을 수도 있어요.",
};
export const words: Words = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;
