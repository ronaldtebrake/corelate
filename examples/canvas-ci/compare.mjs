import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const dir = process.argv[2];
const specFile = 'componentOperations.spec.ts';
const read = path => readFileSync(join(dir, path), 'utf8');
const errors = [];
const check = (ok, message) => { if (!ok) errors.push(message); };
const sameLines = (a, b) => a.length === b.length && new Set(b).size === b.length && b.every(n => a.includes(n));
const specs = suite => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];

// This controlled rollback must reproduce one particular assertion. A timeout,
// unrelated error, retry, or two green runs would not demonstrate detection.
function observe(name) {
  const cases = {};
  let durationMs = null;
  try {
    const report = JSON.parse(read(name + '/results.json'));
    const stats = report.stats;
    check(!report.errors.length && !stats.flaky && !stats.skipped, name + ' has suite errors, retries or skips.');
    for (const spec of specs(report)) {
      const { line, tests, title } = spec;
      const test = tests[0];
      const result = test.results[0];
      const valid = basename(spec.file) === specFile && Number.isInteger(line) && !cases[line] &&
        typeof title === 'string' && title.length > 0 &&
        tests.length === 1 && test.projectName === 'chromium' && test.expectedStatus === 'passed' &&
        test.results.length === 1 && result.retry === 0;
      check(valid, name + ' has an unexpected test or retry.');
      if (!valid) continue;
      const { status, error, errors: failures } = result;
      cases[line] = { title, status };
      if (line === 166) {
        const location = error?.location ?? result.errorLocation;
        const message = stripVTControlCharacters(error?.message ?? '');
        check(status === 'failed' && failures.length === 1 &&
          basename(location?.file ?? '') === specFile && location?.line === 193 &&
          /Expected:\s*0\s+Received:\s*1\b/.test(message),
          name + ' did not reproduce the link-help assertion at line 193.');
      } else {
        check(status === 'passed' && failures.length === 0 && !error, name + ' had another failure at :' + line + '.');
      }
    }
    check(cases[166], name + ' did not run the link-help test.');
    check(stats.unexpected === 1 && stats.expected === Object.keys(cases).length - 1 &&
      read(name + '/exit-code').trim() === '1', name + ' did not exit with exactly one failure.');
    if (Number.isFinite(stats.duration) && stats.duration > 0) durationMs = stats.duration;
    else errors.push(name + ' has no usable timing.');
  } catch {
    errors.push(name + ' is missing a complete Playwright report or exit code.');
  }
  return { cases, durationMs, lines: Object.keys(cases).map(Number) };
}

let plan;
try { plan = JSON.parse(read('plan.json')); } catch { errors.push('Could not read the plan.'); }
const full = observe('full');
const selected = plan?.mode === 'selected' ? observe('selected') : null;
check(full.lines.length === 8, 'The full run must include all eight cases in the upstream spec.');
if (selected) {
  check(Array.isArray(plan.all) && sameLines(full.lines, plan.all), 'Full run differs from the base inventory.');
  check(Array.isArray(plan.selected) && sameLines(selected.lines, plan.selected), 'Selected run differs from the query.');
  check(selected.lines.length < full.lines.length, 'The query did not narrow the run.');
  for (const line of selected.lines) {
    const a = selected.cases[line], b = full.cases[line];
    check(a.title === b?.title && a.status === b?.status, 'Runs disagree at :' + line + '.');
  }
} else {
  errors.push('Full-run fallback. Selection was not verified.');
}
const missed = full.lines.filter(n => full.cases[n].status !== 'passed' && !selected?.cases[n]);
if (selected && missed.length) errors.push('Selection missed failures at ' + missed.join(', ') + '.');

const verified = errors.length === 0;
const report = { verified, errors, selected, full, missed: selected ? missed : null };
writeFileSync(join(dir, 'comparison.json'), JSON.stringify(report, null, 2) + '\n');

const time = run => run?.durationMs ? (run.durationMs / 1000).toFixed(2) + ' s' : '—';
const clean = value => String(value ?? '').replace(/[\x00-\x1f|`<>]/g, ' ');
const summary = [
  verified ? '## Same regression caught with ' + selected.lines.length + ' of ' + full.lines.length + ' tests'
    : '## Comparison not verified',
  '',
  ...errors.map(message => '- ' + message),
  ...(plan?.reason && !selected ? ['- ' + clean(plan.reason)] : []),
  ...(verified ? ['The rollback restored unwanted link help. Both runs found one instance where Drupal expected zero. All ' +
    (full.lines.length - selected.lines.length) + ' omitted tests passed in the full run.'] : []),
  '',
  '| Chromium · `' + specFile + '` | Selected | Full |',
  '| --- | --- | --- |',
  ...full.lines.map(n => '| `:' + n + '` ' + clean(full.cases[n].title) + ' | ' +
    (clean(selected?.cases[n]?.status) || (verified ? 'skip' : '—')) + ' | ' + clean(full.cases[n].status) + ' |'),
  '| **Playwright duration** | **' + time(selected) + '** | **' + time(full) + '** |',
  '',
  verified ? 'CI ran both suites to verify the plan. Times exclude installation and planning.' :
    'Times exclude installation and planning. Check the execution logs before interpreting these results.',
  '',
];
if (plan?.producerUrl && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/.test(plan.producerUrl)) {
  summary.push('[Base capture](' + plan.producerUrl + ') · `' + clean(plan.base) + '`', '');
}
if (typeof plan?.query === 'string') {
  summary.push('### RelateDB · ' + clean(plan.method), '', '```cypher', plan.query.replaceAll('`', ''), '```', '',
    'Graph SHA-256 `' + clean(plan.archiveSha256) + '` · tested merge `' + clean(plan.merge) + '`', '');
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n'));
console.log(summary.join('\n'));
if (!verified) process.exitCode = 1;
