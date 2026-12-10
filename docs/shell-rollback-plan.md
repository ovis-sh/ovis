# Plan: roll the hosted shell back when its post-release probe fails

Status: a plan for review. Nothing here runs yet, and it changes no Cloudflare setting.

## What happens today

`release.yml` builds the hosted shell (`https://app.ovis.sh/`) from the release tag in `shell-build`, packs it as
`dist-shell.tar.gz` with its SHA-256, and `shell-deploy` (production environment, GitHub-hosted, no checkout, no
repository code) checks the tarball, unpacks it with the link, path and Pages-server-code checks, and runs the wrangler
pinned by `.github/deploy-tools/bun.lock`: `wrangler pages deploy dist-shell --project-name ovis-app --branch main`.
The step after it, "Verify app.ovis.sh serves this revision", reads `build.json` up to 12 times and fails the job when
the top-level `revision` never names the release commit. Then `shell-attach` attaches the tarball and its `.sha256` to
the release.

When that probe fails, the job goes red and the broken shell stays live until someone deploys an older tarball by hand.

## The change

1. **A wider probe.** Besides `build.json`'s revision, the probe fetches `/` and checks a 2xx HTML response that names
   the entry script `build.json` lists, then fetches that script and checks a 2xx. A shell whose page loads but whose
   bundle 404s fails it too. Same bounded retries, same parsing rules (a parsed top-level field, never a substring).
2. **A rollback step in `shell-deploy`**, run only when the probe failed after a deploy (`if: failure() &&
   steps.verify.outcome == 'failure'`):
   - It picks the newest published, non-prerelease release older than this one that carries both
     `dist-shell.tar.gz` and `dist-shell.tar.gz.sha256`, read from the public releases API without a token.
   - It downloads both, checks the tarball against its SHA-256 (`sha256sum --check --strict`), and unpacks it with the
     same checks as the deploy step (no links or special files, no path outside it, no `_worker.js`, `functions/` or
     `_routes.json`, `index.html` and `build.json` present).
   - It deploys that tree with the same pinned wrangler, to the same project and branch.
   - It runs the probe again against the earlier release's revision (read from its `build.json`).
   - It always ends the job red: a rolled-back release is still a failed release, and the run summary says which
     revision is live.
3. **Shared checks, written once.** The unpack checks and the probe move into a script that lives in
   `.github/deploy-tools/` next to the pinned wrangler and is fetched from this commit by SHA like its lockfile, so the
   deploy job still runs no code from the build's checkout and both the deploy and the rollback call the same checks.

Nothing changes for `shell-attach`: it still attaches only after a deploy that did not fail, so a rolled-back release
attaches no tarball and can never become the next rollback's source.

## Rehearsal, on staging only

`shell-preview.yml` gets a `rehearse_rollback` input (default off). With it on, the preview deploy runs as usual, then
the probe is pointed at a revision the build cannot have, so it fails on purpose, and the rollback step puts the newest
release's tarball on the `preview` branch (`https://preview.ovis-app.pages.dev/`) and probes it. The production branch
is never touched: the preview job's branch stays fixed to `preview`, which its existing test pins. The rehearsal waits
in the production environment for the maintainer's approval, as every preview deploy does.

## What the tests pin

- `scripts/shell-deploy-workflow.test.ts` and `scripts/shell-preview-workflow.test.ts`: the Cloudflare secrets reach
  only the deploy step and the rollback step (today: only the deploy step); the deploy job's exact step list gains the
  rollback step; the rollback step runs only on a failed probe after a deploy; it takes the tarball only from an older
  published release and checks its SHA-256; it refuses a tarball that fails any unpack check; it ends red.
- The probe tests extend to the page and the entry script: a 404 bundle fails, a page that does not name the entry
  fails.
- The rehearsal input cannot change the preview's branch.

## Open questions for the maintainer

- Roll back to the previous release, or to the previous successful deploy? The plan uses the previous release with an
  attached tarball, which by construction passed its own probe.
- Keep the release red after a rollback (this plan), or mark it with a label and let the next release clear it?
