# ovis.sh

The website of Ovis, which puts your coding agents on desktop, phone and browser: the home page, the
privacy policy (`/privacy/`) and the support page (`/support/`) the App Store and Google Play ask
for, and the beta page (`/beta/`) that links the iPhone app on the App Store and the Android app on
Google Play, and offers the iPhone TestFlight test for upcoming builds.
It is plain HTML with no build, so edit the files and the next deploy serves them.

- The home page is `index.html` with `assets/home.css`, `assets/home.js`, `assets/i18n.js` and
  `assets/world.js`. It is English as written; Simplified Chinese, Japanese and Korean come from
  the `#i18n-data` JSON in the same file, keyed by the English HTML of each text block, and the
  visitor picks one in the header (`?lang=zh`, `ja` or `ko` opens it directly; the choice is kept
  in `localStorage`). `/ko/` redirects to `/?lang=ko`. Change English text and its entry together:
  the test names what is missing and what is left over. Its links to `/beta/` (and `/beta/#…`) are
  pointed at `/zh/beta/`, `/ja/beta/` or `/ko/beta/` in the other languages, and those to
  `/privacy/` and `/support/` at `/ko/…` in Korean.
- It has a day and a night look (`data-theme` on `<html>`, the visitor's choice or the system
  setting); every screenshot has a `-light` and a `-dark` file, shown by `.shot-light` and
  `.shot-dark`, and the logo and the still mascot have a day and a night file.
- The privacy, support, beta and 404 pages use `style.css`, in English at the root and Korean under
  `/ko/`. The beta page also has Simplified Chinese (`/zh/beta/`) and Japanese (`/ja/beta/`), with
  a language picker like the home page's; `_redirects` serves those two before its `/zh/*` and
  `/ja/*` rules, since Cloudflare follows a rule even where a file matches.

## The meadow

The home page's three acts, one for each word of the slogan, play over a wool meadow: the herd is
counted over a fence (Anyharness), the app stands behind the hill (Anywhere), and an agent asks a
question at night that the visitor answers (Anytime). `assets/home.js` turns the scroll into the
scene; `assets/world.js` draws it on two WebGL canvases, with the app's windows between them.

- Nothing in it is lit in advance. `scripts/site/wool.py` renders each picture in Blender once per
  lamp, `scripts/site/pack.py` puts those lights in the colour channels of `assets/world/*.avif`,
  and the page mixes them in the colours of the hour (`HOURS` in `world.js`) and the dye of the
  wool (`HERD`). So one picture of a sheep is every sheep, at any time of day, and a new hour or a
  new agent is a line there and no picture. The eyes and the muzzle are the owner's outlines.
