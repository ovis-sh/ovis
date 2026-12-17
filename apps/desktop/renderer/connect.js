const korean = /^ko\b/i.test(navigator.language ?? "");
if (korean) {
  document.documentElement.lang = "ko";
  for (const element of document.querySelectorAll("[data-ko]")) element.textContent = element.dataset.ko;
}
const text = (en, ko) => (korean ? ko : en);
const words = {
  pending: text("Starting…", "시작하는 중…"),
  waiting: "",
  ok: text("Running", "실행 중"),
  failed: text("Failed", "실패"),
  stopped: text("Stopped", "멈춤"),
};
const desktop = window.ovisDesktop;
let detailsOpen = false;
let lastStatus = null;

function show(status) {
  lastStatus = status;
  const server = status.core === "ok" ? status.server : "waiting";
  document.getElementById("core").dataset.state = status.core;
  document.getElementById("core-state").textContent = words[status.core];
  document.getElementById("server").dataset.state = server;
  document.getElementById("server-state").textContent = words[server];
  document.getElementById("hc-version").textContent = status.versions ? `herdr-core ${status.versions.hc}` : "";
  const failed = status.core === "failed" || status.server === "failed" || status.server === "stopped";
  document.getElementById("title").textContent = failed
    ? (status.server === "stopped" ? text("Ovis stopped", "Ovis가 멈췄습니다") : text("Ovis could not start", "Ovis를 시작하지 못했습니다"))
    : status.server === "ok" ? text("Opening Ovis…", "Ovis를 여는 중…") : text("Starting Ovis…", "Ovis를 시작하는 중…");
  // the failure as main coded it (startFailure.ts): its sentence, its one action, and behind Details the raw words
  const failure = failed ? status.failure ?? null : null;
  if (failure === null) detailsOpen = false;
  const sentence = document.getElementById("sentence");
  sentence.textContent = failure?.sentence ?? "";
  sentence.hidden = failure === null;
  const action = document.getElementById("action");
  action.textContent = failure?.label ?? "";
  action.hidden = failure === null;
  const details = document.getElementById("details");
  details.textContent = failure?.details ?? "";
  details.hidden = failure === null;
  details.setAttribute?.("aria-expanded", String(detailsOpen));
  const detail = document.getElementById("detail");
  detail.textContent = status.detail;
  detail.hidden = failure === null || !detailsOpen || status.detail === "";
  const retry = document.getElementById("retry");
  retry.textContent = failure?.retry ?? "";
  retry.hidden = failure === null || !detailsOpen || failure.action === "retry";
  const logs = document.getElementById("logs");
  logs.textContent = failure?.logs ?? "";
  logs.hidden = failure === null || !detailsOpen || failure.action === "open-logs";
}

function showUpdate(update) {
  document.getElementById("update").hidden = update === null;
  if (update === null) return;
  document.getElementById("update-text").textContent = update.text;
  document.getElementById("update-install").textContent = update.action;
}

document.getElementById("action").addEventListener("click", () => desktop.act());
document.getElementById("details").addEventListener("click", () => {
  detailsOpen = !detailsOpen;
  if (lastStatus) show(lastStatus);
});
document.getElementById("retry").addEventListener("click", () => desktop.retry());
document.getElementById("logs").addEventListener("click", () => desktop.showLogs());
desktop.onStatus(show);
void desktop.status().then(show);

const install = document.getElementById("update-install");
install.addEventListener("click", () => {
  // answered when Ovis keeps running (a .deb's password prompt cancelled), so it may be pressed again; also when a
  // .deb installed, a moment before Ovis quits
  install.disabled = true;
  const again = () => { install.disabled = false; };
  window.ovisUpdate.install().then(again, again);
});
let updateTold = false;
window.ovisUpdate.onChange((update) => {
  updateTold = true;
  showUpdate(update);
});
void window.ovisUpdate.current().then((update) => {
  if (!updateTold) showUpdate(update);
});
