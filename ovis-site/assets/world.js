// The meadow of the home page: wool ridges, the herd and the sky, lit for any hour of the day.
//
// Nothing here is lit in advance. Every picture in assets/world/ was rendered once per lamp (left, front,
// right, behind and the sky) and holds those five pictures of light in its colour channels, one tile
// under the other: tile 1 is left, front, right; tile 2 is sky, coverage, behind; the sheep's tile 3 is
// face, ear. The shaders below mix the five with the colours of the hour and the dye of the wool, so one
// picture of a sheep is every sheep of the herd, at any time of day.

const REPEAT = 20; // a ridge's picture is this many units wide and starts again after them
const DRAWN = 320; // the owner's drawing of the sheep, in its own units (apps/mobile/web/ovis-sheep.svg)
const BASE = 0.864; // where the wool of a sheep ends, down its square picture
const MARKS = { x: 100, y: 155, w: 120, h: 48, scale: 4, frames: 17 }; // eyes and muzzle, cut from the drawing

const SHADOWS = 16; // sheep and fence posts that can stand on the front ridge

const linear = (v) => v ** 2.2;
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const dye = (hex) => rgb(hex).map(linear);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

const VERTEX = `#version 300 es
in vec2 p; uniform vec4 box; uniform vec3 turn; uniform vec2 view; out vec2 uv;
void main() {
  uv = p;
  vec2 d = box.xy + p * box.zw - turn.yz;
  float s = sin(turn.x), c = cos(turn.x);
  vec2 q = (turn.yz + vec2(d.x * c - d.y * s, d.x * s + d.y * c)) / view * 2. - 1.;
  gl_Position = vec4(q.x, -q.y, 0., 1.);
}`;
/** The evening falls where the words are first: shade is from, to (pixels), across (1) or down (0) the view, how deep. */
const DUSK = [.50, .46, .66], SHADE = `
uniform vec4 shade;
vec3 shaded(vec2 px) { return mix(vec3(1.), vec3(${DUSK}), shade.w * (1. - smoothstep(shade.x, shade.y, mix(px.y, px.x, shade.z)))); }
`;
const LIGHT = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D tex; uniform vec3 L, T, R, B, A, haze; uniform float fog;
vec3 lamps(vec3 a, vec3 b) {
  a = pow(a, vec3(2.2)); b = pow(b, vec3(2.2));
  return a.r * L + a.g * T + a.b * R + b.r * A + b.b * B;
}
// never brighter than white: Safari draws a premultiplied colour above its alpha as another colour
vec3 screen(vec3 c) { c = mix(c, haze, fog); return min(pow(c / (1. + c * .09), vec3(1. / 2.2)), 1.); }
`;
const RIDGE = `${LIGHT}${SHADE}
uniform vec4 box; uniform vec3 wool; uniform float scale, cam, high; uniform vec4 blob[${SHADOWS}]; uniform int blobs;
void main() {
  vec2 px = box.xy + uv * box.zw;
  float v = uv.y * box.w / (high * scale), over = mod(max(v - .92, 0.), .8);
  v = v < .92 ? v : .92 - (over < .4 ? over : .8 - over); // below its picture the slope goes on, mirrored
  float u = (px.x / scale + cam) / ${REPEAT}.;
  vec3 a = texture(tex, vec2(u, clamp(v, .004, .996) * .5)).rgb, b = texture(tex, vec2(u, .5 + clamp(v, .004, .996) * .5)).rgb;
  vec3 light = lamps(a, b);
  for (int i = 0; i < blobs; i++) { vec2 d = (px - blob[i].xy) / vec2(blob[i].z, blob[i].z * .42); light *= 1. - blob[i].w * exp(-dot(d, d)); }
  float cover = smoothstep(.12, .82, b.g);
  o = vec4(screen(wool * light) * shaded(px) * cover, cover);
}`;
const SPRITE = `${LIGHT}
uniform vec3 wool; uniform float alpha;
void main() {
  vec3 a = texture(tex, vec2(uv.x, clamp(uv.y, .004, .996) * .5)).rgb, b = texture(tex, vec2(uv.x, .5 + clamp(uv.y, .004, .996) * .5)).rgb;
  float cover = smoothstep(.06, .86, b.g) * alpha;
  o = vec4(screen(wool * lamps(a, b)) * cover, cover);
}`;
const SHEEP = `${LIGHT}
uniform sampler2D marks; uniform vec3 wool, face, ear, ink; uniform float eyes, alpha; uniform vec2 gaze;
float mark(vec2 f, float row) {
  if (f.x < 0. || f.x > 1. || f.y < 0. || f.y > 1.) return 0.;
  return texture(marks, vec2(f.x, (row + clamp(f.y, .02, .98)) / ${MARKS.frames + 1}.)).a;
}
float drawn(vec2 f) {
  float at = eyes * ${MARKS.frames - 1}., low = floor(at);
  return max(mark(f, 0.), mix(mark(f - gaze, 1. + low), mark(f - gaze, 1. + min(low + 1., ${MARKS.frames - 1}.)), at - low));
}
void main() {
  float y = clamp(uv.y, .004, .996) / 3.;
  vec3 a = texture(tex, vec2(uv.x, y)).rgb, b = texture(tex, vec2(uv.x, y + 1. / 3.)).rgb, m = texture(tex, vec2(uv.x, y + 2. / 3.)).rgb;
  vec3 coat = mix(mix(wool, face, smoothstep(.15, .85, m.r)), ear, smoothstep(.15, .85, m.g)), light = lamps(a, b);
  vec2 f = (uv * ${DRAWN}. - vec2(${MARKS.x}., ${MARKS.y}.)) / vec2(${MARKS.w}., ${MARKS.h}.);
  float line = drawn(f), above = drawn(f + vec2(0., .05)); // stitched on: the thread is lit from above
  coat = mix(coat, ink * (1. + 1.4 * clamp(above - line * .2, 0., 1.)), line);
  float cover = smoothstep(.06, .86, b.g) * alpha;
  o = vec4(screen(coat * light) * cover, cover);
}`;
const SKY = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
${SHADE}uniform vec3 top, middle, low, glow; uniform vec2 view, lamp; uniform float stars, time, horizon; uniform vec2 quiet;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main() {
  vec2 px = uv * view;
  float y = clamp(1. - uv.y / horizon, 0., 1.);
  vec3 c = mix(mix(low, middle, smoothstep(0., .55, y)), top, smoothstep(.35, 1., y));
  float d = distance(px, lamp) / max(view.y, view.x * .6);
  c += glow * (exp(-d * 7.) * .5 + exp(-d * 2.2) * .35);
  c *= shaded(px);
  if (stars > 0.) { // small cross stitches
    vec2 g = px / 58., id = floor(g), f = fract(g) - .5; float r = hash(id);
    if (r > .6) {
      f -= (vec2(hash(id + 3.1), hash(id + 7.7)) - .5) * .7;
      float t = hash(id + 9.) - .5, s = .022 + .05 * hash(id + 1.3) * hash(id + 5.9), k = cos(t), n = sin(t);
      f = mat2(k, n, -n, k) * f;
      float line = min(abs(f.x + f.y), abs(f.x - f.y)) * .707, w = .9 / 58.;
      float on = smoothstep(w * 1.6, w * .5, line) * smoothstep(s + w, s, max(abs(f.x), abs(f.y)));
      vec2 q = smoothstep(quiet * .9, quiet * 1.02, px); // few of them behind the words
      c += on * stars * mix(.22, 1., max(q.x, q.y)) * (.55 + .45 * sin(time * (.5 + r) + r * 90.)) * vec3(1., .94, .88) * smoothstep(.03, .5, y) * .85;
    }
  }
  o = vec4(c + (hash(px + .37) - .5) / 160., 1.); // a grain too fine to see, or the dark gradient shows its steps
}`;

