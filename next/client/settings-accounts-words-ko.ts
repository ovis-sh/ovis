import type { cw as english } from "./settings-accounts-words-en.ts";
type Words = typeof english;
/** What only the accounts and their hub say in the settings, in today's words. */
const KO: Words = {
  accounts: "계정", signedIn: "로그인됨", expired: "만료됨", failed: "실패", ofHub: "허브", loading: "불러오는 중…", unlisted: "이 PC의 계정을 읽지 못했어요.", tryAgain: "다시 시도", changed: "그사이 바뀌어서 제거하지 않았어요. 지금 상태를 다시 읽었어요.", limitsOff: "요금제 한도를 표시하는 동안 여기에 나옵니다.",
  removeOf: (name) => `${name} 제거`, removeTitle: (name) => `${name} 계정을 제거할까요?`, remove: "제거",
  removeBody: "Ovis에서 이 계정을 제거할까요? CLI 로그인과 인증 정보는 이 PC에 그대로 남고, \"Ovis에서 제거됨\"의 복원으로 되돌릴 수 있습니다.",
  removed: "Ovis에서 제거됨", restore: "복원", restoreOf: (name) => `${name} 복원`,
  others: "다른 계정", add: "계정 추가", addHelp: "이 PC에 Claude나 Codex 계정을 하나 더 추가합니다. 다른 프로그램은 터미널에서 자체 명령으로 로그인하면 여기에 나옵니다.",
  provider: "제공업체", name: "계정 이름", nameRule: "영문 소문자, 숫자, 하이픈", showsHere: "로그인 페이지와 거기서 요구하는 코드가 이 브라우저에 표시됩니다.", start: "로그인 시작",
  hub: "허브", hubHelp: "CLIProxyAPI 계정 가져오기", connected: "연결됨", check: "허브 연결을 확인하세요", hubUnread: "이 PC의 허브를 읽지 못했어요.", keyUnsure: "PC가 답하지 않아 새 키가 저장됐는지 알 수 없어요. 키를 다시 입력하고 연결하세요.", edit: "수정", connect: "연결", connecting: "연결 중…",
  hubTitle: "허브 연결", keyStays: "키는 이 PC에만 저장돼요.", url: "허브 URL", key: "관리 키", keepsKey: "비워 두면 기존 키 유지",
  hubRemove: "허브 제거", hubRemoveTitle: "허브를 제거할까요?", hubRemoveBody: (url) => `${url}의 계정이 목록에서 사라져요. 허브 자체는 그대로예요.`,
}
;
export const cw = KO;
