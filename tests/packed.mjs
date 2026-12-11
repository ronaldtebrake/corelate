import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { git } from '../src/inventory.js';
import { demoConfig, fixture } from './fixtures.js';

async function checkDemo(bin, cwd) {
  const server = spawn(bin, ['demo', '--port', '0'], { cwd, stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000 });
  const closed = once(server, 'close');
  try {
    const lines = createInterface({ input: server.stdout });
    const [line] = await Promise.race([once(lines, 'line'), closed]);
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(origin, 'Expected the demo to print its loopback URL');
    const response = await fetch(origin + '/api/drupal/plan', { signal: AbortSignal.timeout(15_000) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.mode, 'live');
    assert.equal(result.receipt.nativeQueryRan, true);
    const graph = readFileSync(join(cwd, 'node_modules/corelate/site/evidence/pr-2/main.rl'));
    assert.equal(result.baseline.rawSha256, hash('sha256', graph));
    assert.equal(result.selectedIds.length, 5);
    assert.equal(result.skippedIds.length, 3);
  } finally {
    server.kill();
    await closed;
  }
}

test('the installed tarball plans an independent repository and queries its bundled Drupal graph', async t => {
  const guide = readFileSync(new URL('../docs/planner.md', import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(guide.split('```json')[1].split('```')[0]), demoConfig);
  const dir = mkdtempSync(join(tmpdir(), 'corelate-packed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'consumer');
  const base = fixture(cwd, {
    'package.json': JSON.stringify({ name: 'consumer', private: true, type: 'module', scripts: { test: 'node --test' } }),
    'corelate.json': JSON.stringify(demoConfig),
    'authorization/access.js': 'export const allowed = false;',
    'media/unchanged.test.js': `import assert from 'node:assert/strict';
      import { allowed } from '../authorization/access.js';
      assert.equal(allowed, false, 'Unexpected media access');`,
    'export/unchanged.test.js': `import assert from 'node:assert/strict';
      assert.equal(JSON.stringify({ value: 42 }), '{"value":42}');`
  });
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', dir],
    { cwd: new URL('../', import.meta.url) }));
  execFileSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund', '--no-save', join(dir, filename)], { cwd });
  const bin = join(cwd, 'node_modules/.bin/corelate');
  const cli = (...args) => JSON.parse(execFileSync(bin, args, { cwd }));
  const inspect = cli('inspect');
  assert.equal(inspect.commit, base);
  assert.equal(inspect.task_candidates[0].command, 'node --test');

  // Only the test harness runs these fixed fixtures. Never execute commands from a plan.
  const tests = { 'media-behavior': 'media/unchanged.test.js', 'report-export': 'export/unchanged.test.js' };
  const suite = Object.keys(tests);
  function failures(ids) {
    return ids.filter(id => {
      const result = spawnSync(process.execPath, [tests[id]], { cwd, encoding: 'utf8' });
      if (result.error) throw result.error;
      if (result.status === 0) return false;
      assert.match(result.stderr, /AssertionError.*Unexpected media access/);
      return true;
    });
  }
  assert.deepEqual(failures(suite), []);
  function planChange(file, output) {
    writeFileSync(join(cwd, file), 'export const allowed = true;');
    git(cwd, 'add', '--', file);
    git(cwd, 'commit', '-qm', 'Fixture change');
    return cli('plan', '--base', 'HEAD~1', '--config', 'corelate.json', '--output', output);
  }
  const plan = planChange('authorization/access.js', 'snapshot');
  assert.equal(plan.tasks['media-behavior'].decision, 'run');
  assert.equal(plan.tasks['report-export'].decision, 'would_skip');
  const selected = suite.filter(id => plan.tasks[id].decision === 'run');
  const actual = failures(suite);
  assert.deepEqual(actual, ['media-behavior']);
  assert.deepEqual(failures(selected), actual);
  t.diagnostic('Access change · selected 1 of 2 · both runs caught the media regression');
  const explanation = cli('explain', '--snapshot', 'snapshot', '--task', 'media-behavior');
  assert.ok(explanation.reasons.some(reason => reason.kind === 'dependency'));
  assert.equal(cli('verify', '--snapshot', 'snapshot').kind, 'plan');

  const fallback = planChange('unknown.js', 'fallback');
  assert.deepEqual(fallback.unresolved.map(item => item.path), ['unknown.js']);
  assert.deepEqual(Object.values(fallback.tasks).map(task => task.decision), ['run', 'run']);
  t.diagnostic('Unknown input · kept both tests');
  await checkDemo(bin, cwd);
  t.diagnostic('Bundled Drupal graph · live Cypher selected 5 of 8');
});