/**
 * The hours the page passes. Colours of the sky are as seen; a lamp is its colour and its strength. `sun` and `moon` are where they stand, in
 * parts of the view; `tone` is what is written over the sky: 0 ink, 1 cream.
 */
const HOURS = {
  morning: { top: "#fbf4ea", middle: "#fdeadb", low: "#fbcfb8", glow: ["#ffdcae", .55], stars: 0, L: ["#ffc39c", 1.35], T: ["#fff4e6", .62], R: ["#ffffff", 0], B: ["#ffd9b0", .5], A: ["#f6e8f0", .70], hill: "#fffaf1", back: "#fff0e2", wool: "#3c4b75", sun: [.605, .175], moon: [.5, 1.2], tone: 0 },
  noon: { top: "#e4edf3", middle: "#f3f1ea", low: "#fdf0e2", glow: ["#fff3d6", .4], stars: 0, L: ["#ffe9d2", .55], T: ["#fffaf0", 1.04], R: ["#fff0de", .3], B: ["#ffffff", .3], A: ["#f4eff4", .68], hill: "#fff9ee", back: "#fdeede", wool: "#3c4b75", sun: [.63, .07], moon: [.5, 1.2], tone: 0 },
  evening: { top: "#f1e2de", middle: "#fbdcc8", low: "#f9bd9f", glow: ["#ffcf98", .5], stars: 0, L: ["#ffffff", 0], T: ["#fff0e0", .52], R: ["#ffb48c", 1.4], B: ["#ffcf9f", .55], A: ["#ecdcee", .66], hill: "#fff5e8", back: "#ffe8d8", wool: "#3c4b75", sun: [.84, .30], moon: [.3, 1.2], tone: 0 },
  dusk: { top: "#3b4470", middle: "#8a6d95", low: "#f09a8e", glow: ["#ff9a78", .42], stars: .25, L: ["#6f7bd0", .2], T: ["#b9aee0", .24], R: ["#ffa08c", .85], B: ["#ffc2ad", .95], A: ["#9291cc", .52], hill: "#ead9e4", back: "#dcb9c2", wool: "#8f90b4", sun: [.92, .68], moon: [.34, 1], tone: 1 },
  night: { top: "#0d1430", middle: "#19234a", low: "#303d72", glow: ["#8fa4ff", .13], stars: 1, L: ["#9ab0ff", .38], T: ["#b4c3ff", .22], R: ["#7f8ff0", .10], B: ["#cfdcff", .85], A: ["#6276cb", .40], hill: "#7f8cc9", back: "#54639f", wool: "#fdf1e0", face: "#2f2d3a", ear: "#6d4650", ink: "#f6efe6", sun: [.5, 1.4], moon: [.57, .16], tone: 1 },
  dawn: { top: "#2b3764", middle: "#81719c", low: "#f3a892", glow: ["#ffb086", .38], stars: .35, L: ["#ffab92", .95], T: ["#c4b6e2", .26], R: ["#6f7bd0", .16], B: ["#ffcbb2", .85], A: ["#9693cc", .52], hill: "#e9d3df", back: "#dcaeb9", wool: "#e6d6cf", sun: [.14, .70], moon: [.93, .34], tone: 1 },
};
const DAYFACE = { face: "#f9c9b6", ear: "#f0ab95", ink: "#2e3a59" };
const COLOURS = ["top", "middle", "low"], LAMPS = ["L", "T", "R", "B", "A", "glow"], DYES = ["hill", "back", "wool", "face", "ear", "ink"];
export const HOUR = Object.fromEntries(Object.entries(HOURS).map(([name, look]) => { const h = { ...DAYFACE, ...look }; return [name, {
  ...h, ...Object.fromEntries(COLOURS.map((k) => [k, rgb(h[k])])), ...Object.fromEntries(DYES.map((k) => [k, dye(h[k])])),
  ...Object.fromEntries(LAMPS.map((k) => [k, (k === "glow" ? rgb : dye)(h[k][0]).map((v) => v * h[k][1])])),
}]; }));

