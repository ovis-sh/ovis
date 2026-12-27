import { language } from "./words.ts";

/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  accounts: "Accounts", signedIn: "Signed in", expired: "Expired", failed: "Failed", ofHub: "Hub", loading: "Loading…", unlisted: "Could not read this PC's accounts.", tryAgain: "Try again", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "Remove",
  removeBody: "Remove this account from Ovis? Its CLI sign-in and credentials stay on this PC, and Restore under Removed from Ovis brings it back.",
  removed: "Removed from Ovis", restore: "Restore", restoreOf: (name: string) => `Restore ${name}`,
  others: "Other accounts", add: "Add account", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "Provider", name: "Account name", nameRule: "Lowercase letters, numbers and hyphens", showsHere: "The sign-in page, and the code it asks for, show here in the browser.", start: "Start sign-in",
  hub: "Hub", hubHelp: "Import accounts from CLIProxyAPI", connected: "Connected", check: "Check the hub connection", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "Edit", connect: "Connect", connecting: "Connecting…",
  hubTitle: "Connect a hub", keyStays: "The key stays on this PC.", url: "Hub URL", key: "Management key", keepsKey: "Blank keeps the saved key",
  hubRemove: "Remove hub", hubRemoveTitle: "Remove hub?", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
};

const JA = {
  accounts: "アカウント", signedIn: "ログイン済み", expired: "期限切れ", failed: "失敗", ofHub: "ハブ", loading: "読み込み中…", unlisted: "Could not read this PC's accounts.", tryAgain: "もう一度試す", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "削除",
  removeBody: "このアカウントをOvisから削除しますか？CLIのログインと認証情報はこのPCに残り、「Ovisから削除済み」の「復元」で戻せます。",
  removed: "Ovisから削除済み", restore: "復元", restoreOf: (name: string) => `Restore ${name}`,
  others: "その他のアカウント", add: "アカウントを追加", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "プロバイダー", name: "アカウント名", nameRule: "英小文字、数字、ハイフン", showsHere: "ログインページと、そこで求められるコードはこのブラウザに表示されます。", start: "ログインを開始",
  hub: "ハブ", hubHelp: "CLIProxyAPIからアカウントを取り込む", connected: "接続済み", check: "ハブの接続を確認してください", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "編集", connect: "接続", connecting: "接続中…",
  hubTitle: "ハブを接続", keyStays: "キーはこのPCにのみ保存されます。", url: "ハブURL", key: "管理キー", keepsKey: "空欄なら保存済みキーを使用",
  hubRemove: "Remove hub", hubRemoveTitle: "ハブを削除しますか？", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
};

const ZH = {
  accounts: "账户", signedIn: "已登录", expired: "已过期", failed: "失败", ofHub: "中心", loading: "正在加载…", unlisted: "Could not read this PC's accounts.", tryAgain: "重试", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "移除",
  removeBody: "要从 Ovis 移除此账号吗？CLI 登录状态和凭据会保留在这台电脑上，可在“已从 Ovis 移除”中点击“恢复”找回。",
  removed: "已从 Ovis 移除", restore: "恢复", restoreOf: (name: string) => `Restore ${name}`,
  others: "其他账号", add: "添加账号", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "提供商", name: "账户名称", nameRule: "小写字母、数字和连字符", showsHere: "登录页面及其要求的代码会显示在这个浏览器中。", start: "开始登录",
  hub: "中心", hubHelp: "从 CLIProxyAPI 导入账号", connected: "已连接", check: "请检查中心连接", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "编辑", connect: "连接", connecting: "正在连接…",
  hubTitle: "连接中心", keyStays: "密钥仅保存在本机。", url: "中心 URL", key: "管理密钥", keepsKey: "留空保留原密钥",
  hubRemove: "Remove hub", hubRemoveTitle: "移除中心？", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
};

const KO: typeof EN = {
  accounts: "계정", signedIn: "로그인됨", expired: "만료됨", failed: "실패", ofHub: "허브", loading: "불러오는 중…", unlisted: "이 PC의 계정을 읽지 못했어요.", tryAgain: "다시 시도", changed: "그사이 바뀌어서 제거하지 않았어요. 지금 상태를 다시 읽었어요.", limitsOff: "요금제 한도를 표시하는 동안 여기에 나옵니다.",
  removeOf: (name) => `${name} 제거`, removeTitle: (name) => `${name} 계정을 제거할까요?`, remove: "제거",
  removeBody: "Ovis에서 이 계정을 제거할까요? CLI 로그인과 인증 정보는 이 PC에 그대로 남고, \"Ovis에서 제거됨\"의 복원으로 되돌릴 수 있습니다.",
  removed: "Ovis에서 제거됨", restore: "복원", restoreOf: (name) => `${name} 복원`,
  others: "다른 계정", add: "계정 추가", addHelp: "이 PC에 Claude나 Codex 계정을 하나 더 추가합니다. 다른 프로그램은 터미널에서 자체 명령으로 로그인하면 여기에 나옵니다.",
  provider: "제공업체", name: "계정 이름", nameRule: "영문 소문자, 숫자, 하이픈", showsHere: "로그인 페이지와 거기서 요구하는 코드가 이 브라우저에 표시됩니다.", start: "로그인 시작",
  hub: "허브", hubHelp: "CLIProxyAPI 계정 가져오기", connected: "연결됨", check: "허브 연결을 확인하세요", hubUnread: "이 PC의 허브를 읽지 못했어요.", keyUnsure: "PC가 답하지 않아 새 키가 저장됐는지 알 수 없어요. 키를 다시 입력하고 연결하세요.", edit: "수정", connect: "연결", connecting: "연결 중…",
  hubTitle: "허브 연결", keyStays: "키는 이 PC에만 저장돼요.", url: "허브 URL", key: "관리 키", keepsKey: "비워 두면 기존 키 유지",
  hubRemove: "허브 제거", hubRemoveTitle: "허브를 제거할까요?", hubRemoveBody: (url) => `${url}의 계정이 목록에서 사라져요. 허브 자체는 그대로예요.`,
};
export const cw = language === "ko" ? KO : language === "ja" ? JA : language === "zh" ? ZH : EN;
