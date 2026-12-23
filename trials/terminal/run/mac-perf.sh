#!/bin/bash
# The timings, one after another on a machine that does nothing else: run/mac-perf.sh, in the folder rsync filled
cd "$(dirname "$0")/.." && mkdir -p results/perf
export PATH=$HOME/.bun/bin:/opt/homebrew/bin:$PATH PLAYWRIGHT_BROWSERS_PATH=$PWD/browsers
one() { bun run/perf.ts --no-build --browser $1 --form $2 --renderer $3 ${4:+--channel $4 --headed} --out results/perf/mac-$1-$2-$3.json; }
# Chrome with a window: without one it draws about 12 frames a second on a Mac
one chromium desktop auto chrome; one webkit desktop auto; one chromium phone dom chrome; one webkit phone dom
echo DONE
