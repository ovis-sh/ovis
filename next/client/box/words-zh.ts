import { t as all } from "../words.ts";

/** Of all of it a little more, so that a part is not said to be all. */
const megabytes = (bytes: number, round: (n: number) => number): string => `${round(bytes / 2 ** 20 * 10) / 10} MB`;

/** The words of the boxes: files, what changed, a page of the PC, fetched with it. */
;

const zh = {
  marks: { new: "新建文件", changed: "自上次提交后有更改" },
  show: "显示", files: "文件", changesTab: "更改", documents: "文档", documentsOnly: "仅文档", noDocuments: "此文件夹中没有 Markdown 文件。", firstDocuments: (n: number) => `Only the first ${n} documents were looked at. The others are found from a folder further down.`, homeFolder: "主文件夹", readAgain: "重新读取列表", openFiles: "打开文件", closeFile: (name: string) => `Close ${name}`,
  compare: "比较", staged: "已暂存", commits: "提交", branch: "分支", fromCommit: "起始提交", toCommit: "目标提交", nameCommit: "输入起始提交，然后点击“比较”。", noBranch: "无分支", hideTests: "隐藏测试文件", showTests: "显示测试文件", noTests: "其中没有测试文件", testsHidden: (n: number) => `${n} test ${n === 1 ? "file" : "文件"} hidden`, onlyTests: "这里仅变更了测试文件。",
  foldAll: "关闭所有文件夹", unfoldAll: "打开所有文件夹", oneColumn: "上下排列", twoColumns: "并排", noRoom: "并排显示需要更宽的窗格", findInLines: "在这些行中查找", previous: "上一个匹配", nextMatch: "下一个匹配", closeSearch: "关闭搜索", noMatch: "无匹配", matchOf: (n: number, all: number) => `${n} of ${all}`, copyPatch: "复制补丁", emptyFile: "此文件为空。",
  findFile: "按名称查找文件", newFile: "新建文件", newFolder: "新建文件夹", make: "创建", nameOfNew: "名称，或文件夹/名称", showHidden: "显示隐藏文件", hideHidden: "隐藏隐藏文件", onlyHidden: "仅隐藏文件",
  notMade: "无法创建。", noneNamed: "没有匹配的文件。", severalNamed: (name: string, isFolder: boolean) => `Several ${isFolder ? "folders" : "文件"} are named ${name}:`, moreNamed: "还有更多。", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "空",
  openFile: (name: string) => `Open ${name}`, notCommitted: "工作区", comparedWith: (main: string) => `Compared with ${main}`, viewed: "已查看", viewedFile: (name: string) => `Viewed: ${name}`, seenOf: (n: number, all: number) => `${n} of ${all} viewed`, nothingChanged: "没有更改。", reading: "读取", source: "源代码", noWrap: "不换行",
  page: "页面", scriptsOff: "此页面的脚本已关闭。", scriptsSend: "While they run, this page can send out what is in it and in files of its folder.", runScripts: "运行脚本", tookKeyboard: "此页面抢占了键盘输入，脚本已再次关闭。",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "A picture on this page is too large to be shown.", pageNotShown: "This page cannot be shown.",
  copyPath: "复制路径", download: "下载", openAlone: "Open in a tab of its own", notShown: "Ovis cannot show this file.", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "已保存到“下载”。", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "请更新 Ovis 应用以下载文件。", failed: "Could not save the file." },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "选择要添加备注的行。",
  pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "添加备注", note: "备注", aboutThisLine: "关于这一行，代理需要知道什么？", addToMessage: "添加到下一条消息",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "无法在此设备上保存此备注。", pin: "Keep it here", unpin: "Do not keep it here",
  widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.",
  notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "保存", saving: "正在保存…",
  notSaved: "未保存", dropEdit: "Drop what you changed?", changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "你的版本", onThePc: "PC 上的版本",
  fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "继续编辑", helper: "Helper",
  folderAbove: "上级文件夹", andMore: "还有更多。",
  noFile: {
    connection: "无连接。", failed: "无法读取。", not_found: "不存在此文件。", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", older: "The Ovis on this PC is too old to compare these. Update it there first.", no_commit: "This repository has no such commit.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.", drive_only: "Only a device that is signed in may do this.",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };
