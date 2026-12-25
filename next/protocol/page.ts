/**
 * An HTML file of a PC as the page it is. An agent wrote it, or it came with a repository, so nobody knows what it does. It
 * is drawn in a frame inside a frame: Ovis has the outer one, whose document stands here and which whoever hands out the
 * client serves, a PC as `/v1/page` and app.ovis.sh and the phone apps as `/s/<id>/~render` (scripts/shell-build.ts). Ovis
 * posts the page to it, `{ type: "ovis-render", html, scripts }`, and it draws that in the inner one, which has no scripts
 * until somebody asks for them. What holds the page:
 *
 * - `sandbox`: neither frame has an origin, so nothing of Ovis, its cookies, what it keeps on the device and what a PC
 *   answers to it can be read; no form, window, download or dialog, and the window it stands in goes nowhere.
 * - `PAGE_POLICY`: the page may fetch nothing, from this PC or from anywhere. The inner frame has the policy of the outer one,
 *   and as that one frames nothing, the page cannot leave for an address either: an answer to it would carry cookies.
 * - `GUARD`: what no sandbox takes away. `history.back()` moves the whole window in Safari, and WebRTC sends without asking
 *   any policy. A page may be written into another of its own in many ways, and each would have a new `history`; so by a
 *   second policy a script begins only with a word made up for this one page. The guard has it and gives it to the page's
 *   scripts, and no script of the page finds out what it is. (`strict-dynamic` is made for this, but where a policy has it
 *   Safari lets a page import and preload from any address.)
 */

/** Runs first in a page with scripts, takes those things away and then begins what the page has: its scripts in their order, and what its attributes say (`onclick`), which the policy lets nobody else do. */
const GUARD = `(() => {
  "use strict";
  const own = document.currentScript, { nonce } = own, define = Object.defineProperty, fixed = (from, name, value) => { try { define(from, name, { value, writable: false, configurable: false }); } catch { } };
  // the policy that names the word stands before this
  own.previousElementSibling.remove();
  own.remove();
  for (const name of ["back", "forward", "go"]) fixed(History.prototype, name, () => { });
  if (window.Navigation) for (const name of ["back", "forward", "traverseTo"]) fixed(Navigation.prototype, name, () => { });
  for (const name of ["navigation", "RTCPeerConnection", "webkitRTCPeerConnection", "ReportingObserver"]) fixed(window, name);
  // whoever is refused something is told by which policy, word for word
  fixed(SecurityPolicyViolationEvent.prototype, "originalPolicy", "");
  const wire = (one, name) => {
    if (!name.startsWith("on") || !(name in one)) return;
    try { one[name] = one.hasAttribute(name) ? new Function("event", "with (document) with (this) {" + one.getAttribute(name) + "\\n}") : null; } catch (error) { console.error(error); }
  };
  const all = (node) => { if (node.nodeType === 1) for (const one of [node, ...node.querySelectorAll("*")]) for (const name of one.getAttributeNames()) wire(one, name); };
  /** null for one that stands elsewhere, which nobody brings. */
  const codeOf = (script) => {
    if (!script.hasAttribute("src")) return script.textContent;
    const [, type, code] = /^data:([^,]*),(.*)$/s.exec(script.src) ?? [];
    return code === undefined ? null : /;base64$/i.test(type) ? new TextDecoder().decode(Uint8Array.from(atob(code), (sign) => sign.charCodeAt(0))) : decodeURIComponent(code);
  };
  const isLate = (script) => script.hasAttribute("src") && script.defer && !script.async && script.type !== "module";
  /** One that begins in the place of \`script\`, which was refused as it came and stays where it is; \`end\` is what that hears of it. */
  const twin = (script) => {
    const other = document.createElement("script");
    let code = null;
    for (const { name, value } of script.attributes) if (name !== "src") other.setAttribute(name, value);
    try { code = codeOf(script); } catch (error) { console.error(error); }
    other.textContent = code;
    // made here, a module would begin whenever it is ready, and not after the one before it
    other.async = script.async;
    other.setAttribute("nonce", nonce);
    const isModule = other.type === "module";
    return { other, as: isModule ? null : script, end: !isModule && script.hasAttribute("src") ? new Event(code === null ? "error" : "load") : null };
  };
  // the parser is through by then: a page that writes itself on as it comes would begin anew with every word
  let current = null;
  const write = document.write, on = (end) => function (...texts) {
    if (current) current.insertAdjacentHTML("beforebegin", texts.join("") + end); else write.call(document, ...texts, end);
  };
  const put = Function.prototype.call.bind(Node.prototype.appendChild), tell = Function.prototype.call.bind(EventTarget.prototype.dispatchEvent);
  document.addEventListener("readystatechange", () => {
    define(document, "currentScript", { get: () => current, configurable: true });
    document.write = on("");
    document.writeln = on("\\n");
    all(document.documentElement);
    new MutationObserver((news) => { for (const { target, attributeName, addedNodes } of news) if (attributeName) wire(target, attributeName); else addedNodes.forEach(all); }).observe(document, { subtree: true, childList: true, attributes: true });
    // all of them have the word before the first begins. From then on none of them is shown to anything the page may have changed, not even to be asked for its type
    const scripts = [...document.querySelectorAll("script")], twins = [...scripts.filter((script) => !isLate(script)), ...scripts.filter(isLate)].map(twin), place = document.createElement("span"), hidden = place.attachShadow({ mode: "closed" });
    // that they were refused is not for the page: they do begin
    addEventListener("error", (event) => { if (event.isTrusted && scripts.includes(event.target)) event.stopImmediatePropagation(); }, true);
    put(document.documentElement, place);
    for (let i = 0; i < twins.length; i++) {
      const { other, as, end } = twins[i];
      current = as;
      put(hidden, other);
      current = null;
      if (end) tell(as, end);
    }
    place.remove();
  }, { once: true });
})();`;

