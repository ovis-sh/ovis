# Terminal trial: our engine, xterm.js or wterm?

The same recorded output, played into three terminals on the same page, each opened alone, and what came out. **Not to be merged.** It imports today's engine on purpose, to compare it, so it stands outside `next/`.

- **Ovis**: today's engine, `apps/web/src/lib/ghostty` (Ghostty's parser as wasm, our own rows, WebGL2 and touch scroller).
- **xterm.js** 6.0.0, the newest stable, with its fit, image, web-links, unicode-graphemes and webgl addons. The 6.1 beta (beta.340) was put through part of it.
- **wterm** 0.6.1 (`@wterm/dom` + `@wterm/ghostty`, Vercel Labs): the only maintained web package of Ghostty's engine that keeps real text in the page, scrolls natively and has pictures.

## Recommendation

**Keep our engine for now, trimmed, and expect to move to xterm.js when its 6.1 is stable.** Run this again then.

xterm.js is closer than expected. It draws the same cells and looks the same, loads less, starts sooner on a slow phone and would take about 12,100 lines of source and 7,200 of tests away. What the stable version loses today:

1. **Pictures in Kitty's format**, the reason Ovis left xterm.js in November. 6.1 has them in beta ("alpha stage" by its own README), without a release date.
2. **Swiping through history.** 6.1 has it; with 6.0 our own touch code has to do it, about 15 lines on top of `touchFling.ts` (`page/phone.ts`).
3. **Light redraws.** An agent's screen costs a phone twice the work, in the beta too. It draws as many frames, so this is battery, not smoothness.

In the beta a tap opens no link yet. If the plan reaches this step before 6.1 is out, the beta with our input and touch code in front is the version to try: VS Code and JupyterLab ship it.

wterm is not better than either today: Korean on Android arrives as loose letters, no web address or file path opens, and an agent's redraws cost a phone most.

Two things hold for any choice:

- **The typing code stays.** Each of the two alone gets 8 of 21 recorded typing cases right; with Ovis's own input layer in front (`page/ourInput.ts`, 40 lines) each gets 21. That layer does not need our engine.
- **Spread-out Korean is no reason against xterm.js.** `size-adjust: 116%` on the bundled Hangul font fixes it, with one more measurement once the font has loaded (first picture below). It could also replace the code of ours that enlarges Hangul.

