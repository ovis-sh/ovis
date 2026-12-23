#!/bin/bash
# The PC stops answering while a phone on another machine sends one answer a second for 40 s: "freeze" stops the PC
# program for 15 s and lets it go on, "restart" kills it and starts it again 5 s later. Usage: pc-gone.sh PC_PROGRAM HOST HOW OUTDIR
pc=$1 host=$2 how=$3 dir=$4/$3; rm -rf "$dir"; mkdir -p "$dir"
start() { "$pc" -dir "$dir" -text < /dev/null >> "$dir/out.txt" 2>&1 & id=$!; }
mark() { echo "{\"At\":\"$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)\",\"Mark\":\"$1\"}" >> "$dir/marks.jsonl"; }
trap 'kill -CONT $id; kill $id' EXIT
start; until grep -q ^ovis1 "$dir/out.txt"; do sleep 0.1; done
(printf 'scan %s\nresume\nsleep 4\nsend 40\nsleep 50\n' "$(head -1 "$dir/out.txt" | grep ^ovis1 || grep ^ovis1 "$dir/out.txt")" |
  ssh -o BatchMode=yes "$host" "rm -rf /root/conn-trial/run/$how; mkdir -p /root/conn-trial/run/$how; /root/conn-trial/phone -dir /root/conn-trial/run/$how" > "$dir/phone.txt" 2>/dev/null) &
job=$!; sleep 14
case $how in
  freeze) mark gone; kill -STOP $id; sleep 15; kill -CONT $id; mark back ;;
  restart) mark gone; kill $id; sleep 5; start; mark back ;;
esac
wait $job
scp -q "$host:/root/conn-trial/run/$how/*.json*" "$dir/"
