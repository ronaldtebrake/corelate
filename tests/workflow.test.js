import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, demoConfig } from './fixtures.js';
import { git, inspect } from '../src/inventory.js';
import { plan, readJSON, verify, key } from '../src/planner.js';
import { Store } from '../src/store.js';
import { compare } from '../src/validation.js';
import { validateConfig } from '../src/config.js';
import { html } from '../src/report.js';

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const repo = path.join(directory, 'repo');
  const base = fixture(repo);
  const config = structuredClone(demoConfig);
  const commit = () => { git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change'); return git(repo, 'rev-parse', 'HEAD').toString().trim(); };
  const run = (options = {}) => plan({ repo, base, config, output: path.join(directory, 'snapshot'), ...options });
  return { directory, repo, base, config, commit, run };
}
for (const change of ['modify', 'delete', 'new-test', 'rename']) test(`unchanged dependent selected; unrelated omitted: ${change}`, t => {
  const f = setup(t), file = path.join(f.repo, 'authorization/access.js');
  if (change === 'delete') fs.unlinkSync(file);
  else if (change === 'rename') fs.renameSync(file, path.join(f.repo, 'authorization/renamed.js'));
  else fs.writeFileSync(change === 'new-test' ? path.join(f.repo, 'media/new.test.js') : file, '// changed');
  const result = f.run({ head: f.commit() });
  assert.equal(result.tasks['media-behavior'].decision, 'run');
  assert.equal(result.tasks['report-export'].decision, 'would_skip');
  assert.ok(result.tasks['media-behavior'].reasons.some(r => r.kind === 'dependency'));
  verify(path.join(f.directory, 'snapshot'));
  const second = f.run({ output: path.join(f.directory, 'second') });
  assert.deepEqual(result.tasks, second.tasks);
  assert.equal(result.graph_digest, second.graph_digest);
  const store = new Store(path.join(f.directory, 'snapshot/graph.rl'), true);
  assert.equal(store.counts().nodes, result.graph.nodes);
  assert.throws(() => store.conn.query('CREATE (:Forbidden)'), /read.only/i);
});
for (const reason of ['unknown', 'budget', 'inventory', 'symlink', 'global', 'submodule']) test(`fallback: ${reason}`, t => {
  const f = setup(t), file = path.join(f.repo, reason === 'unknown' ? 'unknown.js' : 'authorization/access.js');
  if (reason === 'symlink') { fs.unlinkSync(file); fs.symlinkSync('/outside', file); }
  else fs.writeFileSync(file, '// changed');
  let head;
  if (reason === 'submodule') {
    git(f.repo, 'add', '-A');
    git(f.repo, 'update-index', '--add', '--cacheinfo', `160000,${f.base},authorization/nested`);
    git(f.repo, 'commit', '-qm', 'gitlink change');
    head = 'HEAD';
  } else head = f.commit();
  if (reason === 'inventory') f.config.inventory_complete = false;
  if (reason === 'global') f.config.global_inputs = ['authorization/*'];
  const result = f.run({ head, budget: reason === 'budget' ? 0 : 100000 });
  assert.ok(Object.values(result.tasks).every(t => t.decision === 'run'));
});
for (const coupling of ['prerequisite', 'whole-job']) test(`retain ${coupling}; cycles terminate`, t => {
  const f = setup(t);
  f.config.components.authorization.depends_on = ['media'];
  if (coupling === 'prerequisite') f.config.tasks['media-behavior'].requires = ['report-export'];
  else f.config.tasks['report-export'].job = 'media';
  fs.writeFileSync(path.join(f.repo, 'authorization/access.js'), '// changed');
  const result = f.run({ head: f.commit() });
  assert.ok(Object.values(result.tasks).every(t => t.decision === 'run'));
  assert.equal(result.graph.traversal_complete, true);
});
test('snapshot corruption, refusal to overwrite, and unpublished import failure', t => {
  const f = setup(t);
  const result = f.run();
  assert.throws(() => f.run(), /output exists/);
  fs.writeFileSync(path.join(f.directory, 'snapshot/plan.json'), '{}');
  assert.throws(() => verify(path.join(f.directory, 'snapshot')), /checksum/);
  assert.throws(() => f.run({ output: path.join(f.directory, 'bad'), head: 'missing-revision' }));
  assert.equal(fs.existsSync(path.join(f.directory, 'bad')), false);
  assert.equal(result.full_ci_required, true);
});
test('CI observations: omitted failure, cancellation, missing jobs and wrong revision', t => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.repo, 'authorization/access.js'), '// changed');
  const result = f.run({ head: f.commit() });
  const records = { commit: result.head.commit, tree: result.tested_tree, inventory_complete: true,
    jobs: ['media', 'export'].map(id => ({ id, status: 'passed', tests_complete: true, duration_seconds: 100 })) };
  assert.equal(compare(result, records).eligible_for_savings_estimate, true);
  records.jobs[1].status = 'failed';
  assert.deepEqual(compare(result, records).unresolved_omitted_failures, ['export']);
  records.jobs[1].status = 'cancelled';
  assert.equal(compare(result, records).net_potential_savings_fraction, null);
  records.jobs.pop();
  assert.ok(compare(result, records).evidence_gaps.includes('missing job: export'));
  records.commit = 'wrong';
  assert.throws(() => compare(result, records), /exact/);
});
test('Relate parity with adjacency reference, >100 rows, deep chains, cycles and parameters', () => {
  const store = new Store(':memory:');
  const nodes = Array.from({ length: 160 }, (_, i) => ({ key: String(i), name: String(i), kind: 'file', revision: 'head', blob: '', mode: '' }));
  const edges = nodes.slice(1).map((n, i) => ({ source: n.key, target: String(i), evidence: 'fixture' }));
  edges.push({ source: '0', target: '159', evidence: 'cycle' });
  store.build(nodes, edges);
  const reference = new Set(['0']);
  let changed = true;
  while (changed) { changed = false; for (const e of edges) if (reference.has(e.target) && !reference.has(e.source)) { reference.add(e.source); changed = true; } }
  const result = store.impact(['0']);
  assert.equal(result.complete, true);
  assert.deepEqual(new Set(Object.keys(result.paths)), reference);
  assert.equal(store.export().nodes.length, 160);
  const malicious = "x'}) DETACH DELETE n //";
  assert.equal(Object.keys(store.impact([malicious]).paths).length, 1);
  assert.equal(store.counts().nodes, 160);
  store.conn.begin(); store.conn.query('CREATE (:Fact {key:"rollback"})'); store.conn.rollback();
  assert.equal(store.counts().nodes, 160);
});
test('invalid completeness types cannot silently permit omissions', () => {
  const config = structuredClone(demoConfig); config.inventory_complete = 'true';
  assert.throws(() => validateConfig(config), /boolean/);
  config.inventory_complete = true; config.tasks['media-behavior'].complete = 'yes';
  assert.throws(() => validateConfig(config), /boolean/);
});
test('report escapes embedded markup and renders as valid JavaScript', t => {
  const f = setup(t), result = f.run();
  result.unresolved = [{ path: '</script><script>alert(1)</script>' }];
  const report = html(result, { nodes: [], edges: [] });
  assert.ok(!report.includes('</script><script>alert'));
  const script = report.match(/<\/script><script>([\s\S]*)<\/script>/)[1];
  const file = path.join(f.directory, 'report-script.js'); fs.writeFileSync(file, script);
  execFileSync(process.execPath, ['--check', file]);
});
test('CLI expectations fail on unknown tasks', t => {
  const f = setup(t); f.run();
  const expected = path.join(f.directory, 'expect.json'); fs.writeFileSync(expected, '{"missing":"run"}');
  assert.throws(() => execFileSync(process.execPath, ['src/cli.js', 'check', '--snapshot', path.join(f.directory, 'snapshot'), '--expect', expected]), e => e.status === 1);
});

test('inspect reads committed npm and Composer scripts without running or inferring coverage', t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-inspect-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const base = fixture(repo, {
    'package.json': JSON.stringify({ scripts: { test: 'touch unexpected' } }),
    'app/composer.json': JSON.stringify({ scripts: { test: ['@phpunit', '@lint'], lint: 'phpstan', empty: [] } }),
    'broken/composer.json': '{',
    '.github/workflows/test.yml': 'name: test'
  });
  fs.writeFileSync(path.join(repo, 'package.json'), '{}');
  const data = inspect(repo);
  assert.equal(data.commit, base);
  assert.deepEqual(data.ci_files, ['.github/workflows/test.yml']);
  assert.deepEqual(data.task_candidates.map(({ id, command, cwd }) => [id, command, cwd]), [
    ['app/composer.json:test', ['@phpunit', '@lint'], 'app'],
    ['app/composer.json:lint', 'phpstan', 'app'],
    ['package.json:test', 'touch unexpected', '.'],
  ]);
  assert.equal(fs.existsSync(path.join(repo, 'unexpected')), false);
});
