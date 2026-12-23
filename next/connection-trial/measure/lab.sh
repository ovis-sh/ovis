#!/bin/bash
# Runs the scenarios of net.sh side by side on another machine, against a PC program here that reads commands from
# PCDIR/in. Usage: lab.sh PCDIR HOST SCENARIO...
pc=$1 host=$2; shift 2
for s; do
  n=$(grep -c ^paired "$pc/out.txt"); lines=$(wc -l < "$pc/out.txt")
  echo > "$pc/in"
  until [ "$(wc -l < "$pc/out.txt")" -gt "$lines" ]; do sleep 0.05; done
  code=$(grep ^ovis "$pc/out.txt" | tail -1)
  ssh -o BatchMode=yes "$host" "docker run -d --rm --privileged -e TIMES=${TIMES:-20} -e RELAY_IP=$RELAY_IP --name conn-trial-$s -v /root/conn-trial:/trial conn-trial-lab /trial/net.sh $s $code" > /dev/null 2>&1
  for _ in $(seq 120); do [ "$(grep -c ^paired "$pc/out.txt")" -gt "$n" ] && break; sleep 0.1; done
  [ "$(grep -c ^paired "$pc/out.txt")" -gt "$n" ] || echo "$s: not paired within 12 s"
done
for s; do ssh -o BatchMode=yes "$host" "docker wait conn-trial-$s" > /dev/null 2>&1; done
rm -rf "$pc/run"; ssh -o BatchMode=yes "$host" "cd /root/conn-trial && tar cf - run" 2>/dev/null | tar xf - -C "$pc"
