#!/usr/bin/env bash
# Where ci.yml's Linux tests run: GitHub's machines first, our own runners while GitHub is busy
# (scripts/self-hosted-runner/README.md "When jobs come here"). Prints linux=<labels>, one answer for the whole run, and
# says why on stderr. A fork's pull request is always GitHub-hosted: ci.yml's runs-on says so before it reads this answer,
# since a fork's pull request runs its own copy of this script, and the runner refuses fork code too (job-started.sh).
#
# GitHub's plan runs 60 jobs at once, the other workflows' among them. So a run goes there while the hosted jobs that run
# or wait now, those that each older run still in Detect changes is about to queue, and its own stay within HOSTED_LIMIT.
# Over it the run takes our runners, unless own_queue jobs wait for them already: GitHub's queue then moves faster.
# HOSTED_LIMIT 0 sends every run to our runners, a number no run reaches (999) none.
set -euo pipefail

hosted='"ubuntu-24.04"'
ours='["self-hosted","ovis-linux"]'
# ci.yml's jobs of a full run after Detect changes, without the two short ones that end it (scripts/ci-runner-route.test.ts)
run_jobs=23
own_queue=8
bound=$(command -v timeout || command -v gtimeout || true)

answer() { echo "Runner: $1 ($2)" >&2; echo "linux=$1"; exit 0; }

if [[ "${HOSTED_ONLY:-}" == true ]]; then answer "$hosted" "called with hosted_only"; fi
if [[ "${EVENT_NAME:-}" == pull_request* && "${HEAD_REPO:-}" != "${REPOSITORY:?}" ]]; then answer "$hosted" "a pull request from fork ${HEAD_REPO:-unknown}"; fi
limit="${HOSTED_LIMIT:-}"
if ! [[ "$limit" =~ ^[0-9]{1,3}$ ]]; then echo "::error::CI_HOSTED_LIMIT must be a number from 0 to 999, got: $limit" >&2; exit 1; fi
limit=$((10#$limit))
if (( limit == 0 )); then answer "$ours" "CI_HOSTED_LIMIT is 0"; fi

# One page of the Actions API, asked again twice after a server error or no answer: Detect changes ends in five minutes
# at most, and a refusal (HTTP 4xx) would come again.
page() {
  local out errors
  errors=$(mktemp)
  for _ in 1 2 3; do
    if out=$(${bound:+"$bound" 20} gh api "repos/$REPOSITORY/actions/$1" 2>"$errors"); then rm -f "$errors"; printf '%s\n' "$out"; return 0; fi
    cat "$errors" >&2
    if grep -q 'HTTP 4[0-9][0-9]' "$errors"; then break; fi
  done
  rm -f "$errors"
  return 1
}

# "<hosted> <detecting> <waiting for ours>" of one run: its jobs that run or wait on GitHub's machines, 1 while its Detect
# changes has not ended, and its jobs that wait for our runners. A job "queued" for a day or running for an hour is a
# stale record. This run's own jobs count for nothing: Detect changes ends before the others start.
run_counts() {
  local jobs
  if [[ "$1" == "${GITHUB_RUN_ID:-}" ]]; then echo "0 0 0"; return; fi
  jobs=$(page "runs/$1/jobs?filter=latest&per_page=100") || return 1
  jq -r --argjson ours "$ours" --argjson older "$(( $1 < ${GITHUB_RUN_ID:-0} ))" 'def age(t): if t == null then 0 else now - (t | fromdateiso8601) end;
    [.jobs[] | select((.status == "queued" and age(.created_at) < 86400) or (.status == "in_progress" and age(.started_at) < 3600))] as $live
    | ([$live[] | select((.labels | length) > 0 and (.labels | index("self-hosted")) == null)] | length) as $hosted
    | (if $older == 1 and any($live[]; .name | endswith("Detect changes")) then 1 else 0 end) as $detecting
    | ([$live[] | select(.status == "queued" and (.labels | sort) == ($ours | sort))] | length) as $waiting
    | "\($hosted) \($detecting) \($waiting)"' <<<"$jobs"
}
export -f page run_counts
export ours bound REPOSITORY

# The lists filtered by status can miss a run that started a minute or two ago, so the newest runs are read too.
live_runs() {
  local list
  for list in 'status=in_progress&' 'status=queued&' ''; do
    page "runs?${list}per_page=100" | jq -r '.workflow_runs[] | select((.status == "in_progress" or .status == "queued") and now - (.updated_at | fromdateiso8601) < 86400) | .id' || return 1
  done
}

if ! runs=$(live_runs) || ! counts=$(sort -nu <<<"$runs" | xargs -r -P 8 -n 1 bash -c 'set -euo pipefail; run_counts "$1"' _); then
  echo "::warning::could not read the runs' jobs" >&2
  answer "$hosted" "GitHub's jobs could not be read"
fi
read -r now older waiting <<<"$(awk '{ h += $1; d += $2; w += $3 } END { print h + 0, d + 0, w + 0 }' <<<"$counts")"
expected=$(( now + (older + 1) * run_jobs ))
why="$now hosted jobs run or wait, $older older runs are about to queue theirs, $expected with this run's; limit $limit; $waiting wait for our runners"
if (( expected > limit && waiting < own_queue )); then answer "$ours" "$why"; fi
answer "$hosted" "$why"
