// Puts a phone's log and marks beside the PC's file of answers. Usage: node summary.mjs answers.jsonl RUNDIR...
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const at = (p, list) => list.sort((a, b) => a - b)[Math.max(0, Math.ceil((list.length * p) / 100) - 1)] ?? '-';
const [answers, ...runs] = process.argv.slice(2);
const typed = new Map();
for (const a of lines(answers)) typed.set(a.ID, (typed.get(a.ID) ?? 0) + 1);
for (const run of runs) {
  const log = lines(`${run}/log.jsonl`);
  const outages = [];
  for (const m of lines(`${run}/marks.jsonl`)) {
    if (m.Mark === 'gone') outages.push([Date.parse(m.At), Infinity]);
    if (m.Mark === 'back' && outages.length && outages.at(-1)[1] === Infinity) outages.at(-1)[1] = Date.parse(m.At);
  }
  const got = log.filter((e) => e.Kind === 'answered');
  // An answer tapped while there is no network at all counts from the moment the network is back.
  const ms = got.map((e) => {
    const end = Date.parse(e.At), start = end - e.Ms;
    const o = outages.find(([a, b]) => end > b && start < b);
    return Math.round(end - Math.max(start, o ? o[1] : 0));
  });
  const connects = log.filter((e) => e.Kind === 'connected' && !e.Steps.some((s) => s.Name === 'pair'));
  const first = log.find((e) => e.Kind === 'connected');
  const paths = log.filter((e) => e.Kind === 'path').map((e) => `${e.Path} ${e.Ms}`);
  const left = JSON.parse(readFileSync(`${run}/phone.json`, 'utf8')).Outbox?.length ?? 0;
  const ids = got.map((e) => e.ID);
  console.log(
    basename(run).padEnd(14), `first ${first?.Ms ?? '-'} ms | reconnects ${connects.length}: p50 ${at(50, connects.map((e) => e.Ms))} p95 ${at(95, connects.map((e) => e.Ms))} max ${at(100, connects.map((e) => e.Ms))}`,
    `| answers ${got.length}: p50 ${at(50, ms)} p95 ${at(95, ms)} max ${at(100, ms)} | unsent ${left} lost ${ids.filter((i) => !typed.has(i)).length} twice ${ids.filter((i) => typed.get(i) > 1).length} sent again ${got.filter((e) => e.Sends > 1).length}`,
    `| direct: ${paths.slice(0, 4).join(', ') || 'never'}${paths.length > 4 ? ` … ${paths.length} times` : ''}`,
  );
}
