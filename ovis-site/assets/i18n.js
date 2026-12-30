// Languages: English is written in the page; the others come from #i18n-data, keyed by the English HTML of each block.
(() => {
  const INLINE = new Set(["A", "CODE", "STRONG", "EM", "B", "I", "SPAN", "BR", "SMALL"]);
  const SKIP = "[data-no-i18n], script, style, svg";
  const norm = (html) => html.replace(/\s+/g, " ").trim();
  const isBlock = (el) => el.textContent.trim() !== "" && !el.querySelector("[data-no-i18n]") && [...el.childNodes].every((n) => n.nodeType !== 1 || (INLINE.has(n.tagName) && !n.querySelector(":not(a,code,strong,em,b,i,span,br,small)")));
  /** Each block of text the page says, with its English HTML. */
  function blocksOf(page) {
    const blocks = [];
    const walk = (el) => {
      if (el.matches(SKIP)) return;
      if (isBlock(el) && /[A-Za-z]/.test(el.textContent)) { blocks.push({ el, en: el.innerHTML }); return; }
      for (const child of el.children) walk(child);
    };
    page.querySelectorAll(".skip, header, main, footer").forEach(walk);
    return blocks;
  }
  /** Each label, tip and picture's description, with its English. */
  function labelsOf(page) {
    const names = ["data-tip", "aria-label", "alt", "title"];
    return [...page.querySelectorAll(names.map((name) => `[${name}]`).join())].flatMap((el) => names.map((name) => ({ el, name, en: el.getAttribute(name) }))).filter(({ en }) => en);
  }
  if (typeof module === "object" && module.exports) { module.exports = { blocksOf, labelsOf, norm }; return; }

  const DICT = JSON.parse(document.getElementById("i18n-data").textContent);
  const HTML_LANG = { en: "en", zh: "zh-CN", ja: "ja", ko: "ko" };
  const blocks = blocksOf(document), attrs = labelsOf(document).filter(({ en }) => DICT[norm(en)]);
  const meta = document.querySelector('meta[name="description"]'), head = { title: document.title, desc: meta.content };
  let lang = "en";

  // Chinese and Japanese have no spaces, so a browser may break inside a word: keep each word whole, with the kana
  // that ends it (来 + たら) and the letter that completes it (工作 + 区)
  const cutter = {}, KATAKANA = /^[\u30a0-\u30ff]+$/;
  const keepWords = (root) => {
    if (!("Segmenter" in Intl) || /flex|grid/.test(getComputedStyle(root).display)) return;
    const words = cutter[lang] ||= new Intl.Segmenter(HTML_LANG[lang], { granularity: "word" }), texts = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest("code, .wj") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const text of texts) {
      if (!/[\u3040-\u30ff\u3400-\u9fff]/.test(text.data)) continue;
      const out = document.createDocumentFragment();
      let last = null;
      for (const { segment, isWordLike } of words.segment(text.data)) {
        if (last && KATAKANA.test(segment) && KATAKANA.test(last.textContent)) last.textContent += segment; // Safari cuts these in two
        else if (last && isWordLike && (lang === "ja" ? /^[\u3040-\u309f]+$/.test(segment) && last.textContent.length + segment.length < 8 : segment.length === 1 && last.textContent.length < 4)) last.textContent += segment;
        else if (isWordLike && [...segment].length >= 2) { last = document.createElement("span"); last.className = "wj"; last.textContent = segment; out.append(last); }
        else if (last && /^[、。，．！？；：）」』】,.!?;:)]+$/.test(segment)) last.textContent += segment;
        else { out.append(segment); last = null; }
      }
      text.replaceWith(out);
    }
  };

  const t = (en) => (lang === "en" ? en : DICT[norm(en)]?.[lang] ?? en);
  window.ovisT = t;
  const apply = (next) => {
    lang = Object.hasOwn(HTML_LANG, next) ? next : "en";
    document.documentElement.lang = HTML_LANG[lang];
    for (const block of blocks) {
      const html = t(block.en);
      if (block.html === html) continue;
      block.el.innerHTML = block.html = html;
      if (lang === "zh" || lang === "ja") keepWords(block.el);
    }
    for (const { el, name, en } of attrs) el.setAttribute(name, t(en));
    for (const a of document.querySelectorAll('a[href^="https://ovis.sh/demo/"]')) a.href = `https://ovis.sh/demo/?lang=${lang}`;
    // the privacy and support pages are in English and Korean, the beta page in all four languages
    for (const a of document.querySelectorAll('a[href^="/"]')) {
      const page = /^\/(?:(?:zh|ja|ko)\/)?(privacy|support|beta)\/(#[\w-]+)?$/.exec(a.getAttribute("href"));
      if (page) a.setAttribute("href", `${lang === "ko" || (lang !== "en" && page[1] === "beta") ? `/${lang}` : ""}/${page[1]}/${page[2] ?? ""}`);
    }
    for (const copy of document.querySelectorAll("[data-copy]")) copy.dataset.tipDefault = t("Copy install command");
    document.title = t(head.title); meta.content = t(head.desc);
    document.querySelector("[data-lang-select]").value = lang;
    for (const a of document.querySelectorAll("a[data-lang]")) a.setAttribute("aria-current", String(a.dataset.lang === lang));
    document.dispatchEvent(new Event("ovis:lang"));
  };
  const choose = (next) => {
    try { localStorage.setItem("ovis-lang", next); } catch {}
    apply(next);
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) { url.searchParams.delete("lang"); history.replaceState(null, "", url); }
  };
  const asked = new URLSearchParams(location.search).get("lang");
  let kept = null;
  try { kept = localStorage.getItem("ovis-lang"); } catch {}
  if (asked && Object.hasOwn(HTML_LANG, asked)) choose(asked); else apply(kept ?? "en");
  document.querySelector("[data-lang-select]").addEventListener("change", (e) => choose(e.target.value));
  for (const a of document.querySelectorAll("a[data-lang]")) a.addEventListener("click", (e) => { e.preventDefault(); choose(a.dataset.lang); scrollTo({ top: 0 }); });
})();
