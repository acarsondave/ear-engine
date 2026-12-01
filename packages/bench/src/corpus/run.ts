/**
 * Corpus scorer CLI.
 *   node packages/bench/dist/src/corpus/run.js [--quick] [--seed N] [--workers N<=3] [--reps N (full default 4)] [--family f1,f2] [--case idSubstring]
 *        [--factory path.js] [--out file.json] [--md file.md] [--dump-wav dir] [--list] [--label text]
 * A factory module default-exports (or exports `factory`) (a: {sampleRate, target, pool}) => {push, flush, setTarget}; the default builds
 * ear-engine's public ChordVerifier from whatever packages/ear-engine is checked out.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { encodeWav16 } from 'ear-engine';
import { aggregate, confusableStats, groupRows, HEAD, mdTable, row, table, worstFailures } from './report.js';
import { defaultFactory, runVerifier, scoreCase, type CaseResult, type VerifierFactory } from './score.js';
import { buildCase, listCases } from './scenarios.js';
import type { CaseSpec } from './types.js';

async function loadFactory(path: string | null): Promise<VerifierFactory> {
  if (!path) return defaultFactory;
  const m = await import(pathToFileURL(resolve(path)).href);
  return (m.factory ?? m.default) as VerifierFactory;
}

async function runOne(spec: CaseSpec, factory: VerifierFactory, dumpDir: string | null): Promise<CaseResult> {
  const b = await buildCase(spec);
  if (dumpDir) { mkdirSync(dumpDir, { recursive: true }); writeFileSync(join(dumpDir, `${spec.id.replace(/\//g, '_')}.wav`), encodeWav16(b.audio, b.fs)); writeFileSync(join(dumpDir, `${spec.id.replace(/\//g, '_')}.truth.json`), JSON.stringify({ spec, truth: b.truth, targets: b.targets, pool: b.pool, meta: b.meta }, null, 1)); }
  const { events, cpuMs } = runVerifier(b, factory);
  return scoreCase(b, events, cpuMs);
}

if (!isMainThread) {
  const { factoryPath, dumpDir } = workerData as { factoryPath: string | null; dumpDir: string | null };
  const factory = await loadFactory(factoryPath);
  parentPort!.on('message', async (spec: CaseSpec | 'stop') => {
    if (spec === 'stop') { process.exit(0); }
    try { parentPort!.postMessage({ ok: true, res: await runOne(spec, factory, dumpDir) }); } catch (e) { parentPort!.postMessage({ ok: false, id: spec.id, err: String((e as Error).stack ?? e) }); }
  });
}

function arg(name: string, def: string | null = null): string | null { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? (process.argv[i + 1] ?? def) : def; }
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const quick = flag('quick'), base = Number(arg('seed', '1'));
  const workers = Math.max(1, Math.min(3, Number(arg('workers', '3'))));
  const reps = Math.max(1, Number(arg('reps', quick ? '1' : '4')));
  let specs = listCases(base, reps).filter((s) => !quick || s.quick);
  const fam = arg('family'); if (fam) specs = specs.filter((s) => fam.split(',').includes(s.family));
  const only = arg('case'); if (only) specs = listCases(base, reps).filter((s) => only.split(',').some((o) => s.id.includes(o)));
  if (flag('list')) { for (const s of specs) console.log(`${s.id}\tseed=${s.seed}${s.quick ? '\tquick' : ''}`); console.log(`${specs.length} cases`); return; }
  if (!specs.length) throw new Error('no cases selected');
  const factoryPath = arg('factory'), dumpDir = arg('dump-wav');
  const t0 = Date.now();
  const results: CaseResult[] = [];
  const errors: string[] = [];
  let next = 0, done = 0;
  await new Promise<void>((res) => {
    const ws: Worker[] = [];
    const feed = (w: Worker): void => { if (next < specs.length) w.postMessage(specs[next++]); else { w.postMessage('stop'); } };
    let alive = workers;
    for (let k = 0; k < workers; k++) {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { factoryPath, dumpDir }, resourceLimits: { maxOldGenerationSizeMb: 3072 } });
      ws.push(w);
      w.on('message', (m: { ok: boolean; res?: CaseResult; err?: string; id?: string }) => {
        done++;
        if (m.ok) results.push(m.res!); else errors.push(`${m.id}: ${m.err}`);
        if (process.stderr.isTTY || done % 10 === 0 || done === specs.length) process.stderr.write(`\r[${done}/${specs.length}] ${((Date.now() - t0) / 1000).toFixed(0)}s   ${process.stderr.isTTY ? '' : '\n'}`);
        feed(w);
      });
      w.on('error', (e) => { errors.push(String(e)); if (--alive === 0) res(); });
      w.on('exit', () => { if (--alive === 0) res(); });
      feed(w);
    }
  });
  process.stderr.write('\n');
  if (errors.length) { console.error(`${errors.length} case(s) failed:\n${errors.slice(0, 5).join('\n')}`); }
  results.sort((a, b) => (a.id < b.id ? -1 : 1));
  const wall = (Date.now() - t0) / 1000;

  const { fam: famRows, subs } = groupRows(results);
  const total = aggregate('ALL', results);
  const worst = worstFailures(results, 10);
  const conf = confusableStats(results);
  const label = arg('label', 'ear-engine @ checked-out source')!;
  const mode = quick ? 'quick' : 'full';

  console.log(`\nCorpus (${mode}, base seed ${base}, reps ${reps}, ${results.length} cases, ${(total.audioSec / 60).toFixed(1)} min audio, wall ${wall.toFixed(0)}s, ${workers} workers) ${label}\n`);
  console.log(table([...famRows, total].map(row)));
  console.log('\nSub-scenarios:\n');
  console.log(table(subs.map(row)));
  const topFa = conf.fa.filter((p) => p.accepted).sort((a, b) => b.accepted / b.n - a.accepted / a.n || b.n - a.n).slice(0, 12);
  console.log(`\nConfusable false accepts (played->target, accepted/n), worst ${topFa.length}: ${topFa.map((p) => `${p.pair} ${p.accepted}/${p.n}`).join(', ') || 'none'}`);
  console.log('\nWorst failures (one per case; reproduce: node packages/bench/dist/src/corpus/run.js --seed ' + base + ' --case <id>):\n');
  worst.forEach((f, i) => console.log(`${String(i + 1).padStart(2)}. [${f.kind}] ${f.case} seed=${f.seed} t=${f.t.toFixed(2)}s conf=${f.conf === null ? '-' : f.conf.toFixed(2)}  ${f.what}`));

  const out = arg('out') ?? `corpus-results-${mode}.json`;
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, JSON.stringify({ label, mode, baseSeed: base, wallSec: wall, workers, total, families: famRows, subs, confusable: conf, worst, errors, cases: results }, null, 1));
  console.log(`\nwrote ${out}`);
  const md = arg('md');
  if (md) writeFileSync(md, renderMd({ reps, label, mode, base, wall, workers, results, famRows, subs, total, worst, conf }));
  if (errors.length) process.exitCode = 1;
}

function renderMd(o: { reps: number; label: string; mode: string; base: number; wall: number; workers: number; results: CaseResult[]; famRows: ReturnType<typeof groupRows>['fam']; subs: ReturnType<typeof groupRows>['subs']; total: ReturnType<typeof aggregate>; worst: ReturnType<typeof worstFailures>; conf: ReturnType<typeof confusableStats> }): string {
  const L: string[] = [];
  L.push(`# Corpus baseline: ${o.label}`, '');
  L.push(`Mode \`${o.mode}\`, base seed ${o.base}, ${o.reps} replicate draws per synthetic scenario, ${o.results.length} cases, ${(o.total.audioSec / 60).toFixed(1)} min of audio, wall ${o.wall.toFixed(0)} s on ${o.workers} workers. Generated by \`node packages/bench/dist/src/corpus/run.js ${o.mode === 'quick' ? '--quick ' : ''}--md docs/corpus-baseline.md\`; every number below is printed by that run.`, '');
  L.push('Columns: ok n = correctly played, scored strums; accept / false-rej (reject+partial) / unclear (unclear+no verdict) are shares of ok n; wrong n = strums that should not be accepted (foreign or missing chord tone); false-acc = share of those accepted; latency = strum onset to accept verdict (ms, median/p90); counted/true = accept events vs correct strums in counting drills (ph = accepts with no matching correct strum, dup = extra accepts inside one strum window, e.g. a second strike or a sustain accept); str P/R = precision/recall of the verifier\'s `missing` strings against the truly unsounded target strings (only strums of the target chord); cpu = verifier wall ms per audio second (3 workers share the VPS).', '');
  L.push('## Families', '', mdTable([...o.famRows, o.total].map(row)), '');
  L.push('## Sub-scenarios', '', mdTable(o.subs.map(row)), '');
  const topFa = o.conf.fa.filter((p) => p.accepted).sort((a, b) => b.accepted / b.n - a.accepted / a.n || b.n - a.n);
  L.push('## Confusable false accepts (played -> target)', '', topFa.length ? mdTable(topFa.slice(0, 25).map((p) => [p.pair, `${p.accepted}/${p.n}`]), ['played->target', 'accepted/n']) : 'none', '');
  const weakOk = o.conf.okPerChord.filter((p) => p.accepted < p.n).sort((a, b) => a.accepted / a.n - b.accepted / b.n).slice(0, 10);
  L.push('## Lowest accept rate of the correct chord, confusable set (per target)', '', mdTable(weakOk.map((p) => [p.pair, `${p.accepted}/${p.n}`]), ['target', 'accepted/n']), '');
  L.push('## Worst 10 failures (one per case)', '', 'Reproduce one with `node packages/bench/dist/src/corpus/run.js --seed ' + o.base + ' --case <id> [--dump-wav dir]`.', '');
  L.push(mdTable(o.worst.map((f, i) => [String(i + 1), f.kind, `\`${f.case}\``, String(f.seed), f.t.toFixed(2), f.conf === null ? '-' : f.conf.toFixed(2), f.what]), ['#', 'kind', 'case id', 'seed', 't (s)', 'conf', 'what'], [0, 1, 2, 6]), '');
  return L.join('\n');
}
void HEAD; void existsSync;
if (isMainThread) await main();
