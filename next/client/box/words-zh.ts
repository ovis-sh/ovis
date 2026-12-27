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
  page: "页面", scriptsOff: "此页面的脚本已关闭。", scriptsSend: "当它们运行时，该页面可以发送其中及其文件夹中的文件中的内容。", runScripts: "运行脚本", tookKeyboard: "此页面抢占了键盘输入，脚本已再次关闭。",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "此页面上的图片太大，无法显示。", pageNotShown: "该页面无法显示。",
  copyPath: "复制路径", download: "下载", openAlone: "在自己的选项卡中打开", notShown: "Ovis 无法显示此文件。", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "已保存到“下载”。", again: "文件在这里。再次按“下载”。", too_large: "太大，无法保存在手机上。下载到电脑上。", update: "请更新 Ovis 应用以下载文件。", failed: "无法保存文件。" },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "选择要添加备注的行。",
  pickByKeys: "箭头键选择一项，Enter 写入。", addNote: "添加备注", note: "备注", aboutThisLine: "关于这一行，代理需要知道什么？", addToMessage: "添加到下一条消息",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "无法在此设备上保存此备注。", pin: "留在这里", unpin: "不要把它放在这里",
  widthOfBoxes: "盒子的宽度。拖动它，或双击将其放回原处", reload: "再次加载", whichPage: "此电脑上的地址", onlyLocalPages: "此处仅打开该 PC 服务的页面，例如 localhost:5173。",
  notFramed: "该页面通过 http 传输，浏览器不会在 Ovis 中显示该页面，而 Ovis 通过 https 传输。", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "保存", saving: "正在保存…",
  notSaved: "未保存", dropEdit: "放弃你改变的东西？", changedMeanwhile: "同时该文件在 PC 上已更改。哪一个该留下来？", yours: "你的版本", onThePc: "PC 上的版本",
  fromLine: (n: number) => `from line ${n}`, putMine: "救救我的人吧", takeTheirs: "拿走电脑，丢掉我的", goOnEditing: "继续编辑", helper: "Helper",
  folderAbove: "上级文件夹", andMore: "还有更多。",
  noFile: {
    connection: "无连接。", failed: "无法读取。", not_found: "不存在此文件。", secret: "Ovis 不会公开密钥、密码及其自己的记录。", too_large: "这段文字太长，无法在此处显示。",
    not_allowed: "PC 不允许。", exists: "这个名字的东西已经存在了。", invalid: "这不是文件或文件夹的名称。", linked: "该文件在磁盘上有第二个名称，因此 Ovis 不会打开它。", older: "这台电脑上的 Ovis 太旧了，无法进行比较。先在那里更新一下。", no_commit: "该存储库没有此类提交。", no_file: "这不是普通的文件。", moved: "该文件刚刚被替换。再试一次。",
    outside: "只能编辑该终端文件夹下的文件。", no_repository: "此文件夹不在 Git 存储库中。", not_trusted: "Git 不信任此文件夹，因为它属于另一个用户。", no_base: "该存储库没有可比较的主分支。", too_slow: "Git没有及时回复。", read_only: "该设备只能观看。", drive_only: "只有已登录的设备才能执行此操作。",
  },
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };
