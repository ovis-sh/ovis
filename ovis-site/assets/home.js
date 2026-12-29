// The home page: its small controls first, then, where html.live says so, its acts over the meadow.
import { meadow, between, HOUR } from "./world.js";

const root = document.documentElement;
const $ = (query, from = document) => from.querySelector(query), $$ = (query, from = document) => [...from.querySelectorAll(query)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const step = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const words = (en) => window.ovisT(en);

/* ---- controls ---- */
const themeButton = $(".theme-toggle");
const nameTheme = () => themeButton.setAttribute("aria-label", words(root.dataset.theme === "night" ? "Switch to day mode" : "Switch to night mode"));
themeButton.addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "night" ? "day" : "night";
  try { localStorage.setItem("ovis-theme", root.dataset.theme); } catch {}
  nameTheme(); document.dispatchEvent(new Event("ovis:theme"));
});
nameTheme(); document.addEventListener("ovis:lang", nameTheme);

for (const button of $$("[data-copy]")) button.addEventListener("click", async () => {
  let done = true;
  try { await navigator.clipboard.writeText(button.dataset.copy); } catch { done = false; }
  button.dataset.tip = words(done ? "Copied" : "Copy failed"); button.classList.add("is-copied");
  setTimeout(() => { button.classList.remove("is-copied"); button.dataset.tip = button.dataset.tipDefault; }, 2000);
});

// the count in the page stays when GitHub does not answer
fetch("https://api.github.com/repos/ovis-sh/ovis").then((r) => (r.ok ? r.json() : null)).then((repo) => {
  const n = repo?.stargazers_count;
  if (typeof n === "number") for (const el of $$("[data-gh-stars]")) el.textContent = n >= 1000 ? `${(Math.floor(n / 100) / 10).toFixed(1).replace(/\.0$/, "")}k` : String(n);
}).catch(() => {});

/* ---- the card: the same question the app shows, answered here ---- */
const card = $(".card"), sayLine = $(".say");
let answer = null, answeredAt = 0;
const says = (morning) => answer === null ? (morning ? "Good morning. It waited for you." : "Codex has a question.") : morning ? "Good morning. All quiet." : answer === "yes" ? "Answered. Codex goes on." : "Answered. Codex won't push.";
let said = "";
const tell = (en) => { if (en === said) return; said = en; sayLine.textContent = words(en); };
document.addEventListener("ovis:lang", () => { sayLine.textContent = said && words(said); });
let onAnswer = () => {};
for (const button of $$("button", card)) button.addEventListener("click", () => {
  if (answer !== null) return;
  answer = button.dataset.answer; answeredAt = performance.now();
  card.classList.add("told"); button.classList.add("picked");
  sayLine.tabIndex = -1; sayLine.focus({ preventScroll: true }); // the card goes away: the focus stays with the story
  tell(says(false)); onAnswer();
});
tell(says(false));

/* ---- the mascot's words ---- */
const nudge = $(".nudge"), bubble = $(".bubble"), NOTES = ["All panes quiet.", "Watching the herd.", "Sessions stay on your PC.", "zZz…"];
let note = -1, quiet = 0, poked = -1e9;
nudge.addEventListener("click", () => {
  note = (note + 1) % NOTES.length; poked = performance.now();
  bubble.textContent = words(NOTES[note]); bubble.hidden = false;
  clearTimeout(quiet); quiet = setTimeout(() => { bubble.hidden = true; }, 2600);
  onAnswer();
});