/** The hour that lies `t` of the way from `a` to `b`. */
export function between(a, b, t) {
  const out = {};
  for (const [key, value] of Object.entries(a)) out[key] = Array.isArray(value) ? value.map((v, i) => lerp(v, b[key][i], t)) : lerp(value, b[key], t);
  return out;
}

/** The wool of the herd, one dye per agent, in the order the page names them. */
export const HERD = {
  ovis: {}, // the mascot wears the wool, face and thread of the hour
  claude: { wool: "#d97757" }, codex: { wool: "#f6f2ea", face: "#43434b", ear: "#5a4a52", ink: "#f6efe6" }, opencode: { wool: "#4b4b55" }, pi: { wool: "#83abc9" },
  omp: { wool: "#a88fd0" }, omo: { wool: "#7ba98d" }, gajae: { wool: "#cf4f42" }, devin: { wool: "#4f7fd0" },
  grok: { wool: "#a3a3a9", face: "#3c3c44", ear: "#51464e", ink: "#f6efe6" }, hermes: { wool: "#e2ae4a" }, antigravity: { wool: "#8f9df0" }, command: { wool: "#f0a0ab" },
};
for (const [name, coat] of Object.entries(HERD)) if (name !== "ovis") for (const [k, v] of Object.entries({ ...DAYFACE, ...coat })) coat[k] = dye(v);

const cubic = (a, b, c, d, t) => b + .5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));

