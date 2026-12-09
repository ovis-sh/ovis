# Telemetry receiver

The Cloudflare Worker that receives the app's anonymous install and update counts, its daily
active message and its daily control counts. What the app sends and when is in
[the guide](../docs/guide.md#anonymous-usage-counts); the sender is `server/telemetry.ts`, the
tables are in `schema.sql`, and the message shapes are in `shared/telemetry.ts`.

What it keeps:
- The settings snapshot holds only allowlisted enums, booleans and bounded numbers, never raw
  user-entered strings or account identifiers.
- The country is the two characters Cloudflare works out from the sender's address
  (`request.cf.country`), and nothing finer (no city, region or network).
- The Worker never reads the sender's address or any header other than the content type, and
  Workers Logs are off (`wrangler.toml`), so no request log keeps the address either.

## Deploy

Prepare the database before deploying the Worker, then release the app version that sends
snapshots only after the Worker is deployed. On a brand-new database, create it and apply the
schema:

```sh
cd telemetry
bunx wrangler login
bunx wrangler d1 create herdr-web-ui-telemetry   # done once: its database_id is in wrangler.toml; only a new account repeats it
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --file schema.sql
```

`schema.sql` does not add columns to an existing table. A new column or table goes onto the
database with `bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "ALTER TABLE …"`
before a Worker that writes it is deployed.

A Worker change goes to staging first: the `staging` environment in `wrangler.toml` is the same
Worker with a database of its own, `herdr-web-ui-telemetry-staging`, at
`https://herdr-web-ui-telemetry-staging.<account>.workers.dev`, which no app sends to. Post the new
message there and read it back before deploying to production. On a new account, create that
database once, put its `database_id` in `[[env.staging.d1_databases]]` in `wrangler.toml`, and apply
the schema; then deploy:

```sh
bunx wrangler d1 create herdr-web-ui-telemetry-staging   # a new account only
bunx wrangler d1 execute herdr-web-ui-telemetry-staging --env staging --remote --file schema.sql   # a new staging database only
bunx wrangler deploy --env staging
```

After the database is ready and staging took the change, deploy the Worker and then release the
app version that sends snapshots:

```sh
bunx wrangler deploy
```

Then record the deploy with `bun scripts/release-guards.ts --worker-deployed` and commit
`telemetry/deployed.json`: a release whose Worker sources differ from the recorded ones fails. Any
edit to `telemetry/worker.ts` or `shared/telemetry.ts` counts, comments included, so a redeploy that
changes nothing is sometimes the price.

The Worker answers at `https://herdr-web-ui-telemetry.<account>.workers.dev/v1/events`, and
`TELEMETRY_URL` in `server/telemetry.ts` must name that address. `OVIS_TELEMETRY_URL` does not
exist on purpose: an install cannot be pointed elsewhere by its environment.

The Worker and its D1 database keep the `herdr-web-ui-telemetry` name they had before Ovis took its
name: installs already send to that address, and a D1 database cannot be renamed.

## Reading the counts

After `bunx wrangler login` from `telemetry/`, run
`bun scripts/telemetry-report.ts --out ~/telemetry-report.md` from the repository root (write it outside the tree:
it holds counts no one has published; `telemetry-report*.md` and `*.html` at the root are ignored by git for a
slip). It runs the installs, active installs, agent kinds, screens, ways in, prompt answers, countries
and the last 7 finished days' button counts, and writes them as one report; `--html <file.html>` also
writes them as one page with the shares drawn as bars. Under about ten installs a share is noise.

The queries below are ones the report does not run. Run each from `telemetry/`:

```sh
bunx wrangler d1 execute herdr-web-ui-telemetry --remote --command "<query>"
```

```sql
-- active installs per calendar month
SELECT strftime('%Y-%m', day) AS month, COUNT(DISTINCT install_id) FROM active GROUP BY month ORDER BY month;
-- panes per kind of agent an Ovis server started and the others, summed over each install's most at once per day,
-- the last 7 days (rows from newer apps only)
SELECT kind.key AS agent, SUM(json_extract(kind.value, '$.ovis')) AS ovis, SUM(json_extract(kind.value, '$.other')) AS other
FROM active CROSS JOIN json_each(active.usage, '$.agents') AS kind
WHERE active.day >= date('now', '-6 days') AND json_type(active.usage, '$.agents') IS NOT NULL
GROUP BY kind.key ORDER BY ovis + other DESC;
-- installs per kind of agent and major.minor version in the last 30 days
SELECT kind.key AS agent, version.value AS version, COUNT(DISTINCT active.install_id) AS installs
FROM active CROSS JOIN json_each(active.usage, '$.agents') AS kind CROSS JOIN json_each(kind.value, '$.versions') AS version
WHERE active.day >= date('now', '-29 days')
GROUP BY kind.key, version.value ORDER BY agent, installs DESC;
-- install-days per answer way and bucket in the last 7 days (1: 1-2, 2: 3-9, 3: 10-29, 4: 30 or more)
SELECT way.key AS way, way.value AS bucket, COUNT(*) AS install_days
FROM active CROSS JOIN json_each(active.usage, '$.answers') AS way
WHERE active.day >= date('now', '-6 days')
GROUP BY way.key, way.value ORDER BY way, bucket;
-- installs per version they last reported
SELECT version, COUNT(*) FROM (SELECT install_id, MAX(version) AS version FROM events GROUP BY install_id) GROUP BY version ORDER BY version;
-- OS, architecture and install method
SELECT os, arch, install_method, COUNT(DISTINCT install_id) FROM events GROUP BY os, arch, install_method;
-- active installs per terminal runtime and install method, the last 7 days
SELECT runtime, install_method, COUNT(DISTINCT install_id) FROM active WHERE day >= date('now', '-6 days') GROUP BY runtime, install_method;
-- values of every setting in the last non-NULL snapshot per install; installs with no snapshot
-- are excluded, and a later event with settings=NULL does not replace a prior snapshot
WITH latest_settings AS (
  SELECT install_id, settings,
    ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY rowid DESC) AS recency
  FROM events
  WHERE settings IS NOT NULL
)
SELECT setting.key, setting.type, setting.value, COUNT(*) AS installs
FROM latest_settings
CROSS JOIN json_each(latest_settings.settings) AS setting
WHERE latest_settings.recency = 1
GROUP BY setting.key, setting.type, setting.value
ORDER BY setting.key, installs DESC, setting.type, setting.value;
```

`MAX(version)` compares text, which orders `0.10.0` before `0.9.0`; read the version table with
that in mind once a part reaches two digits.

Anyone can post an event that passes the checks, so the counts are a trend, not an audit.