- An agent in the list (`.names` in `index.html`) needs its dye in `HERD`, under its `data-agent`.
- `<html class="live">`, set in the head, is what pins the acts. Without WebGL or JavaScript, with
  reduced motion, in a view lower than 540 px, or where drawing cannot keep up, the class is off
  and the acts are plain sections with the same text, screens and card. Check both when you change
  one. A browser that draws without a graphics card gets the plain page too (`world.js` asks for the
  renderer's name), so a headless one on a server shows only that.
- The words come first: `measure()` in `home.js` finds where the words of each act end, and the
  clouds, the sun, the mascot, the app and the card take their places around them. A longer
  sentence or a new language needs no change there. Towards evening the side of the words darkens,
  and they turn from ink to cream by the measured lightness of the sky behind them.
- `assets/sheep-day.webp`, `sheep-night.webp`, `wool-day.webp` and `wool-night.webp` are stills of
  the same scene, for the plain page, the 404 page and the label.

## Deploy

Cloudflare Pages serves it, connected to this repository:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Build command | (empty) |
| Build output directory | `ovis-site` |
| Root directory | (empty) |
| Build watch paths, include | `ovis-site/*` |
| Custom domain | `ovis.sh` |

A push to `main` that touches `ovis-site/` deploys the site, and a pull request touching it gets a
preview address. Cloudflare serves `404.html` for a missing page and `/privacy` at `/privacy/`.

`_worker.js` is a Pages Function in advanced mode: `_routes.json` sends only `/demo` and `/demo/*`
to it, and it fetches those from the demo built into GitHub Pages (`https://herdrweb.dev/demo/`,
`.github/workflows/pages.yml`), so the demo opens at `ovis.sh/demo/` instead of redirecting to the
old domain. Every other path is a static file, with `_redirects` and `_headers` applied as before.
The static demo for both the site and phone apps is built with `bun apps/web/demo/build.ts <dir>`.
For the site, `bun run build:site` puts it at `_site/demo/`. The old `/demo/app/` address redirects there.
A preview deploy serves it too, so a pull request can check `/demo/` on its preview address.

## For search and answer engines

- `_headers` (Cloudflare's [headers file](https://developers.cloudflare.com/pages/configuration/headers/),
  not served) sends `X-Robots-Tag: noindex` for `ovis.pages.dev`, every preview at
  `<branch>.ovis.pages.dev` and `/README.md`, so ovis.sh is the copy search engines keep.
- The home page's `<head>` carries JSON-LD: the site, its maker, the app and its FAQ. The FAQ
  part repeats the visible FAQ word for word, minus the questions the test lists in `LEFT_OUT`;
  change both together. It states only what the repo does: no ratings, versions or dates.
- `llms.txt` ([llmstxt.org](https://llmstxt.org/)) tells answer engines what Ovis is, how to
  install it and where the docs are, and what it is not. Its facts come from the README and
  docs/guide.md; change it with them.
- The home page's title and description are translated in `#i18n-data` like the rest of the
  page, under their English text. `sitemap.xml` lists every indexable page with its language
  pair.
- `_redirects` hands the addresses people guess for the docs (`/docs`, `/guide`, `/install`,
  `/changelog`, `/faq`) to the guide, the README's install section, the changelog and the FAQ,
  and `/ja/` and `/zh/` to the home page in that language, so none of them ends on the 404 page.
- `scripts/ovis-site.test.ts` (Fast checks) keeps all of this true: canonicals, hreflang pairs,
  the sitemap, title and description lengths, the JSON-LD against the FAQ, the translations, the fonts,
  llms.txt's links and the noindex rules. Each failure says what to change.

## Keep in step with the app

- The privacy policy states what the app keeps (the saved PC addresses and each PC's sign-in
  cookie), that the camera only reads the pairing QR code, what the Ovis server's anonymous usage
  counts hold (docs/guide.md, "Anonymous usage counts"), what the account service keeps
  (docs/account.md, "Who is asking") and what the direct connections listen on (docs/relay.md,
  "Direct on the same network"). Change it, and its date, in both
  languages when any of those changes, before the release that changes them.
- The beta page's iPhone section is the app's App Store page behind Apple's own "Download on the
  App Store" badge (`assets/app-store/`, the black badge in each language, from Apple's App Store
  Marketing Tools, unmodified), shown as tall as Google's badge (Apple's minimum is 40px) with a
  quarter of its height clear around it, and Apple's trademark lines under the page, as Apple's
  marketing guidelines ask; the black badge because Google's sits next to it. Under it, the
  TestFlight line for upcoming builds ships hidden; `assets/beta.js` shows it once its link is set
  in `BETA_LINKS` there (the TestFlight public link). Its Android section is the app's Google Play
  page behind Google's own "Get it on Google Play" badge (`assets/google-play/`, one per language,
  from Google's Partner Marketing Hub, unmodified), with a quarter of its height clear around it
  and Google's trademark line under the page, as Google's badge guidelines ask. Its Mac tile downloads the desktop app's beta
  (`Ovis-mac-arm64.dmg` of the `desktop-beta` prerelease, Apple silicon only, as
  `.github/workflows/beta.yml` builds it). Its Windows tile downloads the desktop app
  (`Ovis-win-x64.exe`), with the install command as a second way; the home page's download button
  (`assets/platform.js`) gives the desktop app as well.
  On a Mac and on Linux that button downloads the desktop app for the visitor's CPU
  (`Ovis-mac-<arm64|x64>.dmg`, `Ovis-linux-<x64|arm64>.deb`), handed to the newest release by
  `_redirects`; the `.dl-alt` line under each download row offers the other build (the Intel
  Mac's, or the AppImages for Linux beyond Debian and Ubuntu; on Windows, how to get past
  SmartScreen while the desktop app is not code-signed). The install command stays a second
  way in the download row.
  Right under each row, the `.dl-version` line names that newest release and its day, with a
  "What's new" link to its notes: `assets/platform.js` reads it from GitHub's
  `releases/latest` (the release `releases/latest/download/` hands out), and shows nothing when
  that answer does not come, when that release lacks one of the installers the rows link
  (`INSTALLERS` there), or on a phone, whose button opens the store instead.
  The sections carry `id="iphone"` and `id="android"`; the home page's FAQ links to `/beta/#iphone`
  for the TestFlight test. Its App Store and Google Play icons, and the download button on an
  iPhone or an Android phone (`assets/platform.js`), link straight to the app's App Store and
  Google Play pages. The Google
  Play icon is the Android robot, not Google Play's own logo, which Google's brand rules keep out
  of marketing.
- The support page names app labels (**Scan QR code**, **Forget**, **Change PC**) and Ovis server
  settings (**Settings → PCs & devices**, **Settings → About**); keep them matching the app.
- The screenshots in `assets/demo/` are the demo of the newest release (0.5.19), never a real
  session: English, light and dark theme, desktop at 1120×720 and phone at 390×844, both at 2×
  (`chat`: the checkout-api chat, `approve`: the Codex approval, `approved` and `refused`: after an
  answer to it, `terminal`: the release shell, `plan`: the plan panel, `workspaces`: the workspace
  list). They show what a visitor downloads: take them again when a release changes the screens.
- The card in the third act is that approval as HTML, with the app's words and colours (`--app-*`
  in `assets/home.css`); the option names are Codex's own, in English everywhere.
- The quotes under "Loved by developers" are public posts on X, linked to each post, with the
  author's avatar saved in `assets/x/`.
- `assets/og-icon.png` is the link preview every page names (1200×630 PNG: the app icon, large, above
  the name, like an app's store page, so it still reads at a phone's card size). Remake it when the hero or the screenshots change.
- The fonts in `assets/fonts/` are under the SIL Open Font License (`assets/fonts/LICENSE`).
  `scripts/site/fonts.py` cuts them. Korean, Japanese and Chinese hold only the letters of the
  headings, so a changed heading can need a new cut; the test says when.
- The icon and logo are the app's (`apps/desktop/assets/`, `apps/mobile/web/ovis-logo.png`).