/** The eyes from closed to open and the muzzle, drawn once from the owner's outlines. */
function drawMarks({ eyes, muzzle }) {
  const { x, y, w, h, scale, frames } = MARKS, canvas = document.createElement("canvas");
  canvas.width = w * scale; canvas.height = h * scale * (frames + 1);
  const pen = canvas.getContext("2d");
  pen.setTransform(scale / 2, 0, 0, scale / 2, -x * scale, -y * scale);
  pen.fill(new Path2D(muzzle)); // drawn at twice the size of the rest
  for (let n = 0; n < frames; n++) {
    pen.setTransform(scale, 0, 0, scale, -x * scale, (h * (n + 1) - y) * scale);
    for (const poses of eyes) {
      const at = n / (frames - 1) * (poses.length - 1), i = Math.min(poses.length - 2, Math.floor(at));
      const [a, b, c, d] = [poses[Math.max(0, i - 1)], poses[i], poses[i + 1], poses[Math.min(poses.length - 1, i + 2)]];
      pen.beginPath();
      for (let k = 0; k < b.length; k += 2) pen.lineTo(cubic(a[k], b[k], c[k], d[k], at - i) / 10, cubic(a[k + 1], b[k + 1], c[k + 1], d[k + 1], at - i) / 10);
      pen.fill();
    }
  }
  return canvas;
}

