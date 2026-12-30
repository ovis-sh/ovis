// The home page: its small controls first, then, where html.live says so, its acts over the meadow.
import { meadow, between, HOUR } from "./world.js";

const root = document.documentElement;
const $ = (query, from = document) => from.querySelector(query), $$ = (query, from = document) => [...from.querySelectorAll(query)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
/** 0 before a, 1 after b, and a soft way between. */
const step = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const words = (en) => window.ovisT?.(en) ?? en;

/* ---- controls ---- */
const themeButton = $(".theme-toggle");
const nameTheme = () => themeButton.setAttribute("aria-label", words(root.dataset.theme === "night" ? "Switch to day mode" : "Switch to night mode"));
themeButton.addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "night" ? "day" : "night";
  try { localStorage.setItem("ovis-theme", root.dataset.theme); } catch {}
  nameTheme();
  document.dispatchEvent(new Event("ovis:theme"));
});
nameTheme();
document.addEventListener("ovis:lang", nameTheme);

for (const button of $$("[data-copy]")) button.addEventListener("click", async () => {
  let done = true;
  try { await navigator.clipboard.writeText(button.dataset.copy); } catch { done = false; }
  button.dataset.tip = $(".hush[role=status]").textContent = words(done ? "Copied" : "Copy failed");
  button.classList.add("is-copied");
  setTimeout(() => { button.classList.remove("is-copied"); button.dataset.tip = button.dataset.tipDefault; }, 2000);
});

// the count in the page stays when GitHub does not answer
fetch("https://api.github.com/repos/ovis-sh/ovis").then((r) => (r.ok ? r.json() : null)).then((repo) => {
  const n = repo?.stargazers_count;
  if (typeof n !== "number") return;
  for (const el of $$("[data-gh-stars]")) el.textContent = n >= 1000 ? `${(Math.floor(n / 100) / 10).toFixed(1).replace(/\.0$/, "")}k` : String(n);
}).catch(() => {});

/* ---- the card: the question the app shows, answered here ---- */
const card = $(".card"), sayLine = $(".say");
const SAYS = ["The herd is at work.", "Codex has a question.", "Answered. Codex goes on.", "Answered. Codex won't push.", "Good morning. It waited for you.", "Good morning. All quiet."];
let answer = null, answeredAt = -1e9, said = "", wakeMeadow = () => {};
function says(morning) {
  if (answer === null) return morning ? "Good morning. It waited for you." : "Codex has a question.";
  return morning ? "Good morning. All quiet." : answer === "yes" ? "Answered. Codex goes on." : "Answered. Codex won't push.";
}
const tell = (en) => { if (en !== said) { said = en; sayLine.textContent = words(en); } };
document.addEventListener("ovis:lang", () => { sayLine.textContent = words(said); });
for (const button of $$("button", card)) button.addEventListener("click", () => {
  if (answer !== null) return;
  answer = button.dataset.answer; answeredAt = performance.now();
  card.classList.add("told"); button.classList.add("picked");
  sayLine.tabIndex = -1; sayLine.focus({ preventScroll: true }); // the card goes away: the focus stays with the story
  tell(says(false));
  wakeMeadow();
});
tell(says(false));

/* ---- the mascot's words ---- */
const nudge = $(".nudge"), bubble = $(".bubble"), NOTES = ["All panes quiet.", "Watching the herd.", "Sessions stay on your PC.", "zZz…"];
let note = -1, quiet = 0, nudgedAt = -1e9;
nudge.addEventListener("click", () => {
  note = (note + 1) % NOTES.length; nudgedAt = performance.now();
  bubble.textContent = words(NOTES[note]); bubble.hidden = false;
  clearTimeout(quiet); quiet = setTimeout(() => { bubble.hidden = true; }, 2600);
  wakeMeadow();
});

/* ---- where the reader is: kept when the page changes its shape ---- */
const sections = $$("main > section");
let reader = null;
function notePlace() {
  const at = sections.findLast((el) => el.getBoundingClientRect().top <= innerHeight * .3) ?? sections[0], { top, height } = at.getBoundingClientRect();
  reader = { at, top, part: clamp(-top / Math.max(1, height - innerHeight)) };
}
/** An act is as far along as before; a band stands where it stood. */
function returnToPlace() {
  const { at, top, part } = reader, now = at.getBoundingClientRect();
  scrollBy({ top: at.matches(".act") ? now.top + part * Math.max(0, now.height - innerHeight) : now.top - top, behavior: "instant" });
}
addEventListener("scroll", notePlace, { passive: true });

/* ---- the acts ---- */
const LOW = 540; // pixels: in a lower view the words and the meadow do not fit; the page's head asks for it too
let broken = false;

