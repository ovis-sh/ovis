import type { SettingsWords } from "./en.ts";

export const words: SettingsWords = {
  close: "설정 닫기", back: "설정으로 돌아가기", otherSettings: "다른 설정",
  watchOnly: "이 기기는 보기만 할 수 있습니다. 모든 기기에 적용되는 설정은 여기서 바꿀 수 없습니다.",
  saveFailed: "서버에 아직 저장되지 않았습니다. 이 페이지를 새로 고치거나 닫으면 변경이 취소될 수 있습니다.",
  saving: "변경을 서버로 보내는 중…", retry: "다시 시도", discard: "취소", reload: "앱 새로 고침",
  reloadLanguage: "언어 변경을 적용하려면 새로 고치세요.", reloadUsage: "사용량이 아직 보이지 않으면 새로 고쳐 불러오세요.",
  nextTerminal: "바꾼 뒤에 연 터미널부터 적용됩니다.", default: "기본값", reset: "재설정", off: "끄기",
  groups: { appearance: "모양", chat: "채팅", terminal: "터미널", alerts: "알림", shortcuts: "단축키", agents: "에이전트", permissions: "권한", models: "모델", usage: "사용량", runtime: "런타임", devices: "PC와 기기", github: "GitHub", experimental: "실험 기능", about: "정보" },
  sections: { typography: "타이포그래피", conversation: "대화", composer: "입력창", quickReplies: "빠른 답장", files: "파일", keyBar: "키 바", alertsFrom: "알림을 보낼 PC", agents: "에이전트", connections: "연결" },
  themes: { amber: "앰버", charcoal: "차콜", codex: "Codex", catppuccin: "Catppuccin", "catppuccin-latte": "Catppuccin Latte", "tokyo-night": "Tokyo Night", "tokyo-night-day": "Tokyo Night Day" },
  appearance: {
    theme: "테마", dark: "어둡게", light: "밝게", system: "시스템", darkTheme: "어두운 화면 색상", lightTheme: "밝은 화면 색상", showDark: "다크 테마 보기", showLight: "라이트 테마 보기",
    uiFontSize: "인터페이스 글자 크기", uiFont: "인터페이스 글꼴", uiFontCustom: "직접 입력한 인터페이스 글꼴", custom: "직접 입력", terminalFont: "터미널 글꼴",
    terminalLineHeight: "터미널 줄 간격", chatFont: "채팅 글꼴", fileFontSize: "파일 글자 크기", density: "밀도", comfortable: "여유", compact: "촘촘",
    language: "언어", oldOnly: (language) => `${language} (이전 Ovis만)`, pcLoad: "PC 상태", showUsage: "요금제 사용량 표시", dec: (label) => `${label} 줄이기`, inc: (label) => `${label} 키우기`,
  },
  chat: {
    defaultView: "패널을 열 때 보기", auto: "자동", chat: "채팅", terminal: "터미널", thinking: "생각 표시", hidden: "숨김", folded: "접어서", expanded: "펼쳐서",
    width: "채팅 너비", narrow: "좁게", wide: "넓게", full: "전체", keepScreenOn: "화면 켜짐 유지", enterSends: "Enter로 보내기", returnNewLine: "Return으로 줄바꿈",
    composerButtons: "입력칸 버튼", artifacts: "생성한 페이지 목록 (Claude Code)", suggestion: "제안", longPaste: "긴 붙여넣기를 파일로 첨부", showReplies: "빠른 답장 표시",
    addReply: "답장 추가", restoreReplies: "기본값으로 되돌리기", reply: (n) => `빠른 답장 ${n}`, removeReply: (n) => `빠른 답장 ${n} 삭제`, wrapCode: "긴 줄 바꿈",
  },
  terminal: {
    inputMode: "터미널 입력 방식", direct: "직접 입력", line: "입력창", displayMode: "터미널 표시 방식", fit: "화면에 맞춤", wrap: "화면 폭에 맞춰 줄바꿈", original: "원래 폭으로 보기",
    secretField: "비밀번호 칸", wheelSpeed: "휠 스크롤 속도", scrollback: "스크롤백", mb: (n) => `${n}MB`, renderer: "터미널 그리기", auto: "자동",
    webgl2: "GPU(WebGL2)", dom: "페이지 글자(DOM)", barStyle: "키 바 모양", lean: "간결", basic: "기본", editKeyBar: "키 바 편집", herdrAlong: "터미널의 herdr와 같이 쓰기",
    keyboardOnRequest: "터미널을 눌러도 키보드 안 열기", foldBar: "입력창에서는 키 바 숨기기", doubleTapPaste: "터미널을 두 번 탭해 붙여넣기",
    haptics: "키를 누를 때 진동", attachButton: "파일 첨부 버튼", clipboard: "패널에서 클립보드로 복사", images: "터미널에 그림 표시", codexDrag: "Codex에서 드래그로 기록 선택",
  },
  alerts: {
    device: "이 기기의 알림", turnOn: "알림 켜기", turnOff: "끄기", httpsOnly: "푸시 알림은 HTTPS 또는 localhost가 필요하고, iPhone에서는 홈 화면 앱이어야 합니다.",
    denied: "브라우저 설정에서 알림을 허용한 뒤 다시 시도하세요.", when: "이럴 때 알림", question: "응답 필요", permission: "권한 필요",
    longDone: "1분 이상 작업 완료", anyDone: "작업 끝날 때마다", workers: "다른 에이전트가 맡긴 작업 완료", error: "오류로 멈춤", sound: "알림 소리 재생", fromPc: (name) => `${name}의 알림 받기`,
  },
  shortcuts: {
    editInOther: "단축키 편집은 다른 설정에서 열기",
    names: {
      waiting: "다음 응답 필요 패널 열기", search: "명령 팔레트", face: "채팅 / 터미널 전환", quote: "메시지에 인용", find: "터미널에서 찾기", mine: "위의 내 말로",
      write: "패널 입력창 포커스", up: "패널 위로 스크롤", down: "패널 아래로 스크롤", list: "사이드바 토글", begin: "새 워크스페이스", settings: "설정", tabBefore: "이전 탭", tabAfter: "다음 탭",
      paneBefore: "이전 패널", paneAfter: "다음 패널", workspaceBefore: "이전 워크스페이스", workspaceAfter: "다음 워크스페이스", agentBefore: "이전 에이전트", agentAfter: "다음 에이전트",
      newTab: "새 탭", renameTab: "탭 이름 바꾸기", splitRight: "패널을 오른쪽으로 분할", splitDown: "패널을 아래로 분할", zoom: "패널 확대 또는 해제", closePane: "패널 닫기", closeTab: "탭 닫기", reopen: "닫은 패널 다시 열기",
    },
  },
  about: {
    version: "Ovis", runtime: "터미널 런타임", running: (v) => `${v} 실행 중`,
    website: "웹사이트", openSite: "ovis.sh 열기", source: "소스 코드", starGithub: "GitHub에서 Star 누르기", community: "질문과 대화", joinDiscord: "디스코드 참여",
  },
};
