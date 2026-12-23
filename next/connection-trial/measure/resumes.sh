#!/bin/bash
# So many resumes on another machine, split over phones that run side by side; each closes its tunnel, waits a second,
# opens it again and sends an answer. Usage: resumes.sh PC_PROGRAM HOST PHONES TIMES LABEL [ENV=VALUE]
pc=$1 host=$2 phones=$3 times=$4 label=$5 env=$6
dir=$(mktemp -d); trap 'kill $(cat "$dir"/*/pid) 2>/dev/null; rm -rf "$dir"' EXIT
for i in $(seq "$phones"); do
  mkdir "$dir/$i"; "$pc" -dir "$dir/$i" -text < /dev/null > "$dir/$i/out.txt" 2>&1 & echo $! > "$dir/$i/pid"
done
for i in $(seq "$phones"); do
  until grep -q ^ovis1 "$dir/$i/out.txt" 2>/dev/null; do sleep 0.1; done
  (printf 'scan %s\nresume\nsleep 5\ntrial %s\nstate\n' "$(grep ^ovis1 "$dir/$i/out.txt")" "$times" |
    ssh -o BatchMode=yes "$host" "d=\$(mktemp -d); $env /root/conn-trial/phone -dir \$d; rm -rf \$d" > "$dir/$i/phone.txt" 2>/dev/null) &
  jobs[i]=$!
done
wait "${jobs[@]}"
cat "$dir"/*/phone-*.jsonl | LABEL=$label ANSWERS=$(cat "$dir"/*/answers.jsonl | wc -l) node -e '
  const seen = new Map(); // the phone may hand in a piece of its log twice
  for (const l of require("fs").readFileSync(0, "utf8").trim().split("\n")) seen.set(l, JSON.parse(l));
  const all = [...seen.values()], p = (q, l) => l.sort((a, b) => a - b)[Math.ceil(l.length * q / 100) - 1];
  const say = (n, l) => `${n} ${l.length}: p50 ${p(50, l)} p95 ${p(95, l)} max ${p(100, l)}`;
  const c = all.filter((e) => e.Kind === "connected" && e.Reason === "trial"), a = all.filter((e) => e.Kind === "answered");
  const step = (n) => c.map((e) => e.Steps.find((s) => s.Name === n)?.Ms);
  console.log(process.env.LABEL, "|", say("resumes", c.map((e) => e.Ms)), "| of that relay", p(50, step("relay")), "tunnel and first reply", p(50, step("answer")) - p(50, step("relay")),
    "| second attempts", c.filter((e) => e.Attempt > 1).length, "|", say("answers", a.map((e) => e.Ms)), "| typed on the PC", process.env.ANSWERS, "|", say("direct", all.filter((e) => e.Kind === "path" && e.Path !== "relay").map((e) => e.Ms)));'
grep -h goroutines "$dir"/*/phone.txt | sed 's/.*goroutines/goroutines/'