/* ---- the acts ---- */
const LOW = 540; // pixels: under this the words and the meadow do not fit; the page's head asks for it too
let broken = false;
async function start() {
  const world = $(".world"), [back, front] = $$("canvas", world), scene = await meadow(back, front);
  if (!scene) throw new Error("no WebGL");
  const acts = { hero: $(".hero"), harness: $("#harness"), anywhere: $("#anywhere"), anytime: $("#anytime"), end: $(".end") };
  const devices = $(".devices"), desk = $(".window", devices), phone = $(".phone", devices), screen = $(".screen", phone);
  world.insertBefore(devices, front); // between the two canvases: the app stands behind the near ridge
  const chat = $$("img", screen);
  const picture = (name) => ["light", "dark"].map((look) => {
    const img = new Image(780, 1688);
    img.className = `shot-${look}`; img.alt = ""; img.src = `assets/demo/${name}-phone-${look}.webp`;
    screen.append(img); return img;
  });
  const shots = { chat }; // the other screens are fetched when their act is near
  const show = (name) => { shots[name] ??= picture(name); for (const [key, imgs] of Object.entries(shots)) for (const img of imgs) img.classList.toggle("on", key === name); };

  const names = $$(".names li"), HERD = names.map((li) => li.dataset.agent), count = $(".count"), countNumber = $("b", count), countName = $("span", count), places = $$(".places > div"), clock = $(".clock");
  let W = 0, H = 0, V = 0, wide = true, unit = 100, top = {}, KEYS = [], homes = [], fence = [0, 0], flockSize = 100, under = {};

  /** Where the acts begin and end on the page, and what the meadow looks like there. */
  function measure() {
    W = world.clientWidth; H = world.clientHeight; V = $(".pin").clientHeight; wide = W > 760 && W > H * .9; root.classList.toggle("narrow", !wide); unit = Math.max(62, W / 12.4);
    scene.size(W, H, ratio);
    for (const [name, el] of Object.entries(acts)) { const from = el.getBoundingClientRect().top + scrollY; top[name] = [from, from + Math.max(1, el.offsetHeight - V)]; }
    const foot = (el) => el.offsetTop + el.offsetHeight; // where the words of an act end
    under = { hero: Math.max(...$$(".hero > :is(.dl-row, .dl-note)").map(foot)), names: foot($(".names")), places: foot($(".places")) + 16, say: foot(sayLine) + 14 };
    const below = (part, end, gap) => Math.min(.66, Math.max(part, end / H + gap)); // the sun and the clouds keep off them
    // ridges: how far down the view each starts; ovis: across the view and how big
    const big = wide ? Math.min(H * .56, W * .40) : Math.min(W * .80, H * .34, Math.max(90, (H * .93 - under.hero - 8) / .525)), hill = wide ? 0 : clamp((under.hero + big * .525 + 8) / H, .845, .93), small = wide ? H * .25 : H * .17, awake = wide ? Math.min(H * .58, W * .36) : Math.min(W * .74, H * .34); // the mascot's sizes
    const hero = wide ? { far: .55, mid: .60, near: .655, front: .765 } : { far: .70, mid: .735, near: .775, front: hill, disc: .262, cloud: below(.60, under.hero, .05) };
    const lawn = Math.max(.56, under.names / H + .02), flock = wide ? { far: lawn - .14, mid: lawn - .10, near: lawn - .06, front: lawn } : { far: .47, mid: .50, near: .54, front: .585, disc: below(.455, under.names, .05), cloud: below(.505, under.names, .08) };
    const stand = wide ? { far: .58, mid: .63, near: .70, front: .84 } : { far: .56, mid: .61, near: .68, front: .84, disc: below(.50, under.places, .06), cloud: below(.47, under.places, .05) };
    const wake = wide ? { far: .56, mid: .61, near: .68, front: .80 } : { far: .62, mid: .66, near: .72, front: .82, disc: .405, cloud: below(.44, under.say, .06) };
    const key = (y, day, night, tops, cam, x, size) => ({ y, hour: [HOUR[day], HOUR[night]], tops, cam, x: x * W, size });
    const a = top.harness, b = top.anywhere, c = top.anytime, e = top.end[0], through = (s, t) => lerp(s[0], s[1], t);
    KEYS = [
      key(0, "morning", "night", hero, 0, wide ? .815 : .5, big),
      key(a[0], "noon", "night", flock, 3.2, 1.35, small), key(a[1], "noon", "night", flock, 3.2, 1.35, small),
      key(b[0], "evening", "dusk", stand, 7.4, wide ? .16 : .15, small), key(b[1], "evening", "dusk", stand, 7.4, wide ? .16 : .15, small),
      key(c[0], "evening", "dusk", wake, 11.5, wide ? .82 : .5, awake), key(through(c, .16), "dusk", "night", wake, 11.5, wide ? .82 : .5, awake),
      key(through(c, .36), "night", "night", wake, 11.5, wide ? .82 : .5, awake), key(through(c, .76), "night", "night", wake, 11.5, wide ? .82 : .5, awake),
      key(through(c, .96), "dawn", "dawn", wake, 11.5, wide ? .82 : .5, awake),
      key(e - V * .4, "dusk", "night", hero, 15.6, wide ? .815 : .5, big), key(e + V, "dusk", "night", hero, 15.6, wide ? .815 : .5, big),
    ];
    // the herd's places on the front ridge: the first to come goes furthest
    const rows = wide ? 2 : 3, across = HERD.length / rows, from = wide ? .035 : .01, span = wide ? .80 : .84;
    flockSize = wide ? Math.min(W / 8.2, H * .205, H * (1 - lawn) * .47) : Math.min(W / 4.5, H * .115);
    homes = HERD.map((_, i) => {
      const row = i % rows, column = Math.floor(i / rows), stray = (n) => Math.sin(i * 7.3 + n) * .5; // a herd, not a parade
      return [W * (from + (column + .5 - (row - (rows - 1) / 2) * .36 + stray(1) * .24) / across * span), H * ((wide ? [Math.max(.765, lawn + .185), .945][row] : [.72, .82, .925][row]) + stray(4) * (wide ? .03 : .02))];
    });
    fence = [W * (wide ? .905 : .90), flockSize * (wide ? .95 : .9)];
    const deskWidth = Math.min(W * .56, (H * .62 - 38) / .643); desk.style.width = `${deskWidth}px`;
    phone.style.width = `${wide ? Math.min(H * .33, W * .22) : Math.min(W * .66, H * .33)}px`;
    if (parseFloat(phone.style.width) < 40) throw new Error("no room");
    draw(performance.now());
  }

  /** The meadow at a point of the page. */
  function at(y) {
    let i = 0;
    while (i < KEYS.length - 2 && y >= KEYS[i + 1].y) i++;
    const a = KEYS[i], b = KEYS[i + 1], t = clamp((y - a.y) / (b.y - a.y)), s = step(0, 1, t), hours = [0, 1].map((n) => between(a.hour[n], b.hour[n], t));
    const tops = Object.fromEntries(Object.keys(a.tops).map((k) => [k, lerp(a.tops[k], b.tops[k], s) * H])), run = Math.abs(b.x - a.x);
    const leaps = Math.max(1, Math.round(run / (W * .22))); // it hops where it goes
    return { hour: dusk <= 0 ? hours[0] : dusk >= 1 ? hours[1] : between(hours[0], hours[1], dusk), tops, cam: lerp(a.cam, b.cam, s), x: lerp(a.x, b.x, s), size: lerp(a.size, b.size, s), leap: run > 4 ? Math.abs(Math.sin(Math.PI * leaps * s)) : 0 };
  }

  let ratio = Math.min(devicePixelRatio, 2), slow = 0;
  const keepUp = (ms) => { // `ms` since the frame before, while frames follow each other
    slow = clamp(slow + (ms > 26 ? 1 : -.5), 0, 40);
    if (slow < 24) return;
    slow = 0;
    if (ratio > .8) { ratio = Math.max(.75, ratio * .72); scene.size(W, H, ratio); } else if (ms > 70) throw new Error("too slow");
  };
  let y = scrollY, dusk = root.dataset.theme === "night" ? 1 : 0, last = 0, frame = 0, running = false, wake = performance.now(), dog = null, dogAt = -1e9;
  const eyes = { ovis: 0 }, away = HERD.map(() => [0, 0, 0, 0]), look = [0, 0], up = { desk: 0, phone: 0, card: 0, cardSpeed: 0 };

  function draw(now) { try { paint(now); } catch (error) { cancelAnimationFrame(frame); console.warn("ovis.sh: the meadow stops here", error); broken = true; plain(); } }
  function paint(now) {
    const gap = now - last, dt = clamp(gap / 1000, 0, .05); last = now; if (running && gap < 400) keepUp(gap); running = false;
    const ease = (rate) => 1 - Math.exp(-dt * rate), time = now / 1000;
    if (Math.abs(scrollY - y) > V * 1.1) y = scrollY; // a link or a key leaps: so does the meadow
    y += (scrollY - y) * ease(11); if (Math.abs(scrollY - y) < .3) y = scrollY;
    const night = root.dataset.theme === "night" ? 1 : 0; dusk = clamp(dusk + Math.sign(night - dusk) * dt / 1.1); if (Math.abs(night - dusk) < .02) dusk = night;
    const part = (name) => clamp((y - top[name][0]) / (top[name][1] - top[name][0])), near = (name, margin = 0) => y > top[name][0] - V * margin && y < top[name][1] + V * margin;
    const now_ = at(y), { hour: light, tops, cam, size } = now_;
    // breath, drift and the stars move for a few seconds after anything happened, then rest
    const life = clamp((wake + 4800 - now) / 1400), breath = Math.sin(time * 1.5) * life;
    root.dataset.tone = light.tone > .5 ? "cream" : "ink";
    scene.set(light, {
      far: { scale: unit * .8, cam: cam * .2 + 3, top: tops.far }, mid: { scale: unit * .92, cam: cam * .4 + 8, top: tops.mid },
      near: { scale: unit, cam: cam * .7 + 1.2, top: tops.near }, front: { scale: unit * 1.12, cam: cam + 12.2, top: tops.front },
    });

    /* sky */
    const moonlit = light.stars, disc = H * (wide ? .125 : .075), placed = ([px, py]) => wide ? [px, py] : [.86, tops.disc / H + clamp((py - .4) * 1.5) * .7]; // beside the words, not under them
    const sun = placed(light.sun), moon = placed(light.moon), lamp = moonlit > .5 ? moon : sun;
    scene.sky(time * life + 3, Math.max(.6, tops.far / H + .12), lamp, wide ? [W * .45, H * .78] : [W, tops.cloud - H * .04]);
    scene.sprite(0, "pompom", "#ffdc9c", { x: sun[0] * W, y: sun[1] * H, w: disc, light: { L: .4, R: .4, B: .2 } , own: [1.75, 1.6, 1.4] });
    scene.sprite(0, "pompom", "#fff1da", { x: moon[0] * W, y: moon[1] * H, w: disc * .86, light: { L: .4, R: .3, B: .2 }, own: [1.45, 1.42, 1.42] });
    for (const [cx, cy, cw, drift] of wide ? [[.73, .27, .19, 1], [.95, .40, .12, .6]] : [[.84, tops.cloud / H, .34, 1], [.06, tops.cloud / H + .03, .22, .7]]) {
      scene.sprite(0, "cloud", "#ffffff", { x: W * cx - (cam * 26 + time * 3 * life) * drift, y: H * cy - (wide ? y * .02 * drift : 0), w: W * cw, fog: .12, alpha: 1 - moonlit * .72, light: { L: 1.3, T: 2, R: 1.3, B: 1.6, A: 1.55 } });
    }

    /* the far ridges, and the herd at rest on them */
    const sits = Math.max(1 - step(.1, .75, y / V), step(top.anytime[0] - V * .5, top.anytime[0] + V * .3, y));
    scene.ridge("far", .55);
    const resting = (layer, list, factor) => list.map(([agent, x, eye], i) => {
      const px = W * x, s = Math.min(H * .15, W * .15) * factor * (1 + .012 * breath * (i % 2 ? 1 : -1)), py = scene.ground(layer, px) + s * .13 + (1 - sits) * s * 1.3;
      if (sits > 0) scene.sheep(0, agent, { x: px, y: py, size: s, eyes: eye * (1 - moonlit), fog: layer === "mid" ? .16 : .04 });
      return [px, py + s * .02, s * .62, .5 * sits];
    });
    const onMid = resting("mid", wide ? [["claude", .565, 0], ["pi", .665, 1], ["hermes", .93, 0]] : [["pi", .30, 1], ["claude", .82, 0]], .82);
    scene.ridge("mid", .34, onMid);
    const onNear = resting("near", wide ? [["omp", .50, 0], ["codex", .605, 1], ["omo", .975, 0]] : [["omp", .10, 0], ["omo", .93, 1]], 1);
    scene.ridge("near", .12, onNear);

    /* the mascot, behind the front ridge */
    const act3 = part("anytime"), asked = near("anytime", .02) && act3 > .2, waits = asked && answer === null, nodding = clamp(1 - (now - answeredAt) / 1100) * (answer === null ? 0 : 1);
    const curious = now - poked < 1500 || (dog && now - dogAt < 1400 && !near("harness") && Math.hypot(dog[0] - now_.x, dog[1] - (scene.ground("front", now_.x) - size * .4)) < size * .75);
    const open = waits || curious ? 1 : 0, nudged = now - poked < 700 ? Math.sin((now - poked) / 700 * Math.PI * 3) * Math.exp(-(now - poked) / 260) : 0;
    eyes.ovis += (open - eyes.ovis) * ease(9);
    const goal = waits ? (wide ? [-3.2, 1.2] : [0, -2.4]) : curious && dog ? [clamp((dog[0] - now_.x) / size * 9, -4, 4), clamp((dog[1] - tops.front + size * .3) / size * 9, -3, 3)] : [0, 0];
    look[0] += (goal[0] - look[0]) * ease(8); look[1] += (goal[1] - look[1]) * ease(8);
    const ground = scene.ground("front", now_.x), standing = ground + size * (wide ? .15 : .2), ovisY = standing - now_.leap * size * .22;
    if (now_.x < W + size && now_.x > -size) scene.sheep(1, "ovis", { x: now_.x, y: ovisY, size, eyes: eyes.ovis, gaze: look, tilt: nodding * Math.sin(nodding * 9) * .05 + nudged * .05, squash: 1 + .007 * breath + now_.leap * .03 - Math.abs(nudged) * .07 });
    const s = nudge.style; s.width = `${size * .8}px`; s.height = `${size * .72}px`; s.transform = `translate(${now_.x - size * .4}px, ${ovisY - size * .8 + scrollY - top.hero[0]}px)`; s.visibility = y < V * .7 ? "visible" : "hidden";
    bubble.style.transform = `translate(${clamp(now_.x - size * .1, 12, W - bubble.offsetWidth - 12)}px, ${ovisY - size * .86 + scrollY - top.hero[0]}px)`;

    /* act one: the herd comes over the fence, one at a time */
    const flockIn = near("harness", .9), act1 = part("harness"), arrive = step(top.harness[0] - V * .55, top.harness[0] - V * .05, y), leave = step(top.harness[1] + V * .05, top.harness[1] + V * .8, y);
    const shadows = [[now_.x, standing - size * .02, size * .52, .5]], onStage = [];
    let latest = -1, moving = false;
    if (flockIn) {
      const fall = leave * H * .5, [fx, fw] = fence, stand = (x, yy) => Math.max(yy, scene.ground("front", x) + flockSize * .12);
      const fy = stand(fx, H * (wide ? .80 : .80));
      homes.forEach(([hx, hy], i) => {
        const p = clamp((act1 - .02 - i * .068) / .15), run = 1 - (1 - p) ** 1.6;
        if (p <= 0) return;
        const x0 = W + flockSize * .8, away_ = away[i], ox = lerp(x0, hx, run), depth = wide ? .86 + (hy / H - .75) * .9 : .92 + (hy / H - .72) * .7, sz = flockSize * depth;
        const over = clamp(1 - Math.abs(ox - fx) / (fw * 1.05)), arc = Math.sin(over * Math.PI / 2) ** 1.2; // one long leap over the fence, short hops after it
        const dist = Math.abs(ox - fx) / (flockSize * .95), hop = p < 1 ? Math.abs(Math.sin(dist * Math.PI)) * .20 * (1 - over) : 0;
        if (ox < W - sz * .1) latest = i;
        if (p >= 1 && dog && now - dogAt < 2500) { // the pointer is the sheepdog
          const dx = hx + away_[0] - dog[0], dy = (hy - sz * .4 + away_[1] - dog[1]) * 1.4, d = Math.hypot(dx, dy) || 1, reach = flockSize * 1.25;
          if (d < reach) { away_[2] += dx / d * (reach - d) * 26 * dt; away_[3] += dy / d * (reach - d) * 12 * dt; }
        }
        away_[2] += -away_[0] * 26 * dt; away_[3] += -away_[1] * 26 * dt; away_[2] *= Math.exp(-dt * 6.5); away_[3] *= Math.exp(-dt * 6.5);
        away_[0] += away_[2] * dt; away_[1] += away_[3] * dt;
        const pace = Math.hypot(away_[2], away_[3]); if (pace > 3 || Math.hypot(away_[0], away_[1]) > .6) moving = true;
        const skip = clamp(pace / 140) * Math.abs(Math.sin(time * 13 + i)) * .16, x = p < 1 ? ox : clamp(ox + away_[0], sz * .3, W - sz * .3), gy = stand(x, lerp(H * (wide ? .80 : .80), hy, step(.2, 1, run)) + away_[1]);
        const lift = arc * .95 + hop + skip, near_ = dog && now - dogAt < 2500 && Math.hypot(x - dog[0], gy - sz * .4 - dog[1]) < sz * .8;
        eyes[i] = (eyes[i] ?? 1) + ((p < 1 || near_ || i === latest && act1 < .97 ? 1 : 0) - (eyes[i] ?? 1)) * ease(7);
        onStage.push({ i, x, y: gy + fall, lift: lift * sz, sz, tilt: (p < 1 ? (ox > fx ? .09 : -.07) * over : 0) + clamp(away_[2] / 900, -.12, .12), squash: 1 + lift * .10 - (hop > 0 && hop < .02 ? .05 : 0) + .010 * breath * (i % 2 ? 1 : -1), near: near_, comes: p < 1 });
        shadows.push([x, gy + fall - sz * .03, sz * (.50 - lift * .12), .55 * (1 - clamp(lift) * .55)]);
      });
      shadows.push([fx, fy + fall + fw * .30, fw * .45, .42 * arrive]);
      scene.ridge("front", 0, shadows);
      const posts = { y: fy + fall, draw: () => arrive > 0 && scene.sprite(1, "fence", "#c99a6b", { x: fx, y: fy + fall - fw * .06, w: fw, alpha: arrive }) };
      for (const it of [...onStage, posts].sort((p, q) => p.y - q.y)) it.draw ? it.draw() : scene.sheep(1, HERD[it.i], { x: it.x, y: it.y - it.lift, size: it.sz, tilt: it.tilt, squash: it.squash, eyes: eyes[it.i], fog: leave * .3 });
    } else scene.ridge("front", 0, shadows);
    names.forEach((li, i) => li.classList.toggle("on", i <= latest));
    const met = onStage.filter((it) => it.near && !it.comes).sort((p, q) => Math.hypot(p.x - dog[0], p.y - dog[1]) - Math.hypot(q.x - dog[0], q.y - dog[1]))[0], named = met ?? onStage.find((it) => it.i === latest && it.comes); // the one that comes, or the one that is called on
    count.style.visibility = named && leave < .1 ? "visible" : "hidden";
    if (named) {
      if (count.dataset.at !== String(named.i)) { count.dataset.at = named.i; countNumber.textContent = named.i + 1; countName.textContent = names[named.i].textContent; $("svg", count)?.remove(); countName.before($("svg", names[named.i]).cloneNode(true)); }
      const cw = count.offsetWidth; count.style.transform = `translate(${clamp(named.x - cw / 2, 10, W - cw - 10)}px, ${named.y - named.lift - named.sz * .86 - 46 - (scrollY - Math.min(scrollY, top.harness[1]))}px)`;
    }

    /* act two: the app, on every screen */
    const act2 = part("anywhere"), risen = step(top.anywhere[0] - V * .62, top.anywhere[0] + V * .02, y), gone = step(top.anywhere[1] + V * .02, top.anywhere[1] + V * .55, y), stop = near("anywhere", 1) ? Math.min(3, Math.floor(act2 * 4)) : -1;
    places.forEach((el, i) => el.classList.toggle("on", i === stop || (!wide && stop < 0)));
    desk.classList.toggle("browser", stop === 1);
    const pocket = wide ? step(.44, .56, act2) : 1, phoneHeight = phone.offsetHeight, deskWidth = desk.offsetWidth;
    if (risen > 0 && near("anywhere", 1)) { show(stop === 3 ? "workspaces" : "chat"); shots.workspaces ??= picture("workspaces"); }
    const place = (el, x, yy, scale, seen) => { el.style.visibility = seen ? "visible" : "hidden"; if (seen) el.style.transform = `translate3d(${x}px, ${yy}px, 0) scale(${scale})`; };
    const sway = breath * 2, fallen = (1 - risen + gone) * H;
    const result = answer !== null && near("anytime", .3) ? 1 : 0; up.phone += (result - up.phone) * ease(4.5); if (up.phone < .002) up.phone = 0;
    const told = up.phone > 0 && !near("anywhere", .6); devices.classList.toggle("told", told);
    if (told) { // what the phone shows after an answer
      show(answer === "yes" ? "approved" : "refused");
      place(phone, wide ? W * .47 : (W - phone.offsetWidth) / 2, lerp(H, wide ? H * .245 : Math.max(H * .315, under.say), up.phone) + sway + step(top.anytime[1], top.anytime[1] + V * .5, y) * H * .6, 1, true);
    } else place(phone, wide ? W * .775 : (W - phone.offsetWidth) / 2, lerp(H * 1.05, wide ? H * .265 : Math.max(H * .435, under.places), pocket) + fallen + sway, 1, risen > 0 && gone < 1 && near("anywhere", 1));
    place(desk, W - deskWidth - (wide ? Math.max(36, W * .05) : 0) - pocket * W * .035, H * .268 + fallen + pocket * H * .02 - sway, 1 - pocket * .06, wide && risen > 0 && gone < 1 && near("anywhere", 1));

    /* act three: the night, and one question in it */
    if (near("anytime", 1)) {
      if (act3 > .05) shots.approved ??= (picture("refused"), picture("approved"));
      const minutes = act3 < .2 ? lerp(18 * 60 + 10, 22 * 60 + 40, act3 / .2) : act3 < .76 ? lerp(22 * 60 + 40, 29 * 60 + 20, (act3 - .2) / .56) : lerp(29 * 60 + 20, 31 * 60 + 10, clamp((act3 - .76) / .2));
      const text = `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(Math.floor(minutes % 60 / 10) * 10).padStart(2, "0")}`;
      if (clock.textContent !== text) clock.textContent = text;
      tell(act3 <= .2 && answer === null ? "The herd is at work." : says(act3 > .86));
    }
    const want = near("anytime", .6) && (act3 > .2 || answer !== null) && (answer === null || now - answeredAt < 420) ? 1 : 0;
    up.cardSpeed += ((want - up.card) * 190 - up.cardSpeed * 17) * dt; up.card += up.cardSpeed * dt;
    const cw = card.offsetWidth, ch = card.offsetHeight, shown = up.card > .02;
    card.style.visibility = shown ? "visible" : "hidden"; card.style.opacity = clamp(up.card * 1.6);
    if (shown) card.style.transform = `translate(${wide ? clamp(W * .82 - size * .42 - cw * .84, 24, W - cw - 24) : (W - cw) / 2}px, ${(wide ? Math.min(H * .36, V - ch - 60) : Math.max(under.say, Math.min(V * .455, V - ch - 24))) + (1 - up.card) * 70}px) scale(${.9 + .1 * up.card})`;

    // rest when nothing moves
    const busy = y !== scrollY || dusk !== night || life > 0 || moving || Math.abs(eyes.ovis - open) > .01 || Math.abs(want - up.card) > .004 || Math.abs(up.cardSpeed) > .01 || Math.abs(result - up.phone) > .004;
    running = busy && seen(); frame = running ? requestAnimationFrame(draw) : 0;
  }

  // the bands cover the meadow: nothing is drawn under them
  const over = () => { const on = scrollY > top.anytime[1] + V - 44 && scrollY < top.end[0] - 44 ? "band" : ""; if (root.dataset.over !== on) root.dataset.over = on; };
  const seen = () => scrollY < top.anytime[1] + V || scrollY > top.end[0] - V;
  const go = () => { wake = performance.now(); if (!frame && seen() && root.classList.contains("live")) { last = performance.now() - 16; frame = requestAnimationFrame(draw); } };
  onAnswer = go;
  $(".cue").addEventListener("click", (e) => { e.preventDefault(); scrollTo({ top: top.harness[0], behavior: "smooth" }); });
  addEventListener("scroll", () => { over(); go(); }, { passive: true });
  document.addEventListener("ovis:theme", go);
  document.addEventListener("ovis:lang", () => { measure(); go(); });
  for (const type of ["pointermove", "pointerdown"]) addEventListener(type, (e) => { dog = [e.clientX, e.clientY]; dogAt = performance.now(); if (scrollY < V || scrollY > top.harness[0] - V && scrollY < top.harness[1] + V) go(); }, { passive: true });
  back.addEventListener("webglcontextlost", () => { broken = true; plain(); });
  let sizes = "";
  const live = () => root.classList.contains("live");
  const fit = () => {
    if (!live()) return;
    if (innerHeight < LOW) { plain(); return; }
    const now = `${world.clientWidth} ${world.clientHeight}`;
    if (now !== sizes) { sizes = now; measure(); }
    over(); go();
  };
  new ResizeObserver(fit).observe(world);
  addEventListener("resize", () => {
    if (live() || broken || innerHeight < LOW) return;
    root.classList.add("live"); world.insertBefore(devices, front); sizes = ""; fit();
  });
  document.fonts.ready.then(() => { if (live()) { measure(); go(); } });
  fit(); world.classList.add("on");
}

/** Without the meadow the page is an ordinary one: its acts are sections, its app screens stand still. */
function plain() {
  if (!root.classList.contains("live")) return;
  root.classList.remove("live", "narrow");
  const devices = $(".world .devices");
  if (devices) $("#anywhere .pin").append(devices);
  for (const el of $$(".devices > *, .card, .nudge, .bubble, .count")) el.removeAttribute("style");
}
if (root.classList.contains("live")) start().catch((error) => { console.warn("ovis.sh: the meadow does not draw here", error); plain(); });
