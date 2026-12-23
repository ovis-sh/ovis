"""Sums up what phones sent of their logs. Usage: phone-log.py PCDIR/phone-*.jsonl"""
import collections, json, math, sys

seen = {}
for name in sys.argv[1:]:
    for line in open(name):
        try:
            seen[name, line] = json.loads(line)  # a phone may hand in the same piece twice
        except ValueError:
            pass
events = list(seen.values())


def say(what, ms):
    ms = sorted(ms)
    at = lambda p: ms[math.ceil(len(ms) * p / 100) - 1]
    print(f'{what:24} {len(ms):4}  p50 {at(50):6}  p95 {at(95):6}  max {ms[-1]:6} ms')


by = collections.defaultdict(list)
for e in events:
    if e['Kind'] == 'connected':
        by['connect: ' + e['Reason']].append(e['Ms'])
        if e['Attempt'] > 1:
            by['  with more attempts'].append(e['Ms'])
    elif e['Kind'] == 'answered':
        by['answer confirmed'].append(e['Ms'])
    elif e['Kind'] == 'path':
        by['way: ' + e['Path']].append(e['Ms'])
for what, ms in by.items():
    say(what, ms)
print('lost connections:', collections.Counter(e['Text'][:60] for e in events if e['Kind'] == 'lost').most_common(4))
print('battery:', [(e['At'][5:16], e['Text']) for e in events if e['Kind'] == 'battery'][-6:])
