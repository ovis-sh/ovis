# Runtime import guard under concurrent load

The worker pool shortens a single guard run, but the concurrent measurements do not justify enabling
it by default. With four copies of the guard the median sampled peak across all jobs rose from
985 MiB to 2,047 MiB. Every measured comparison showed higher memory usage. No workload here
represents a complete CI run.

## Method

Compare the serial guard in `b428ed1c7039e54bda77f5adbb650c6678cffc8f` (A) and the worker
candidate in `8fc8695e44e966100d1bddd7231995e997678524` (B) in the same disposable Linux checkout,
with Bun 1.5.0, TypeScript 7.1.2 and the same installed dependencies. The driver reads the original
test from Git into a temporary test file. Both versions see the same source files and workspace
import walker. The optional worker callback is unused by the serial test.

CI starts four unit test workers. Each batch here launches four separate Bun processes at once.
The mixed batch runs one complete runtime guard file, the workspace graph, legacy imports and host
conventions (4 + 15 + 5 + 54 tests). The stress batch runs the runtime guard four times (16 tests).
It represents overlapping jobs, not the normal mix in one CI run. A nonzero exit or mismatch in
passed test counts aborts the comparison.

Warm up both sides once (index −1). Alternate AB and BA. At indices 2 and 5 run A on both
sides to measure same-code noise. Time the batch through the last completion, polling at 100 ms
intervals. For equal work, the throughput change is `100 × (A seconds / B seconds − 1)`.
For memory the change is `100 × (B peak / A peak − 1)`. Report the median of individual pair
changes. The columns of marginal medians cannot recover that statistic.

## [Measured batches](benchmarks/guard-load.jsonl)

| Workload | A median time | B median time | Throughput | Faster | A median peak | B median peak | Peak change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 33.21 s | 28.58 s | +22.6% | 5/6 | 1,938 MiB | 1,793 MiB | −8.0% |
| Four guards | 23.86 s | 21.46 s | +7.4% | 4/6 | 985 MiB | 2,047 MiB | +111.4% |

The timing noise is substantial. The two same-code throughput differences were −14.8% and +15.3%
for mixed batches and +58.4% and −37.1% for four guards. One four-guard pair was 214.9% faster,
another was 32.0% slower. All observations are retained. Applying the existing benchmark's
load tolerance to the runnable-task readings at batch start as a sensitivity check leaves only
2/6 mixed pairs (−3.1% throughput, +0.4% memory) and 4/6 stress pairs (+7.4%, +111.4%).
A single load reading misses later contention.

The peak is the maximum sampled sum of Linux proportional set size (PSS) over the four process
groups, including native compiler children. PSS divides shared pages among their users. Reading
`smaps_rollup` takes time, the snapshots are sequential and transient peaks may be missed.
In the four-guard case the process count peaked at 8 versus 20. The memory change was +97.9% to
+137.3% across the six pairs, well beyond the −12.4% to +8.3% observed in the two controls.

## Timing without memory polling

The first timing-only attempt stopped during the serial warm-up. Its import check reported
113.54 s elapsed against the 60 s test timeout. No complete pair was available, and the timeout
was left unchanged for the retry. The retry also stopped before a complete warm-up pair.
The workspace graph peer timed out at 60.07 s. Neither attempt contributes a speed estimate.
The PSS sampler's impact on throughput therefore remains unknown. The runs cannot show a
reliable end-to-end CI gain.

## Reproduce

Run from the candidate branch in a disposable Linux test VM with Python 3, Bun 1.5.0 and the
base commit in Git history. Each invocation prints JSON lines.

```bash
bun install --frozen-lockfile
python3 scripts/bench/guard-load.py b428ed1c7039e54bda77f5adbb650c6678cffc8f
python3 scripts/bench/guard-load.py b428ed1c7039e54bda77f5adbb650c6678cffc8f --time-only
```