/** What holds for both documents: no line names an address, not even `data:` for a script, as the guard takes the code out of those. */
const NOWHERE = ["default-src 'none'", "worker-src 'none'", "style-src 'unsafe-inline' data:", "img-src data: blob:", "media-src data: blob:", "font-src data:", "base-uri about:", "form-action 'none'"].join("; ");

/**
 * The outer document's own lines. It takes one page, from Ovis alone. The base of the page's address is its own document, so
 * that a link to a heading leads there. Asked with `ovis-pressed`, it says on the port that came with it whether somebody
 * pressed something in the page just now, which only a person can.
 */
const HOST = `(() => {
  let drawn = false;
  addEventListener("message", ({ source, data, ports: [port] }) => {
    if (source !== parent) return;
    if (data?.type === "ovis-pressed") return port?.postMessage(navigator.userActivation?.isActive ?? true);
    if (drawn || data?.type !== "ovis-render" || typeof data.html !== "string") return;
    drawn = true;
    const page = document.createElement("iframe"), scripts = data.scripts === true, word = Array.from(crypto.getRandomValues(new Uint32Array(5)), String).join("");
    page.setAttribute("sandbox", scripts ? "allow-scripts" : "");
    // the page has all of this from the document around it; it says so once more itself, should that ever come without its header
    page.srcdoc = '<!doctype html><base href="about:srcdoc"><meta http-equiv="Content-Security-Policy" content="' + ${JSON.stringify(NOWHERE)} + (scripts ? "; script-src 'nonce-" + word + "' 'unsafe-eval'" : "") + '">'
      + (scripts ? '<script nonce="' + word + '">' + ${JSON.stringify(GUARD)} + "</" + "script>" : "") + data.html;
    page.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    document.body.replaceChildren(page);
  });
})();`;

export const PAGE_HOST = `<!doctype html><html><head><meta charset="utf-8"><title>Ovis</title></head><body><script>${HOST}</script></body></html>`;

/** What the outer document is sent with, and nothing else ever. */
export const PAGE_POLICY = `sandbox allow-scripts; ${NOWHERE}; script-src 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'`;