async function start() {
  const world = $(".world"), [back, front] = $$("canvas", world), scene = await meadow(back, front);
  if (!scene) throw new Error("no WebGL");
  if (!root.classList.contains("live")) return; // it took too long: the page's head has given up on it
  const acts = { hero: $(".hero"), harness: $("#harness"), anywhere: $("#anywhere"), anytime: $("#anytime"), end: $(".end") };
  const names = $$(".names li"), herd = names.map((li) => li.dataset.agent), places = $$(".places > div"), clock = $(".clock");
  const count = $(".count"), countNumber = $("b", count), countName = $("span", count);
  const devices = $(".devices"), desk = $(".window", devices), phone = $(".phone", devices), screen = $(".screen", phone);
  world.insertBefore(devices, front); // between the two canvases: the app stands behind the near ridge

  /* the phone's screens; all but the first are fetched when their act is near */
  const shots = { chat: $$("img", screen) };
  const fetchShot = (name) => shots[name] ??= ["light", "dark"].map((look) => {
    const img = new Image(780, 1688);
    img.className = `shot-${look}`; img.alt = ""; img.src = `assets/demo/${name}-phone-${look}.webp`;
    screen.append(img);
    return img;
  });
  const show = (name) => { fetchShot(name); for (const [key, imgs] of Object.entries(shots)) for (const img of imgs) img.classList.toggle("on", key === name); };

  /* ---- what the size of the view decides ---- */
  let W = 0, H = 0, V = 0, wide = true, unit = 100; // the canvas, the height that is always seen, pixels a unit
  let top = {}, under = {}, stops = [], homes = [], fence = { x: 0, w: 0 }, fleece = 100;

  function measure() {
    W = world.clientWidth; H = world.clientHeight; V = $(".pin").clientHeight;
    wide = W > 760 && W > H * .9; unit = Math.max(62, W / 12.4);
    root.classList.toggle("narrow", !wide);
    scene.size(W, H, ratio);
    for (const [name, el] of Object.entries(acts)) {
      const from = el.getBoundingClientRect().top + scrollY;
      top[name] = [from, from + Math.max(1, el.offsetHeight - V)];
    }
    // where the words of each act end: the scenery makes room for them
    const foot = (el) => el.offsetTop + el.offsetHeight;
    const longest = sayLine.cloneNode(); // what act three says changes: room for the longest of it
    longest.removeAttribute("role"); longest.style.cssText = "position: absolute; visibility: hidden;"; longest.style.width = `${sayLine.offsetWidth}px`;
    sayLine.after(longest);
    const lines = Math.max(...SAYS.map((en) => { longest.textContent = words(en); return longest.offsetHeight; }));
    longest.remove();
    under = {
      hero: Math.max(...$$(".hero > :is(.dl-row, .dl-note)").map(foot)), names: foot($(".names")),
      places: foot($(".places")) + 16, say: sayLine.offsetTop + lines + 14, end: Math.max(...$$(".end > :is(.dl-row, .dl-note)").map(foot)),
    };
    const spoken = document.createRange();
    under.edge = Math.max(...[$("#anytime .lead"), sayLine].map((el) => { spoken.selectNodeContents(el); return spoken.getBoundingClientRect().right; })) + 28; // how far across act three speaks
    const below = (part, end, gap) => Math.min(.66, Math.max(part, end / H + gap));

    // the mascot's sizes, and how far down the view each ridge starts; on a narrow page also the sun and the clouds
    const big = wide ? Math.min(H * .56, W * .40) : Math.min(W * .80, H * .34, Math.max(90, (H * .93 - under.hero - 8) / .525));
    const small = H * (wide ? .25 : .17), awake = wide ? Math.min(H * .58, W * .36) : Math.min(W * .74, H * .34);
    const lawn = wide ? Math.max(.56, under.names / H + .02) : .585;
    const hero = wide ? { far: .55, mid: .60, near: .655, front: .765 }
      : { far: .70, mid: .735, near: .775, front: clamp((under.hero + big * .525 + 8) / H, .845, .93), sun: .262, cloud: below(.60, under.hero, .05), shade: under.hero / H };
    const flock = wide ? { far: lawn - .14, mid: lawn - .10, near: lawn - .06, front: lawn }
      : { far: .47, mid: .50, near: .54, front: lawn, sun: below(.455, under.names, .05), cloud: below(.505, under.names, .08), shade: under.names / H };
    const stand = wide ? { far: .58, mid: .63, near: .70, front: .84 }
      : { far: .56, mid: .61, near: .68, front: .84, sun: below(.50, under.places, .06), cloud: below(.47, under.places, .05), shade: under.places / H };
    const wake = wide ? { far: .56, mid: .61, near: .68, front: .80 }
      : { far: .62, mid: .66, near: .72, front: .82, sun: below(.405, under.say, .035), cloud: below(.44, under.say, .06), shade: under.say / H };
    const last = wide ? hero : { ...hero, sun: below(.60, under.end, .05), cloud: below(.60, under.end, .05), shade: under.end / H };

    // `along`: a ridge's picture ends every 20 units; at these places the front one shows no end beside a sheep
    // the story: at a point of the page, the hour of the day look and of the night look, the ridges, how far along
    // the meadow we are, and where the mascot stands
    const stop = (y, day, night, tops, along, x, size) => ({ y, hours: [HOUR[day], HOUR[night]], tops, along, x: x * W, size });
    const [herdFrom, herdTo] = top.harness, [appFrom, appTo] = top.anywhere, [nightFrom, nightTo] = top.anytime, end = top.end[0];
    const right = wide ? .815 : .5, left = wide ? .16 : .15, off = 1.35, during = (t) => lerp(nightFrom, nightTo, t);
    stops = [
      stop(0, "morning", "night", hero, 0, right, big),
      stop(herdFrom, "noon", "night", flock, 8.2, off, small), stop(herdTo, "noon", "night", flock, 8.2, off, small),
      stop(appFrom, "evening", "dusk", stand, 10.5, left, small), stop(appTo, "evening", "dusk", stand, 10.5, left, small),
      stop(nightFrom, "evening", "dusk", wake, 13.5, right, awake), stop(during(.16), "dusk", "night", wake, 13.5, right, awake),
      stop(during(.36), "night", "night", wake, 13.5, right, awake), stop(during(.76), "night", "night", wake, 13.5, right, awake),
      stop(during(.96), "dawn", "dawn", wake, 13.5, right, awake),
      stop(end - V * .4, "dusk", "night", last, 16, right, big), stop(end + V, "dusk", "night", last, 16, right, big),
    ];

    // the herd's places on the front ridge: the first to come goes furthest
    const rows = wide ? [Math.max(.765, lawn + .185), .945] : [.72, .82, .925], across = herd.length / rows.length;
    const from = wide ? .035 : .01, span = wide ? .80 : .84;
    fleece = wide ? Math.min(W / 8.2, H * .205, H * (1 - lawn) * .47) : Math.min(W / 4.5, H * .115);
    homes = herd.map((_, i) => {
      const row = i % rows.length, column = Math.floor(i / rows.length), stray = (n) => Math.sin(i * 7.3 + n) * .5; // a herd, not a parade
      const x = W * (from + (column + .5 - (row - (rows.length - 1) / 2) * .36 + stray(1) * .24) / across * span);
      const y = H * (rows[row] + stray(4) * (wide ? .03 : .02));
      return { x, y, size: fleece * (wide ? .86 + (y / H - .75) * .9 : .92 + (y / H - .72) * .7) };
    });
    fence = { x: W * .9, w: fleece * .92 };

    desk.style.width = `${Math.min(W * .56, (H * .62 - 38) / .643)}px`;
    phone.style.width = `${wide ? Math.min(H * .33, W * .22) : Math.min(W * .66, H * .33)}px`;
  }

  /** The story at a point of the page. */
  function storyAt(y) {
    let i = 0;
    while (i < stops.length - 2 && y >= stops[i + 1].y) i++;
    const a = stops[i], b = stops[i + 1], t = clamp((y - a.y) / (b.y - a.y)), soft = step(0, 1, t), run = Math.abs(b.x - a.x);
    const across = step(0, .62, t); // the mascot is over there before the next words come up to it
    const [day, night] = [0, 1].map((look) => between(a.hours[look], b.hours[look], t));
    const leaps = Math.max(1, Math.round(run / (W * .22))); // the mascot hops where it goes
    return {
      hour: dark <= 0 ? day : dark >= 1 ? night : between(day, night, dark),
      tops: Object.fromEntries(Object.keys(a.tops).map((name) => [name, lerp(a.tops[name], b.tops[name], soft) * H])),
      along: lerp(a.along, b.along, soft), x: lerp(a.x, b.x, across), size: lerp(a.size, b.size, soft),
      leap: run > 4 ? Math.abs(Math.sin(Math.PI * leaps * across)) : 0,
    };
  }

  /* ---- what moves ---- */
  const finest = Math.min(devicePixelRatio, 2), pace = { frames: 0, sum: 0, before: 0, held: false };
  let ratio = finest; // pixels of wool a pixel of the page
  let y = scrollY, dark = root.dataset.theme === "night" ? 1 : 0; // both follow the page softly
  let last = 0, frame = 0, following = false, stirredAt = performance.now();
  let pointer = null, pointedAt = -1e9, ovisEyes = 0;
  const eyes = [], away = herd.map(() => ({ x: 0, y: 0, vx: 0, vy: 0 })), gaze = [0, 0], rise = { phone: 0, card: 0, cardSpeed: 0 };

  /**
   * `ms` since the frame before. A machine that cannot keep up gets coarser wool, and in the end the plain page.
   * One that draws at half the rate on purpose, as a phone that saves its battery, is no faster for it: it keeps the fine wool.
   */
  function keepUp(ms) {
    pace.sum += ms;
    if (++pace.frames < 20) return;
    const mean = pace.sum / pace.frames;
    pace.sum = pace.frames = 0;
    if (mean < 26 || (pace.held && mean < 45)) return;
    if (pace.before && mean > pace.before * .85 && mean < 45) { ratio = finest; pace.held = true; }
    else if (ratio > .8) { pace.before = mean; ratio = Math.max(.75, ratio * .6); }
    else if (mean > 70) throw new Error("too slow");
    else return;
    scene.size(W, H, ratio);
  }

  function draw(now) {
    if (!live()) { frame = 0; return; }
    try { paint(now); } catch (error) { console.warn("ovis.sh: the meadow stops here", error); broken = true; plain(); }
  }

  function paint(now) {
    const gap = now - last, dt = clamp(gap / 1000, 0, .05);
    last = now;
    if (following && gap < 400) keepUp(gap);
    if (Math.abs(scrollY - y) > V * 1.1) y = scrollY; // a link or a key leaps: so does the meadow
    const night = root.dataset.theme === "night" ? 1 : 0, ease = (rate) => 1 - Math.exp(-dt * rate);
    y += (scrollY - y) * ease(11); if (Math.abs(scrollY - y) < .3) y = scrollY;
    dark = clamp(dark + Math.sign(night - dark) * dt / 1.1); if (Math.abs(night - dark) < .02) dark = night;

    // breath, drift and the stars move for a few seconds after anything happened, then rest
    const life = clamp((stirredAt + 4800 - now) / 1400), time = now / 1000, story = storyAt(y), { hour, tops, along } = story;
    const f = {
      now, dt, ease, time, life, breath: Math.sin(time * 1.5) * life, story,
      part: (act) => clamp((y - top[act][0]) / (top[act][1] - top[act][0])),
      near: (act, views = 0) => y > top[act][0] - V * views && y < top[act][1] + V * views,
      pointed: (ms) => pointer !== null && now - pointedAt < ms,
    };
    // on a narrow page the words of the next act come up from below, and the shade with them
    const coming = Math.max(0, ...["anywhere", "anytime", "end"].map((act) => top[act][0] - scrollY).filter((far) => far < V));
    // towards evening the side of the words darkens first, and they turn from ink to cream where the two read alike
    const falls = step(0, .7, hour.tone), behind = [0, 1, 2].map((i) => (hour.middle[i] + hour.low[i]) / 2 * lerp(1, [.50, .46, .66][i], falls));
    root.dataset.tone = .2126 * behind[0] ** 2.2 + .7152 * behind[1] ** 2.2 + .0722 * behind[2] ** 2.2 < .19 ? "cream" : "ink";
    scene.set(hour, {
      far: { scale: unit * .8, cam: along * .2 + 3, top: tops.far }, mid: { scale: unit * .92, cam: along * .4 + 8, top: tops.mid },
      near: { scale: unit, cam: along * .4 + 1.2, top: tops.near }, front: { scale: unit * 1.12, cam: along + 12.2, top: tops.front },
    }, wide ? [W * .30, W * .66, 1, falls] : [tops.shade + coming, tops.shade + coming + H * .16, 0, falls]);
    drawSky(f);
    drawRidges(f);
    const mascot = drawMascot(f), stirring = drawHerd(f, mascot);
    placeApp(f);
    const settling = playNight(f);

    following = (y !== scrollY || dark !== night || life > 0 || stirring || settling || mascot.moving) && seen();
    frame = following ? requestAnimationFrame(draw) : 0;
  }

  function drawSky({ time, life, story: { hour, tops, along } }) {
    const moonlit = hour.stars, disc = H * (wide ? .125 : .075);
    const closing = step(top.end[0] - V, top.end[0] - V * .5, y) * .29; // the last headline is long: the moon stands past its end
    const placed = ([px, py]) => wide ? [px, py] : [.86, tops.sun / H + clamp((py - .4) * 1.5) * .7]; // beside the words, not under them
    const sun = placed(hour.sun), moon = placed([hour.moon[0] + closing * moonlit, hour.moon[1]]);
    scene.sky(time * life + 3, Math.max(.6, tops.far / H + .12), moonlit > .5 ? moon : sun, wide ? [W * .45, H * .78] : [W, tops.cloud - H * .04]);
    scene.sprite(0, "pompom", "#ffdc9c", { x: sun[0] * W, y: sun[1] * H, w: disc, light: { L: .4, R: .4, B: .2 }, own: [1.75, 1.6, 1.4] });
    scene.sprite(0, "pompom", "#fff1da", { x: moon[0] * W, y: moon[1] * H, w: disc * .86, light: { L: .4, R: .3, B: .2 }, own: [1.45, 1.42, 1.42] });
    const clouds = wide ? [[.73, .27, .19, 1], [.95, .40, .12, .6]] : [[.84, tops.cloud / H, .34, 1], [.06, tops.cloud / H + .03, .22, .7]];
    for (const [cx, cy, across, drift] of clouds) scene.sprite(0, "cloud", "#ffffff", {
      x: W * cx - (along * 26 + time * 3 * life) * drift, y: H * cy - (wide ? y * .02 * drift : 0), w: W * across,
      fog: .12, alpha: 1 - moonlit * .72, light: { L: 1.3, T: 2, R: 1.3, B: 1.6, A: 1.55 },
    });
  }

  /** The three ridges behind, and a few of the herd at rest on them, in the first act and in the night. */
  function drawRidges({ breath, story: { hour } }) {
    const seated = Math.max(1 - step(.1, .75, y / V), step(top.anytime[0] - V * .5, top.anytime[0] + V * .3, y));
    const resting = (ridge, list, factor) => list.map(([agent, part, open], i) => {
      const x = W * part, size = Math.min(H * .15, W * .15) * factor * (1 + .012 * breath * (i % 2 ? 1 : -1));
      const at = scene.ground(ridge, x) + size * .13 + (1 - seated) * size * 1.3;
      if (seated > 0) scene.sheep(0, agent, { x, y: at, size, eyes: open * (1 - hour.stars), fog: ridge === "mid" ? .16 : .04 });
      return [x, at + size * .02, size * .62, .5 * seated];
    });
    scene.ridge("far", .55);
    scene.ridge("mid", .34, resting("mid", wide ? [["claude", .565, 0], ["pi", .665, 1], ["hermes", .93, 0]] : [["pi", .30, 1], ["claude", .82, 0]], .82));
    scene.ridge("near", .12, resting("near", wide ? [["omp", .50, 0], ["codex", .605, 1], ["omo", .975, 0]] : [["omp", .10, 0], ["omo", .93, 1]], 1));
  }

  /** The mascot, behind the front ridge: asleep, unless something needs you or somebody comes near. */
  function drawMascot({ now, ease, breath, near, part, pointed, story: { x, size, leap, tops } }) {
    // words come up over the hill: it stays behind it until they are past
    const herdTo = top.harness[1], [appFrom, appTo] = top.anywhere, nightFrom = top.anytime[0];
    const comes = y > herdTo + V * .02 ? 1 - step(appFrom - V * .1, appFrom + V * .08, y) : 0;
    const waits = wide ? 0 : step(appTo, appTo + V * .22, y) * (1 - step(nightFrom - V * .24, nightFrom + V * .04, y)), ducks = Math.max(comes, waits);
    const ground = scene.ground("front", x), feet = ground + size * (wide ? .15 : .2), at = feet - leap * size * .22 * (1 - ducks) + ducks * size;
    const asks = answer === null && near("anytime", .02) && part("anytime") > .2;
    const visited = pointed(1400) && !near("harness") && Math.hypot(pointer[0] - x, pointer[1] - (ground - size * .4)) < size * .75;
    const poke = clamp((now - nudgedAt) / 700), wobble = poke < 1 ? Math.sin(poke * Math.PI * 3) * Math.exp(-poke * 2.7) : 0;
    const nod = answer === null ? 0 : clamp(1 - (now - answeredAt) / 1100), open = asks || visited || now - nudgedAt < 1500 ? 1 : 0;
    const goal = asks ? (wide ? [-3.2, 1.2] : [0, -2.4])
      : visited ? [clamp((pointer[0] - x) / size * 9, -4, 4), clamp((pointer[1] - tops.front + size * .3) / size * 9, -3, 3)] : [0, 0];
    ovisEyes += (open - ovisEyes) * ease(9);
    gaze[0] += (goal[0] - gaze[0]) * ease(8); gaze[1] += (goal[1] - gaze[1]) * ease(8);
    if (x < W + size) scene.sheep(1, "ovis", {
      x, y: at, size, eyes: ovisEyes, gaze, tilt: nod * Math.sin(nod * 9) * .05 + wobble * .05,
      squash: 1 + .007 * breath + leap * .03 - Math.abs(wobble) * .07,
    });
    // the button to nudge it lies over it, and its words above
    const scrolled = scrollY - top.hero[0];
    Object.assign(nudge.style, {
      width: `${size * .8}px`, height: `${size * .72}px`, transform: `translate(${x - size * .4}px, ${at - size * .8 + scrolled}px)`,
      visibility: y < V * .7 ? "visible" : "hidden",
    });
    bubble.style.transform = `translate(${clamp(x - size * .1, 12, W - bubble.offsetWidth - 12)}px, ${at - size * .86 + scrolled}px)`;
    return { shadow: [x, feet - size * .02, size * .52, .5], moving: Math.abs(ovisEyes - open) > .01 };
  }

  /** Act one: the herd comes over the fence, one at a time, and is counted. Then the pointer is its sheepdog. */
  function drawHerd({ dt, ease, time, breath, near, part, pointed }, mascot) {
    const shadows = [mascot.shadow], standing = [];
    let latest = -1, stirring = false;
    if (near("harness", .9)) {
      const [from, to] = top.harness, act = part("harness"), built = step(from - V * .55, from - V * .05, y);
      const leaving = step(to + V * .02, to + V * (wide ? .5 : .34), y), fall = leaving * H * .5;
      const onWool = (x, at) => Math.max(at, scene.ground("front", x) + fleece * .12), gate = onWool(fence.x, H * .80);
      homes.forEach((home, i) => {
        const way = clamp((act - .02 - i * .068) / .15), comes = way < 1;
        if (way <= 0) return;
        const run = 1 - (1 - way) ** 1.6, ahead = lerp(W + fleece * .8, home.x, run), { size } = home, off = away[i];
        // one long leap over the fence, short hops after it
        const past = Math.abs(ahead - fence.x), over = clamp(1 - past / (fence.w * 1.05));
        const hop = comes ? Math.abs(Math.sin(past / (fleece * .95) * Math.PI)) * .20 * (1 - over) : 0;
        if (ahead < W - size * .1) latest = i;
        if (!comes && pointed(2500)) {
          const dx = home.x + off.x - pointer[0], dy = (home.y - size * .4 + off.y - pointer[1]) * 1.4, far = Math.hypot(dx, dy) || 1;
          const push = Math.max(0, fleece * 1.25 - far) / far * dt;
          off.vx += dx * push * 26; off.vy += dy * push * 12;
        }
        off.vx = (off.vx - off.x * 26 * dt) * Math.exp(-dt * 6.5); off.vy = (off.vy - off.y * 26 * dt) * Math.exp(-dt * 6.5);
        off.x += off.vx * dt; off.y += off.vy * dt;
        const pace = Math.hypot(off.vx, off.vy);
        if (pace > 3 || Math.hypot(off.x, off.y) > .6) stirring = true;
        const x = comes ? ahead : clamp(ahead + off.x, size * .3, W - size * .3);
        const at = onWool(x, lerp(H * .80, home.y, step(.2, 1, run)) + off.y) + fall;
        const lift = Math.sin(over * Math.PI / 2) ** 1.2 * .95 + hop + clamp(pace / 140) * Math.abs(Math.sin(time * 13 + i)) * .16;
        const called = !comes && pointed(2500) ? Math.hypot(x - pointer[0], at - size * .4 - pointer[1]) / size : 9;
        eyes[i] = lerp(eyes[i] ?? 1, comes || called < .8 || (i === latest && act < .97) ? 1 : 0, ease(7));
        standing.push({
          i, x, at, size, lift: lift * size, comes, called,
          tilt: (comes ? (ahead > fence.x ? .09 : -.07) * over : 0) + clamp(off.vx / 900, -.12, .12),
          squash: 1 + lift * .10 - (hop > 0 && hop < .02 ? .05 : 0) + .010 * breath * (i % 2 ? 1 : -1),
        });
        shadows.push([x, at - size * .03, size * (.50 - lift * .12), .55 * (1 - clamp(lift) * .55)]);
      });
      shadows.push([fence.x, gate + fall + fence.w * .30, fence.w * .45, .42 * built]);
      scene.ridge("front", 0, shadows);
      // the nearer ones over the ones behind them, and the fence among them
      for (const one of [...standing, { at: gate + fall }].sort((a, b) => a.at - b.at)) {
        if (one.i !== undefined) scene.sheep(1, herd[one.i], { x: one.x, y: one.at - one.lift, size: one.size, tilt: one.tilt, squash: one.squash, eyes: eyes[one.i], fog: leaving * .3 });
        else if (built > 0) scene.sprite(1, "fence", "#c99a6b", { x: fence.x, y: one.at - fence.w * .06, w: fence.w, alpha: built });
      }
    } else scene.ridge("front", 0, shadows);

    names.forEach((li, i) => li.classList.toggle("on", i <= latest));
    // the tag names the one that comes, or the one the pointer calls on
    const called = standing.filter((one) => one.called < .8).sort((a, b) => a.called - b.called)[0];
    const named = called ?? standing.find((one) => one.i === latest && one.comes);
    count.style.visibility = named && scrollY < top.harness[1] + V * .2 ? "visible" : "hidden";
    if (named) {
      if (count.dataset.names !== herd[named.i]) {
        count.dataset.names = herd[named.i]; countNumber.textContent = named.i + 1; countName.textContent = names[named.i].textContent;
        $("svg", count)?.remove(); countName.before($("svg", names[named.i]).cloneNode(true));
      }
      const across = count.offsetWidth, scrolled = Math.max(0, scrollY - top.harness[1]);
      count.style.transform = `translate(${clamp(named.x - across / 2, 10, W - across - 10)}px, ${named.at - named.lift - named.size * .86 - 46 + scrolled}px)`;
    }
    return stirring;
  }

  const place = (el, x, at, scale = 1) => { el.style.visibility = "visible"; el.style.transform = `translate3d(${x}px, ${at}px, 0) scale(${scale})`; };
  const hide = (el) => { el.style.visibility = "hidden"; };

  /** Act two: the app on every screen. In the night the phone comes back with what the agent did with the answer. */
  function placeApp({ ease, breath, near, part }) {
    const [from, to] = top.anywhere, here = near("anywhere", 1), at = here ? Math.min(3, Math.floor(part("anywhere") * 4)) : -1;
    const risen = step(from - V * .62, from + V * .02, y), gone = step(to + V * .02, to + V * .55, y), standing = here && risen > 0 && gone < 1;
    places.forEach((el, i) => el.classList.toggle("on", i === at));
    desk.classList.toggle("browser", at === 1);

    const reply = answer !== null && near("anytime", .3) ? 1 : 0, middle = (W - phone.offsetWidth) / 2, sway = breath * 2;
    rise.phone = Math.abs(reply - rise.phone) < .003 ? reply : lerp(rise.phone, reply, ease(4.5));
    const replies = rise.phone > 0 && !near("anywhere", .6), sunk = (1 - risen + gone) * H, pocket = wide ? step(.44, .56, part("anywhere")) : 1;
    devices.classList.toggle("told", replies);
    if (replies) {
      show(answer === "yes" ? "approved" : "refused");
      const [dusk, dawn] = top.anytime, passed = (step(dawn, dawn + V * .5, y) * .6 + 1 - step(dusk - V * .38, dusk + V * .02, y)) * H;
      place(phone, wide ? W * .47 : middle, lerp(H, wide ? H * .245 : Math.max(H * .315, under.say), rise.phone) + sway + passed);
    } else if (standing) {
      show(at === 3 ? "workspaces" : "chat"); fetchShot("workspaces");
      place(phone, wide ? W * .775 : middle, lerp(H * 1.05, wide ? H * .265 : Math.max(H * .435, under.places), pocket) + sunk + sway);
    } else hide(phone);
    if (standing && wide) place(desk, W - desk.offsetWidth - Math.max(36, W * .05) - pocket * W * .035, H * (.268 + pocket * .02) + sunk - sway, 1 - pocket * .06);
    else hide(desk);
  }

  /** Act three: the night, and one question in it. */
  function playNight({ now, dt, near, part, story: { size } }) {
    const act = part("anytime");
    if (near("anytime", 1)) {
      if (act > .05) { fetchShot("approved"); fetchShot("refused"); }
      const [dusk, asked, dawn, day] = [18 * 60 + 10, 22 * 60 + 40, 29 * 60 + 20, 31 * 60 + 10];
      const minutes = act < .2 ? lerp(dusk, asked, act / .2) : act < .76 ? lerp(asked, dawn, (act - .2) / .56) : lerp(dawn, day, clamp((act - .76) / .2));
      const time = `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${Math.floor(minutes % 60 / 10)}0`;
      if (clock.textContent !== time) clock.textContent = time;
      tell(act <= .2 && answer === null ? "The herd is at work." : says(act > .86));
    }
    // the card springs up when the question comes, and away once it is answered
    const wanted = near("anytime", .6) && (answer === null ? act > .2 : now - answeredAt < 420) ? 1 : 0;
    rise.cardSpeed += ((wanted - rise.card) * 190 - rise.cardSpeed * 17) * dt; rise.card += rise.cardSpeed * dt;
    if (rise.card > .02) {
      const w = card.offsetWidth, h = card.offsetHeight, x = wide ? clamp(W * .815 - size * .42 - w * .84, Math.min(under.edge, W - w - 24), W - w - 24) : (W - w) / 2;
      const at = wide ? Math.min(H * .36, V - h - 60) : Math.max(under.say, Math.min(V * .455, V - h - 24));
      card.style.opacity = clamp(rise.card * 1.6);
      place(card, x, at + (1 - rise.card) * 70, .9 + .1 * rise.card);
    } else if (answer === null) Object.assign(card.style, { visibility: "visible", opacity: 0 }); // not seen, yet within reach of the keyboard
    else hide(card);
    card.style.pointerEvents = rise.card > .5 ? "auto" : "none";
    return Math.abs(wanted - rise.card) > .004 || Math.abs(rise.cardSpeed) > .01 || (rise.phone > 0 && rise.phone < 1);
  }

  /* ---- when it is drawn ---- */
  const live = () => root.classList.contains("live");
  const seen = () => scrollY < top.anytime[1] + V || scrollY > top.end[0] - V; // the bands cover the rest
  const go = () => {
    stirredAt = performance.now();
    if (frame || !live() || !seen()) return;
    last = performance.now() - 16; following = false; frame = requestAnimationFrame(draw);
  };
  /** Which look the header wears: the hour's, or over the bands the page's. */
  const dressHeader = () => {
    const over = scrollY > top.anytime[1] + V - 44 && scrollY < top.end[0] - 44 ? "band" : "meadow";
    if (root.dataset.over !== over) root.dataset.over = over;
  };
  const again = () => {
    if (!live()) return;
    measure(); dressHeader();
    cancelAnimationFrame(frame); frame = 0; following = false;
    stirredAt = last = performance.now();
    if (seen()) draw(last); // at once: a canvas is empty when its size is set
  };
  let size = "";
  const fit = () => {
    if (innerHeight < LOW) { plain(true); return; }
    const now = `${world.clientWidth} ${world.clientHeight}`;
    if (now !== size) { size = now; again(); }
  };
  wakeMeadow = go;
  addEventListener("scroll", () => { if (live()) { dressHeader(); go(); } }, { passive: true });
  for (const type of ["pointermove", "pointerdown"]) addEventListener(type, (e) => {
    pointer = [e.clientX, e.clientY]; pointedAt = performance.now();
    if (scrollY < V || (scrollY > top.harness[0] - V && scrollY < top.harness[1] + V)) go();
  }, { passive: true });
  document.addEventListener("ovis:theme", go);
  document.addEventListener("ovis:lang", again);
  for (const canvas of [back, front]) canvas.addEventListener("webglcontextlost", () => { broken = true; plain(); });
  new ResizeObserver(() => { if (live()) fit(); }).observe(world);
  new ResizeObserver(again).observe($("main")); // an opened answer moves what is under it
  addEventListener("resize", () => { // a phone turned on its side, and back
    if (live()) {
      if (innerHeight < LOW) plain(true); else if (size !== `${world.clientWidth} ${world.clientHeight}` && reader) returnToPlace();
      return;
    }
    if (broken || innerHeight < LOW) return;
    root.classList.add("live"); world.insertBefore(devices, front); size = "";
    returnToPlace(); fit();
  });
  card.addEventListener("focusin", () => { if (live() && rise.card < .5) scrollTo({ top: lerp(...top.anytime, .4), behavior: "instant" }); });
  $(".cue").addEventListener("click", (e) => { e.preventDefault(); scrollTo({ top: lerp(...top.harness, .13), behavior: "smooth" }); }); // where the first one jumps
  fit();
  world.classList.add("on");
  document.fonts.ready.then(again); // the words may end elsewhere in their own font
}

/** Without the meadow the page is an ordinary one: its acts are sections, its app screens stand still. */
function plain(turned = false) {
  if (!root.classList.contains("live")) return;
  if (!turned || !reader) notePlace(); // a turned view has its new size already: there the place is the one from before
  root.classList.remove("live", "narrow");
  const devices = $(".world .devices");
  if (devices) $("#anywhere .pin").append(devices);
  for (const el of $$(".devices > *, .card, .nudge, .bubble, .count")) el.removeAttribute("style");
  returnToPlace();
}
if (root.classList.contains("live")) start().catch((error) => { console.warn("ovis.sh: the meadow does not draw here", error); broken = true; plain(); });