/** One canvas and what it needs to paint: a page has two, with the app's windows between them. */
function painter(canvas, pictures) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  if (!gl) return null;
  const named = gl.getExtension("WEBGL_debug_renderer_info");
  if (/swiftshader|llvmpipe|softpipe|basic render/i.test(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER))) return null; // drawn without a graphics card
  const program = (fragment) => {
    const made = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(made, shader);
    }
    gl.bindAttribLocation(made, 0, "p"); gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made) || "The meadow's shader does not link");
    const at = {};
    for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i++) { const { name, type } = gl.getActiveUniform(made, i); at[name.replace("[0]", "")] = [gl.getUniformLocation(made, name), type]; }
    return { made, at };
  };
  const programs = { ridge: program(RIDGE), sprite: program(SPRITE), sheep: program(SHEEP), sky: program(SKY) };
  const textures = Object.fromEntries(Object.entries(pictures).map(([name, picture]) => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (!["far", "mid", "near", "front"].includes(name)) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    return [name, texture];
  }));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  let view = [1, 1], used = null;
  return {
    gl,
    size(w, h, ratio) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); view = [w, h]; gl.viewport(0, 0, canvas.width, canvas.height); },
    clear() { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); used = null; },
    draw(kind, values, picture) {
      const { made, at } = programs[kind];
      if (used !== kind) { gl.useProgram(made); used = kind; if (at.view) gl.uniform2fv(at.view[0], view); if (at.marks) { gl.uniform1i(at.marks[0], 1); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, textures.marks); gl.activeTexture(gl.TEXTURE0); } }
      if (picture) gl.bindTexture(gl.TEXTURE_2D, textures[picture]);
      for (const [name, value] of Object.entries(values)) {
        const slot = at[name];
        if (!slot) continue;
        const [where, type] = slot;
        if (type === gl.FLOAT) gl.uniform1f(where, value); else if (type === gl.INT) gl.uniform1i(where, value);
        else if (type === gl.FLOAT_VEC2) gl.uniform2fv(where, value); else if (type === gl.FLOAT_VEC3) gl.uniform3fv(where, value); else gl.uniform4fv(where, value);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

const PICTURES = ["sheep", "cloud", "fence", "pompom", "far", "mid", "near", "front"];

/** Loads the pictures and gives back the two painters; null where the browser cannot draw them. */
export async function meadow(back, front) {
  const root = new URL("world/", import.meta.url), soon = { signal: AbortSignal.timeout(15000) };
  const [data, ...bitmaps] = await Promise.all([
    fetch(new URL("world.json", root), soon).then((r) => r.json()),
    ...PICTURES.map(async (name) => createImageBitmap(await (await fetch(new URL(`${name}.avif`, root), soon)).blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" })),
  ]);
  const pictures = { ...Object.fromEntries(PICTURES.map((name, i) => [name, bitmaps[i]])), marks: drawMarks(data) };
  const pick = (...names) => Object.fromEntries(names.map((name) => [name, pictures[name]]));
  const painters = [painter(back, pick("sheep", "cloud", "fence", "pompom", "far", "mid", "near", "marks")), painter(front, pick("sheep", "fence", "front", "marks"))];
  if (painters.includes(null)) return null;
  for (const bitmap of bitmaps) bitmap.close();

  let width = 1, height = 1, now = HOUR.morning, ridges = {}, shade = [0, 1, 1, 0];
  const lampsFor = (gain, strength = {}) => Object.fromEntries(["L", "T", "R", "B", "A"].map((k) => [k, now[k].map((v) => v / gain[k] * (strength[k] ?? 1))]));
  const haze = () => now.low.map(linear);
  const dim = (x, y) => { // of a thing at x, y, as a strength of its lamps
    const [from, to, across, deep] = shade, t = clamp(((across ? x : y) - from) / (to - from));
    return 1 - deep * (1 - t * t * (3 - 2 * t)) * .62;
  };
  const under = (lamps, x, y) => Object.fromEntries(Object.entries(lamps).map(([k, v]) => [k, v.map((n) => n * dim(x, y))]));

  return {
    size(w, h, ratio) { width = w; height = h; painters.forEach((p, i) => p.size(w, h, i ? ratio : Math.min(ratio, 1.6))); },
    lost: () => painters.some((p) => p.gl.isContextLost()),
    /** The hour, where each ridge stands (`scale` pixels a unit, `cam` units along, `top` pixels down) and the words' shade. */
    set(at, places, words) { now = at; ridges = places; shade = words; for (const p of painters) p.clear(); },
    /** How far down the page a ridge's wool starts at `x`. */
    ground(name, x) {
      const { edge } = data.ridges[name], { scale, cam, top } = ridges[name];
      const at = ((((x / scale + cam) / REPEAT) % 1) + 1) % 1 * edge.length, i = Math.floor(at);
      return top + lerp(edge[i % edge.length], edge[(i + 1) % edge.length], at - i) * scale;
    },
    sky(time, horizon, lamp, quiet) { painters[0].draw("sky", { box: [0, 0, width, height], turn: [0, 0, 0], top: now.top, middle: now.middle, low: now.low, glow: now.glow, shade, lamp: [lamp[0] * width, lamp[1] * height], stars: now.stars, time, horizon, quiet }); },
    ridge(name, fog, shadows = []) {
      const { high, gain } = data.ridges[name], { scale, cam, top } = ridges[name], next = { far: "mid", mid: "near", near: "front" }[name];
      // no further down than the ridge in front of it leaves to be seen
      const until = next ? Math.min(height, ridges[next].top + Math.max(...data.ridges[next].edge) * ridges[next].scale + 12) : height, far = name === "far" ? 1 : name === "mid" ? .6 : name === "near" ? .25 : 0;
      const blob = new Float32Array(SHADOWS * 4);
      shadows.slice(0, SHADOWS).forEach((s, i) => blob.set(s, i * 4));
      painters[name === "front" ? 1 : 0].draw("ridge", { ...lampsFor(gain), haze: haze(), fog, shade, box: [0, top, width, Math.max(1, until - top)], turn: [0, 0, 0], wool: now.hill.map((v, i) => lerp(v, now.back[i], far)), scale, cam: ((cam % REPEAT) + REPEAT) % REPEAT, high, blob, blobs: Math.min(SHADOWS, shadows.length) }, name);
    },
    /** A sheep standing at x, y: `size` is its square's side, `squash` under 1 is flat and wide. */
    sheep(where, coat, { x, y, size, tilt = 0, squash = 1, eyes = 0, gaze = [0, 0], fog = 0, alpha = 1 }) {
      const w = size * (2 - squash) ** .7, h = size * squash, { wool, face, ear, ink } = coat === "ovis" ? now : HERD[coat];
      painters[where].draw("sheep", { ...under(lampsFor(data.gain.sheep, { L: 1.15, T: 1.5 + now.stars, R: 1.15, B: 1.4, A: 1.05 + now.stars * .55 }), x, y), haze: haze(), fog, alpha, box: [x - w / 2, y - h * BASE, w, h], turn: [tilt, x, y - h * .4], wool, face, ear, eyes: clamp(eyes), ink: coat === "ovis" ? ink.map((v, i) => v * (1 + now.stars * [2.6, 1.6, .15][i])) : ink, gaze: [gaze[0] / MARKS.w, gaze[1] / MARKS.h] }, "sheep");
    },
    /** A cloud, the fence, or, with a light of its `own`, the sun and the moon. */
    sprite(where, name, colour, { x, y, w, h = w, tilt = 0, fog = 0, alpha = 1, light, own }) {
      painters[where].draw("sprite", { ...lampsFor(data.gain[name], light), ...(own && { A: own.map((v) => v / data.gain[name].A) }), haze: haze(), fog, alpha, box: [x - w / 2, y - h / 2, w, h], turn: [tilt, x, y], wool: typeof colour === "string" ? dye(colour) : colour }, name);
    },
  };
}
