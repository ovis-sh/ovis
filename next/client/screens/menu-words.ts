import { language } from "../words.ts";

/** The words of the menus of a right click, which come after the first picture. Those today's Ovis has are the same here. */
const en = {
  newAgentTab: "New tab with agent…", earlier: "Earlier sessions…", newWorkspace: "New workspace", renameWorkspace: "Rename workspace", workspaceName: "Workspace name", fold: "Collapse", unfold: "Expand",
  closeGroup: "Close group", withWorktrees: (n: number) => `${n === 1 ? "The workspace of 1 worktree closes" : `The workspaces of ${n} worktrees close`} with it; the checkouts stay.`,
  closePanes: (n: number) => `Close tab (${n} panes)`, moveLeft: "Move tab left", moveRight: "Move tab right", moveOut: "Move to workspace…", moveTo: (tab: string) => `Move ${tab} to`, swap: "Swap with focused pane", bring: "Bring pane here…", bringTo: (pane: string) => `Bring a pane right of ${pane}`, closeOthers: "Close other tabs", closeRight: "Close tabs to the right",
  closeTabs: (n: number) => n === 1 ? "Close 1 tab?" : `Close ${n} tabs?`, closesTabs: (agents: number) => agents > 0 ? `${agents} of them ${agents === 1 ? "has" : "have"} an agent. Every agent and every command still running in them ends.` : "Every command still running in them ends.", close: "Close",
  tabName: "Tab name", paneName: "Pane name", clearName: "Clear pane name", save: "Save", openLink: "Open link", copyLink: "Copy link",
  newWorktree: "New worktree", openWorktree: "Open worktree…", deleteWorktree: "Delete worktree checkout…", deleteWhat: (name: string) => `Delete the checkout of ${name}?`,
  deletes: (folder: string) => `The folder at ${folder} is deleted and the workspace closes. The branch stays.`, delete: "Delete", deleting: "Deleting…", deleteAnyway: "Delete anyway",
  hasChanges: "It has changed or new files that are in no commit. They are lost if you delete it anyway.", maybeDeleted: "The PC did not answer. It may have been deleted all the same: look at the list first.",
};
type Words = typeof en;
const ko: Words = {
  newAgentTab: "에이전트로 새 탭…", earlier: "이전 세션…", newWorkspace: "새 워크스페이스", renameWorkspace: "워크스페이스 이름 바꾸기", workspaceName: "워크스페이스 이름", fold: "접기", unfold: "펼치기",
  closeGroup: "그룹 닫기", withWorktrees: (n) => `워크트리 워크스페이스 ${n}개도 함께 닫혀요. 체크아웃한 폴더는 남아요.`,
  closePanes: (n) => `탭 닫기 (패널 ${n}개)`, moveLeft: "탭을 왼쪽으로 이동", moveRight: "탭을 오른쪽으로 이동", moveOut: "워크스페이스로 이동…", moveTo: (tab) => `${tab} 이동 위치`, swap: "선택된 패널과 자리 바꾸기", bring: "여기로 패널 가져오기…", bringTo: (pane) => `${pane} 오른쪽으로 가져올 패널`, closeOthers: "다른 탭 닫기", closeRight: "오른쪽 탭 닫기",
  closeTabs: (n) => `탭 ${n}개를 닫을까요?`, closesTabs: (agents) => agents > 0 ? `그중 ${agents}개에 에이전트가 있어요. 그 안의 에이전트와 실행 중인 명령이 모두 끝나요.` : "그 안에서 실행 중인 명령이 모두 끝나요.", close: "닫기",
  tabName: "탭 이름", paneName: "패널 이름", clearName: "패널 이름 지우기", save: "저장", openLink: "링크 열기", copyLink: "링크 복사",
  newWorktree: "새 워크트리", openWorktree: "워크트리 열기…", deleteWorktree: "워크트리 체크아웃 삭제…", deleteWhat: (name) => `${name}의 체크아웃을 삭제할까요?`,
  deletes: (folder) => `${folder} 폴더가 삭제되고 워크스페이스가 닫힙니다. 브랜치는 남습니다.`, delete: "삭제", deleting: "삭제하는 중…", deleteAnyway: "그래도 삭제",
  hasChanges: "커밋하지 않은 변경이나 새 파일이 있습니다. 그래도 삭제하면 사라집니다.", maybeDeleted: "PC가 답하지 않았습니다. 이미 삭제됐을 수 있으니 목록을 먼저 확인하세요.",
};
export const words: Words = language === "ko" ? ko : en;
