#!/usr/bin/env bash
# Where ci.yml's Linux tests run: GitHub's machines first, our own runners while GitHub is busy
# (scripts/self-hosted-runner/README.md "When jobs come here"). Prints linux=<labels>, one answer for the whole run, and
# says why on stderr. A fork's pull request is always GitHub-hosted: ci.yml's runs-on says so before it reads this answer,
# since a fork's pull request runs its own copy of this script, and the runner refuses fork code too (job-started.sh).
#
# GitHub's plan runs 60 jobs at once, the other workflows' among them. So a run goes there while the hosted jobs that run
# or wait now, those that each older run still in Detect changes is about to queue, and its own stay within HOSTED_LIMIT.
# A run whose jobs are not made yet, or not all listed, counts as a whole one.
# Over it the run takes our runners, unless own_queue jobs wait for them already: GitHub's queue then moves faster.
# A count that cannot be read is unknown, not zero: the run takes our runners then, which run one job each whatever waits.
# HOSTED_LIMIT 0 sends every run to our runners; 999 sends none, whatever is known (these hosts are off).
set -euo pipefail

hosted='"ubuntu-24.04"'
ours='["self-hosted","ovis-linux"]'
# ci.yml's jobs of a full run after Detect changes, without the two short ones that end it (scripts/ci-runner-route.test.ts)
run_jobs=23
# GitHub drops a queued job after a day and ends a hosted one after six hours (the default timeout-minutes, 360)
queued_job=86400
hosted_job=21600
own_queue=8
bound=$(command -v timeout || command -v gtimeout || true)

answer() { echo "Runner: $1 ($2)" >&2; echo "linux=$1"; exit 0; }

if [[ "${HOSTED_ONLY:-}" == true ]]; then answer "$hosted" "called with hosted_only"; fi
if [[ "${EVENT_NAME:-}" == pull_request* && "${HEAD_REPO:-}" != "${REPOSITORY:?}" ]]; then answer "$hosted" "a pull request from fork ${HEAD_REPO:-unknown}"; fi
limit="${HOSTED_LIMIT:-}"
if ! [[ "$limit" =~ ^[0-9]{1,3}$ ]]; then echo "::error::CI_HOSTED_LIMIT must be a number from 0 to 999, got: $limit" >&2; exit 1; fi
limit=$((10#$limit))
if (( limit == 0 )); then answer "$ours" "CI_HOSTED_LIMIT is 0"; fi
if (( limit == 999 )); then answer "$hosted" "CI_HOSTED_LIMIT is 999"; fi

# One page of the Actions API, asked again after two and four seconds when the server errs or does not answer: Detect
# changes ends in five minutes at most, and a refusal (HTTP 4xx) would come again.
page() {
  local out errors try
  errors=$(mktemp)
  for try in 0 2 4; do
    if [ "$try" -gt 0 ]; then sleep "$try"; fi
    if out=$(${bound:+"$bound" 20} gh api "repos/$REPOSITORY/actions/$1" 2>"$errors"); then rm -f "$errors"; printf '%s\n' "$out"; return 0; fi
    cat "$errors" >&2
    if grep -q 'HTTP 4[0-9][0-9]' "$errors"; then break; fi
  done
  rm -f "$errors"
  return 1
}

# "<hosted> <undecided> <waiting for ours>" of one run: its jobs that run or wait on GitHub's machines (run_jobs at least
# when its Detect changes ended with nothing after it yet, or its answer lists fewer jobs than it says there are), 1 while
# it is older than this one and its Detect changes has not ended or no job of it is made (a newer one counts this run
# itself), and its jobs that wait for our runners. A job queued for longer than queued_job or running for longer than hosted_job is a
# stale record. This run's own jobs count for nothing: Detect changes ends before the others start.
run_counts() {
  local jobs
  if [[ "$1" == "${GITHUB_RUN_ID:-}" ]]; then echo "0 0 0"; return; fi
  jobs=$(page "runs/$1/jobs?filter=latest&per_page=100") || return 1
  jq -re --argjson ours "$ours" --argjson run_jobs "$run_jobs" --argjson queued_job "$queued_job" --argjson hosted_job "$hosted_job" --argjson older "$(( $1 < ${GITHUB_RUN_ID:-0} ))" 'def age(t): if t == null then 0 else now - (t | fromdateiso8601) end;
    (.jobs | length) as $listed | ((.total_count // 0) > $listed) as $cut
    | ($listed > 0 and all(.jobs[]; (.name | endswith("Detect changes")) and .status == "completed")) as $ended
    | [.jobs[] | select((.status == "queued" and age(.created_at) < $queued_job) or (.status == "in_progress" and age(.started_at) < $hosted_job))] as $live
    | ([$live[] | select((.labels | length) > 0 and (.labels | index("self-hosted")) == null)] | length
        | if $cut or $ended then [., $run_jobs] | max else . end) as $hosted
    | (if $older == 1 and ($cut | not) and ($listed == 0 or any($live[]; .name | endswith("Detect changes"))) then 1 else 0 end) as $undecided
    | ([$live[] | select(.status == "queued" and (.labels | sort) == ($ours | sort))] | length) as $waiting
    | "\($hosted) \($undecided) \($waiting)"' <<<"$jobs"
}
export -f page run_counts
export ours bound run_jobs queued_job hosted_job REPOSITORY

# The lists filtered by status can miss a run that started a minute or two ago, so the newest runs are read too.
# GitHub updates a run when its jobs are made, not when they start: one is stale only after a day in the queue and six
# hours of work.
live_runs() {
  local list
  for list in 'status=in_progress&' 'status=queued&' ''; do
    page "runs?${list}per_page=100" | jq -r --argjson stale "$((queued_job + hosted_job))" '.workflow_runs[] | select((.status == "in_progress" or .status == "queued") and now - (.updated_at | fromdateiso8601) < $stale) | .id' || return 1
  done
}

if ! runs=$(live_runs) || ! counts=$(sort -nu <<<"$runs" | xargs -r -P 8 -n 1 bash -c 'set -euo pipefail; run_counts "$1"' _); then
  echo "::warning::how many hosted jobs run is unknown, so the limit $limit cannot be kept" >&2
  answer "$ours" "the runs' jobs could not be read"
fi
read -r now older waiting <<<"$(awk '{ h += $1; d += $2; w += $3 } END { print h + 0, d + 0, w + 0 }' <<<"$counts")"
expected=$(( now + (older + 1) * run_jobs ))
why="$now hosted jobs run or wait, $older older runs are about to queue theirs, $expected with this run's; limit $limit; $waiting wait for our runners"
if (( expected > limit && waiting < own_queue )); then answer "$ours" "$why"; fi
answer "$hosted" "$why"
