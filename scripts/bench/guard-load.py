"""Compare four simultaneous Bun jobs on Linux from a disposable test checkout."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

CANDIDATE = "apps/host/runtime-types.conventions.test.ts"
PEERS = ["scripts/workspace-dag.test.ts", "apps/host/legacy-herdr.conventions.test.ts", "apps/host/conventions.test.ts"]


def log(**record):
    print(json.dumps(record, separators=(",", ":")), flush=True)


def memory(groups):
    # Sum proportional resident memory over the four groups, including tsc children.
    # Shared resident pages are charged proportionally instead of once per worker.
    kib = count = 0
    for pid in os.listdir("/proc"):
        if not pid.isdecimal():
            continue
        try:
            if os.getpgid(int(pid)) not in groups:
                continue
            with open(f"/proc/{pid}/smaps_rollup") as stream:
                for line in stream:
                    if line.startswith("Pss:"):
                        kib += int(line.split()[1])
                        count += 1
                        break
        except (FileNotFoundError, ProcessLookupError):
            continue  # Exited during enumeration.
    return kib, count


def batch(paths, monitor):
    with tempfile.TemporaryDirectory() as tmp:
        logs = [Path(tmp) / str(i) for i in range(len(paths))]
        children = []
        peak = processes = samples = 0
        busy = Path("/proc/loadavg").read_text().split()[3].split("/")[0]
        begin = time.monotonic()
        try:
            for path, output in zip(paths, logs):
                with output.open("wb") as stream:
                    children.append(subprocess.Popen(
                        ["bun", "test", "--timeout", "60000", "./" + path],
                        env={**os.environ, "HERDR_TEST_MODE": "unit"},
                        stdout=stream, stderr=subprocess.STDOUT, start_new_session=True))
            groups = {child.pid for child in children}
            while any(child.poll() is None for child in children):
                if monitor:
                    kib, count = memory(groups)
                    peak = max(peak, kib)
                    processes = max(processes, count)
                    samples += 1
                if time.monotonic() - begin > 240:
                    raise TimeoutError("batch timed out")
                time.sleep(0.1)
            elapsed = time.monotonic() - begin
        finally:
            for child in children:
                if child.poll() is None:
                    os.killpg(child.pid, 9)
                    child.wait()
        passed = []
        for child, path in zip(children, logs):
            output = path.read_text()
            match = re.search(r"^\s*(\d+) pass$", output, re.MULTILINE)
            if child.returncode or not match or int(match[1]) == 0:
                raise RuntimeError(output[-2000:])
            passed.append(int(match[1]))
        if monitor and (not peak or processes <= len(paths)):
            raise RuntimeError("missing compiler memory samples")
        return dict(seconds=round(elapsed, 3), peakPssMiB=round(peak / 1024, 1) if monitor else None,
                    maxProcesses=processes if monitor else None, samples=samples, busy=int(busy), passed=passed)


def main(revision, monitor):
    def output(*cmd):
        return subprocess.check_output(cmd).decode().strip()
    base = output("git", "rev-parse", "--verify", revision + "^{commit}")
    log(base=base, candidate=output("git", "rev-parse", "HEAD"), cpus=len(os.sched_getaffinity(0)),
        bun=output("bun", "--revision"), kernel=os.uname().release, monitor=monitor)
    with tempfile.NamedTemporaryFile(dir="apps/host", prefix="baseline-", suffix=".test.ts") as test:
        test.write(subprocess.check_output(["git", "show", f"{base}:{CANDIDATE}"]))
        test.flush()
        original = os.path.relpath(test.name)
        for scenario in ["mixed", "guards"]:
            def jobs(path):
                return [path, *PEERS] if scenario == "mixed" else [path] * 4
            for i in range(-1, 8 if monitor else 6):
                control = i in (2, 5)
                order = "BA" if i % 2 else "AB"
                rows = {side: batch(jobs(original if side == "A" or control else CANDIDATE), monitor) for side in order}
                if rows["A"]["passed"] != rows["B"]["passed"]:
                    raise RuntimeError("unequal workloads")
                log(scenario=scenario, index=i, control=control, order=order, **rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", help="base commit with the serial guard")
    parser.add_argument("--time-only", action="store_true", help="skip PSS sampling to check measurement overhead")
    args = parser.parse_args()
    main(args.revision, not args.time_only)