**Trimming ours:** the one large part is the WebGL2 layer, 2,560 lines of source and 1,360 of tests, which leaves about 9,560 of 12,122. On an Apple M4 it saved nothing with 12 panes, 21% of the main thread with 30, 27% with one, and drew no more frames. It was added for a slower M1 with many panes ([#6480](https://github.com/ovis-sh/ovis/pull/6480)), which was not measured here, and taking it out takes the setting "Terminal drawing" out. So measure on such a computer first; it is the owner's decision.

## The numbers

Lower is better, except where it says "of". Timings: Mac mini M4, Chrome with a window; "phone" is a 390 × 760 page at 3× with the CPU slowed 4 times. Median of 3 to 5 runs.

| | Ovis | xterm.js 6.0 | wterm 0.6 | xterm.js 6.1 beta |
|---|---|---|---|---|
| **Picture** | | | | |
| Recordings whose text, widths and colours equal Ovis's (of 32, each in 2 browsers) | – | 27 | 27 | not run |
| Cells whose text differs in the hardest recording (of 1,880) | – | 40 | 36 | |
| **Typing** | | | | |
| Recorded sequences of real devices (of 21) | **21** | 8 | 8 | 7 |
| … with Ovis's input layer | – | **21** | **21** | |
| Real Gboard in Chrome 133 on Android 16, Korean (of 5) | **5** | 4 | 0 | 4 |
| … with Ovis's input layer | – | **5** | **5** | |
| **Time** | | | | |
| Start on a phone, 4G, nothing cached | 1,875 ms | **1,407 ms** | 1,812 ms | |
| Start on a computer | 110 ms | 111 ms | 93 ms | |
| 90,000 lines (7 MB) at once, phone, main thread | 721 ms | 682 ms | 1,208 ms | 630 ms |
| … phone in WebKit, all of it | 464 ms | 506 ms | 505 ms | |
| … computer, WebGL2, main thread | 246 ms | **170 ms** | **170 ms** | |
| An agent redrawing 30 times a second for 3.5 s, phone, main thread | **250 ms** | 495 ms | 893 ms | 495 ms |
| … computer, DOM rows | **574 ms** | 750 ms | 803 ms | 755 ms |
| … computer, WebGL2 | 417 ms | 350 ms | 349 ms | 326 ms |
| 12 panes redrawing for 3 s, DOM rows | **913 ms** | 1,127 ms | 1,322 ms | |
| … WebGL2 | 955 ms | **664 ms** | 858 ms | |
| 30 panes, DOM rows | **1,566 ms** | 2,290 ms | 2,877 ms | |
| … WebGL2 | 1,231 ms | fails ¹ | **1,011 ms** | |
| Frames in the redraws above | 55 to 60 a second | the same | the same | the same |
| **Weight** | | | | |
| Download (Brotli) | 398 KB | **126 KB** | 243 KB | |
| Memory of one terminal with 5,000 lines, phone | 26.6 MB | 19.2 MB | **16.2 MB** | |
| … computer | 28.2 MB | 21.7 MB | 21.1 MB | |
| **Our own code that could go** | | | | |
| Source lines ² | 2,560 (WebGL2) | 12,122 | about 10,700, and 500 to 1,000 new | |
| Test lines | 1,360 | 7,217 | not counted | |

¹ Each xterm.js terminal has a WebGL2 context of its own and Chrome keeps 16 for a page, so with 30 panes the oldest ones went dark. An app would draw some panes as DOM rows.

² `wc -l` without tests, on 94377ade42. xterm.js: `lib/ghostty` 8,777, `packages/ghostty-wasm` 1,888, `lib/terminalSelection` 750, `scripts/ghostty-vt` 707. WebGL2: `lib/ghostty/webgl` 2,439, `rendererPick.ts` 77, `textLayer.ts` 46; tests: those beside them and `terminal-webgl2-frame-demo-regression.ts`. wterm: an estimate from reading.

## What works

Each terminal alone, without the app's code above it, checked by a script in Chromium and WebKit at both sizes, unless it says otherwise.

| | Ovis | xterm.js 6.0 | wterm |
|---|---|---|---|
| 5,000 lines of history, wheel, view stays put while output arrives | yes | yes | yes |
| Swipe through history on a phone (Chromium and Android; in WebKit only whether the browser can scroll it) | yes | **no** (beta: yes, WebKit not known) | yes |
| Narrower and back keeps every line; the prompt stays in view when a keyboard takes half the rows (only the rows, no keyboard) | yes | yes | yes |
| Lost and resumed: what herdr-core sends then, played again, leaves no line twice and none out | yes | yes | yes |
| Links: a program's own (OSC 8) | yes | yes | Ctrl + click only, not by tap |
| Links: web addresses, wrapped ones, file paths | yes | yes, with our file link provider (beta: not by tap) | **no** |
| Pictures: Kitty / iTerm2 / Sixel | yes / yes / yes | **no** / only when its size in bytes is told, and not on a phone in WebKit / yes (beta: all three) | yes / no / no |
| Selection: drag, double click | yes | yes | yes |
| Selection by touch | Ovis's own code above the engine (`terminalTouchSelection.ts`) | the same code would do it; not wired up here | the phone's own handles |
| Screen reader: new output read out, the field has a name | yes | yes | yes |
| Hidden password prompt found (`secretScreen.ts`) | yes | yes | yes |

## Where the pictures differ

Korean on a phone: ours, xterm.js as it comes, xterm.js with the font at 116%:

![Hangul](pictures/hangul.webp)

The hardest recording on a phone in WebKit: ours, xterm.js, wterm.

![Glyphs](pictures/glyphs.webp)

- **xterm.js** paints inverse text grey when a minimum contrast is set (as Ovis does), gives ⚡︎ asked for as text two cells, and underlines every OSC 8 link.
- **wterm** has no minimum contrast setting, so pale text stays pale. It joins Hindi letters as they should be, and draws Arabic ones apart.
- **Ours** draws a curly underline straight, and leaves the underline's colour and the overline out. xterm.js draws all three, wterm the first two.

A Kitty picture, an iTerm2 one and a Sixel one:

![Pictures](pictures/pictures.webp)

## What is not checked

- **A real iPhone, iPad or Android phone in a hand.** Safari here is Playwright's WebKit; the Safari typing cases replay what real devices sent. Android was an emulator with real Gboard. For this there is a page with five things to try in two minutes: `page/phone.html`.
- Sound of a real screen reader; only what the page tells it.
- Our touch selection over xterm.js. It asks only for calls xterm.js has, and it ran on xterm.js until November, but it is not wired up here.
- WebGL2 on anything but an M4. Windows. Firefox.
- wterm's wasm under our own rows. `@wterm/ghostty` could replace `packages/ghostty-wasm` and our Zig patches (2,595 lines) if its patches cover ours. An idea from reading, not tried.
- Start, panes and the computer's flood were timed before the Hangul font change; the redraws and the phone's flood after it. The phone's redraw was timed both ways and came out the same.
- This folder was not type-checked; it runs.

## Run it

```sh
cd trials/terminal && bun install && bunx playwright-core install chromium webkit
bun run/cells.ts            # every recording, cell by cell and pixel by pixel → results/cells.json, results/pictures/
bun run/typing.ts           # typing → results/typing.json
bun run/features.ts         # the second table → results/features.json
bun run/memory.ts           # Linux only → results/memory.json
bun run/perf.ts --browser chromium --form phone --renderer dom --channel chrome --headed
bun run/sizes.ts
ANDROID_SERIAL=emulator-5554 bun run/android.ts
bun run/serve.ts 17533 answers   # the page for a real phone
ENGINES=xterm-beta bun run/features.ts   # another engine
```

`recordings/` holds what herdr 1 and herdr-core sent for the same eleven scenes (seven of them at both sizes), with each one's own screen at the end; `record/` makes them again. The scripts take about a minute each; `perf.ts` and `android.ts` take a few.
