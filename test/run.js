// Runs the end-to-end tests: every test/*.test.js, each file in a process of its own, several at once.
// Run with: npm test. While working, run one file: node --test test/fonts.test.js
//
// The tests that depend on timing, in timing.test.js, run first and alone, so printing in the others can't slow them.

import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retrySummary } from './retry-summary.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ALONE = ['timing.test.js'];
// The slowest files start first, so none is left running by itself at the end.
const SLOWEST = ['line-breaks.test.js', 'page-layout.test.js', 'style-variables.test.js', 'style-spacing.test.js', 'stylesheets.test.js', 'cli.test.js', 'style-isolation.test.js'];
// Each file prints through one Chrome or Safari at a time, so this is how many print at once.
const CONCURRENCY = 6;

const files = readdirSync(HERE).filter((f) => f.endsWith('.test.js'));
const rest = files.filter((f) => !ALONE.includes(f)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
function rank(file) {
  const i = SLOWEST.indexOf(file);
  return i === -1 ? SLOWEST.length : i;
}

// Each file writes the names of the tests whose Chrome launch ran again here (see test/helpers.js).
const scratch = mkdtempSync(join(tmpdir(), 'md2pdf-runner-'));
process.env.MD2PDF_TEST_RETRIED = join(scratch, 'retried');
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

// One report for both phases: each phase's totals (tests 3, pass 3, …) are added up and given once, at the end.
const events = new PassThrough({ objectMode: true });
const report = events.compose(spec);
report.pipe(process.stdout);
const totals = new Map();
for (const [phase, concurrency] of [[ALONE, 1], [rest, CONCURRENCY]]) {
  for await (const event of run({ files: phase.map((f) => join(HERE, f)), concurrency })) {
    if (event.type === 'test:fail') process.exitCode = 1;
    const total = event.type === 'test:diagnostic' && event.data.nesting === 0 && /^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/.exec(event.data.message);
    if (total) totals.set(total[1], (totals.get(total[1]) ?? 0) + Number(total[2]));
    else events.write(event);
  }
}
for (const [name, value] of totals) events.write({ type: 'test:diagnostic', data: { nesting: 0, message: `${name} ${+value.toFixed(6)}` } });
events.end();
await finished(report, { writable: false });

let names = [];
try {
  names = readFileSync(process.env.MD2PDF_TEST_RETRIED, 'utf8').split('\n').filter(Boolean);
} catch {
  // No launch ran again.
}
process.stdout.write(retrySummary(names));
