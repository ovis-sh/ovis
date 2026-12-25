/**
 * A formula is copied as it was written, `$a^2$`: KaTeX draws each sign apart. What stands around it is copied as the
 * browser would, with its lines, and the cells of a table with tabs between them. Without a formula the browser does it all.
 */
document.addEventListener("copy", (event) => {
  const selection = getSelection(), marked = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
  if (!marked || !event.clipboardData || event.defaultPrevented) return;
  const formula = (at: Node): Element | null => (at instanceof Element ? at : at.parentElement)?.closest(".katex") ?? null;
  // half a formula is none
  const [first, last] = [formula(marked.startContainer), formula(marked.endContainer)];
  if (first) marked.setStartBefore(first);
  if (last) marked.setEndAfter(last);
  const around = marked.commonAncestorContainer, inside = around instanceof Element ? around : around.parentElement!, copied = document.createElement("div");
  copied.append(marked.cloneContents());
  if (!copied.querySelector(".katex")) return;
  for (const one of copied.querySelectorAll(".katex")) {
    const sign = one.closest(".katex-display") ? "$$" : "$";
    one.replaceWith(`${sign}${one.querySelector("annotation")?.textContent ?? ""}${sign}`);
  }
  // only what is laid out has lines. It stands where it was, for its look, and nobody sees it
  copied.style.cssText = "position:fixed;top:0;left:-300vw;width:200vw";
  (inside.closest(".says, article") ?? document.body).append(copied);
  try {
    for (const one of copied.querySelectorAll("*")) { const { userSelect, webkitUserSelect } = getComputedStyle(one); if ((userSelect || webkitUserSelect) === "none") one.remove(); }
    event.clipboardData.setData("text/plain", copied.innerText.trim());
    event.clipboardData.setData("text/html", copied.innerHTML);
    event.preventDefault();
  } finally { copied.remove(); }
});
