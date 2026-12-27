import { language } from "./words.ts";

/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "Accounts", signedIn: "Signed in", expired: "Expired", failed: "Failed", ofHub: "Hub", loading: "Loading…", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "Remove",
  removeBody: "Remove this account from Ovis? Its CLI sign-in and credentials stay on this PC, and Restore under Removed from Ovis brings it back.",
  removed: "Removed from Ovis", restore: "Restore", restoreOf: (name: string) => `Restore ${name}`,
  others: "Other accounts", add: "Add account", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "Provider", name: "Account name", nameRule: "Lowercase letters, numbers and hyphens", showsHere: "The sign-in page, and the code it asks for, show here in the browser.", start: "Start sign-in",
  hub: "Hub", hubHelp: "Import accounts from CLIProxyAPI", connected: "Connected", check: "Check the hub connection", hubFailed: "Hub request failed", edit: "Edit", connect: "Connect", connecting: "Connecting…",
  hubTitle: "Connect a hub", keyStays: "The key stays on this PC.", url: "Hub URL", key: "Management key", keepsKey: "Blank keeps the saved key",
  hubRemove: "Remove hub", hubRemoveTitle: "Remove hub?", hubRemoveBody: "Its accounts disappear from this list. The hub itself is not changed.",
};
const KO: typeof EN = {
  accounts: "계정", signedIn: "로그인됨", expired: "만료됨", failed: "실패", ofHub: "허브", loading: "불러오는 중…", limitsOff: "요금제 한도를 표시하는 동안 여기에 나옵니다.",
  removeOf: (name) => `${name} 제거`, removeTitle: (name) => `${name} 계정을 제거할까요?`, remove: "제거",
  removeBody: "Ovis에서 이 계정을 제거할까요? CLI 로그인과 인증 정보는 이 PC에 그대로 남고, \"Ovis에서 제거됨\"의 복원으로 되돌릴 수 있습니다.",
  removed: "Ovis에서 제거됨", restore: "복원", restoreOf: (name) => `${name} 복원`,
  others: "다른 계정", add: "계정 추가", addHelp: "이 PC에 Claude나 Codex 계정을 하나 더 추가합니다. 다른 프로그램은 터미널에서 자체 명령으로 로그인하면 여기에 나옵니다.",
  provider: "제공업체", name: "계정 이름", nameRule: "영문 소문자, 숫자, 하이픈", showsHere: "로그인 페이지와 거기서 요구하는 코드가 이 브라우저에 표시됩니다.", start: "로그인 시작",
  hub: "허브", hubHelp: "CLIProxyAPI 계정 가져오기", connected: "연결됨", check: "허브 연결을 확인하세요", hubFailed: "허브 요청에 실패했어요", edit: "수정", connect: "연결", connecting: "연결 중…",
  hubTitle: "허브 연결", keyStays: "키는 이 PC에만 저장돼요.", url: "허브 URL", key: "관리 키", keepsKey: "비워 두면 기존 키 유지",
  hubRemove: "허브 제거", hubRemoveTitle: "허브를 제거할까요?", hubRemoveBody: "허브 계정이 목록에서 사라져요. 허브 자체는 그대로예요.",
};
export const cw = language === "ko" ? KO : EN;
