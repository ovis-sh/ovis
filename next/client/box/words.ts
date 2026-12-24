import { language, t as all } from "../words.ts";

/** Of all of it a little more, so that a part is not said to be all. */
const megabytes = (bytes: number, round: (n: number) => number): string => `${round(bytes / 2 ** 20 * 10) / 10} MB`;

/** The words of the boxes: files, what changed, a page of the PC, fetched with it. */
const en = {
  findFile: "Find a file by its name", newFile: "New file", newFolder: "New folder", make: "Make", nameOfNew: "Name, or folder/name", showHidden: "Show hidden files", hideHidden: "Hide hidden files", onlyHidden: "Only hidden files",
  notMade: "This could not be made.", noneNamed: "No matching files.", severalNamed: (name: string) => `Several files are named ${name}:`, moreNamed: "There are more.", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "Empty",
  openFile: (name: string) => `Open ${name}`, notCommitted: "Not committed", wholeBranch: "Whole branch", nothingChanged: "Nothing has changed.", reading: "Read", source: "Source", noWrap: "Do not wrap lines",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`,
  copyPath: "Copy path", download: "Download", openAlone: "Open in a tab of its own", notShown: "Ovis cannot show this file.", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "Saved to Downloads.", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "Update the Ovis app to download files.", failed: "Could not save the file." },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "Pick a line to add a note.",
  pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "Add a note", note: "Note", aboutThisLine: "What should the agent know about this line?", addToMessage: "Add to next message",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "This note could not be saved on this device.", pin: "Keep it here", unpin: "Do not keep it here",
  widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.",
  notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, save: "Save", saving: "Saving…",
  notSaved: "Not saved.", dropEdit: "Drop what you changed?", changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "Yours", onThePc: "On the PC",
  fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "Go on editing", helper: "Helper",
};
type Words = typeof en;

const ko: Words = {
  findFile: "파일 이름으로 찾기", newFile: "새 파일", newFolder: "새 폴더", make: "만들기", nameOfNew: "이름, 또는 폴더/이름", showHidden: "숨김 파일 보기", hideHidden: "숨김 파일 숨기기", onlyHidden: "숨김 파일만 있음", notMade: "만들지 못했어요.", noneNamed: "맞는 파일이 없어요.", severalNamed: (name) => `이름이 ${name}인 파일이 여러 개예요:`, moreNamed: "더 있어요.",
  bestNamed: (n) => `가장 잘 맞는 ${n}개까지만 봐요. 이름을 더 적어 보세요.`, emptyFolder: "비어 있음", openFile: (name) => `${name} 열기`, notCommitted: "커밋 전", wholeBranch: "브랜치 전체", nothingChanged: "바뀐 것이 없어요.", reading: "읽기", source: "원문",
  onlyBeginning: (here, all) => `전체 ${megabytes(all, Math.ceil)} 중 처음 ${megabytes(here, Math.round)}만 보여요. 모두 읽으려면 파일을 내려받으세요.`,
  pageOf: (n, all) => `${all}쪽 중 ${n}쪽`, goToPage: (n) => `${n}쪽으로 가기`,
  noWrap: "줄 바꿈 끄기", copyPath: "경로 복사", download: "내려받기", openAlone: "새 탭에서 열기", notShown: "Ovis가 보여 줄 수 없는 파일이에요.", unchanged: (n) => `그대로인 줄 ${n}개`, downloading: "내려받는 중…",
  downloaded: { saved: "다운로드 폴더에 저장했어요.", again: "파일을 받았어요. 내려받기를 한 번 더 눌러 주세요.", too_large: "휴대폰에 저장하기에는 너무 커요. PC에서 내려받으세요.", update: "Ovis 앱을 업데이트하면 파일을 내려받을 수 있어요.", failed: "파일을 저장하지 못했어요." },
  lineAt: { added: (n) => `추가된 줄 ${n}`, removed: (n) => `삭제된 줄 ${n}`, unchanged: (n) => `변경 없는 줄 ${n}` }, pickLine: "메모할 줄을 선택하세요.", pickByKeys: "화살표 키로 고르고 Enter로 씁니다.", addNote: "메모 추가", note: "메모",
  aboutThisLine: "이 줄에 대해 에이전트가 알아야 할 점은?", addToMessage: "다음 메시지에 추가", noteAdded: (chat) => `메모를 추가했습니다. “${chat}”에 보내는 다음 메시지 맨 앞에 들어갑니다.`, noteNotKept: "이 기기에 메모를 저장할 수 없습니다.", pin: "여기에 고정", unpin: "고정 풀기",
  widthOfBoxes: "상자 너비. 끌어서 바꾸고, 두 번 누르면 처음대로", reload: "다시 불러오기", whichPage: "이 PC에서의 주소", onlyLocalPages: "이 PC가 띄운 페이지만 여기서 열려요. 예: localhost:5173", notFramed: "http로 오는 페이지라서, https로 연 Ovis 안에는 브라우저가 보여 주지 않아요.",
  onOtherPc: (name) => `${name}에서만 열리는 페이지예요.`, save: "저장", saving: "저장하는 중…", notSaved: "저장하지 못했어요.", dropEdit: "고친 내용을 버릴까요?", changedMeanwhile: "그사이 PC에서 이 파일이 바뀌었어요. 어느 쪽을 남길까요?", yours: "내가 고친 것",
  onThePc: "PC에 있는 것", fromLine: (n) => `${n}번째 줄부터`, putMine: "내 것으로 저장", takeTheirs: "PC의 것을 쓰고 내 것은 버리기", goOnEditing: "계속 고치기", helper: "도우미",
};

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...language === "ko" ? ko : en };
