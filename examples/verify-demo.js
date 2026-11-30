import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '@relate/relate';
import { checksum } from '../src/config.js';
import { git } from '../src/inventory.js';
import { readJSON, verify } from '../src/planner.js';
import { compare } from '../src/validation.js';

assert.ok(process.argv[2], 'usage: node examples/verify-demo.js PLAN_DIRECTORY');
const output = path.resolve(process.argv[2]);
const control = output + '-without-authorization-edge';
const evidence = output + '-evidence';
const results = readJSON(path.join(evidence, 'results.json'));
const changed = 'authorization/access.js';
const files = { media: 'media/unchanged.test.js', export: 'export/unchanged.test.js' };

function readPlan(directory) {
  assert.equal(verify(directory).kind, 'plan');
  const plan = readJSON(path.join(directory, 'plan.json'));
  assert.equal(plan.mode, 'shadow');
  assert.equal(plan.full_ci_required, true);
  assert.equal(plan.result_reuse, false);
  assert.deepEqual(plan.changed_files, [changed]);
  assert.deepEqual(plan.base, results.base);
  assert.deepEqual(plan.head, { commit: results.commit, tree: results.tree });
  assert.equal(plan.tested_tree, results.tree);
  assert.equal(plan.tasks['report-export'].decision, 'would_skip');
  return plan;
}

function assessTap(tap, failed) {
  assert.match(tap, /^# tests 1$/m);
  assert.match(tap, /^# cancelled 0$/m);
  assert.match(tap, /^# skipped 0$/m);
  assert.match(tap, failed ? /^# fail 1$/m : /^# pass 1$/m);
  if (failed) assert.match(tap, /AssertionError/);
}

function checkNativeLogs(phase, jobs, expectedFailure) {
  assert.deepEqual(jobs.map(job => job.id).sort(), Object.keys(files).sort());
  for (const job of jobs) {
    const failed = job.id === expectedFailure;
    assert.equal(job.log, `${phase}-${job.id}.tap`);
    const log = fs.readFileSync(path.join(evidence, job.log));
    assert.equal(checksum(log), job.log_sha256);
    assessTap(log.toString('utf8'), failed);
    assert.equal(job.status, failed ? 'failed' : 'passed');
    assert.equal(job.tests_complete, true);
  }
}

const plan = readPlan(output);
const controlPlan = readPlan(control);
const task = plan.tasks['media-behavior'];
assert.equal(task.decision, 'run');
assert.equal(task.command, `node --test ${files.media}`);
assert.deepEqual(task.components, ['media']);
assert.equal(controlPlan.tasks['media-behavior'].decision, 'would_skip');
const expectedControl = readJSON(path.join(output, 'config.json'));
assert.deepEqual(expectedControl.components.media.depends_on, ['authorization']);
delete expectedControl.components.media.depends_on;
assert.deepEqual(readJSON(path.join(control, 'config.json')), expectedControl);

const bundle = path.join(evidence, 'fixture.bundle');
assert.equal(checksum(fs.readFileSync(bundle)), results.bundle_sha256);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-verify-'));
try {
  const repo = path.join(temporary, 'repo');
  git(temporary, 'clone', '--quiet', '--no-checkout', bundle, repo);
  const identity = (rev, object) => git(repo, 'rev-parse', rev + object).toString().trim();
  assert.equal(identity(results.base.commit, '^{tree}'), results.base.tree);
  assert.equal(identity(results.commit, '^{tree}'), results.tree);
  assert.deepEqual(git(repo, 'diff', '--name-only', results.base.commit, results.commit).toString().trim().split('\n'), [changed]);
  for (const file of Object.values(files)) {
    assert.equal(identity(results.base.commit, ':' + file), identity(results.commit, ':' + file));
  }
  for (const [revision, failure] of [[results.base.commit, null], [results.commit, 'media']]) {
    git(repo, 'checkout', '--quiet', '--detach', revision);
    for (const [job, file] of Object.entries(files)) {
      const failed = job === failure;
      const observation = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], {
        cwd: repo, encoding: 'utf8', timeout: 30000
      });
      assert.ifError(observation.error);
      assert.equal(observation.status, Number(failed));
      assessTap(observation.stdout, failed);
    }
  }
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }

const selectionQuery = `MATCH (task:Fact {kind:'task', name:'media-behavior', revision:'head'})
      -[:DEPENDS_ON]->(media:Fact {kind:'component', name:'media', revision:'head'})
      -[:DEPENDS_ON]->(test:Fact {kind:'file', name:'media/unchanged.test.js', revision:'head'})
MATCH (media)-[reason:DEPENDS_ON]->(authorization:Fact {kind:'component', name:'authorization', revision:'head'})
      -[:DEPENDS_ON]->(source:Fact {kind:'file', name:'authorization/access.js', revision:'head'})
RETURN task.name AS task, test.name AS testFile, media.name AS component,
       authorization.name AS dependency, source.name AS changedFile, reason.evidence AS provenance`;

function decisionGraph(directory) {
  const conn = Database.open(path.join(directory, 'graph.rl'), { readOnly: true }).connect();
  const { rows: edges } = conn.query(`
    MATCH (a:Fact)-[r:DEPENDS_ON]->(b:Fact)
    RETURN a.key AS source, b.key AS target, r.evidence AS evidence ORDER BY source, target
  `);
  const { rows: paths } = conn.query(selectionQuery);
  return { edges, paths };
}
const fullGraph = decisionGraph(output);
const controlGraph = decisionGraph(control);
const removed = edge => ['base', 'head'].some(revision =>
  edge.source === JSON.stringify([revision, 'component', 'media']) &&
  edge.target === JSON.stringify([revision, 'component', 'authorization']));
const shape = edges => edges.map(({ source, target, evidence }) => ({ source, target, pointer: evidence.split('#')[1] }));
assert.equal(fullGraph.edges.filter(removed).length, 2);
assert.deepEqual(shape(controlGraph.edges), shape(fullGraph.edges.filter(edge => !removed(edge))));
assert.equal(fullGraph.paths.length, 1);
const [{ provenance, ...binding }] = fullGraph.paths;
assert.deepEqual(binding, { task: 'media-behavior', testFile: files.media, component: 'media',
  dependency: 'authorization', changedFile: changed });
assert.match(provenance, /^reviewed-config:[a-f0-9]{64}#\/components\/media\/depends_on$/);
assert.deepEqual(controlGraph.paths, []);

checkNativeLogs('base', results.base_jobs);
checkNativeLogs('head', results.jobs, 'media');
const fullCheck = compare(plan, results);
const controlCheck = compare(controlPlan, results);
assert.deepEqual(fullCheck.unresolved_omitted_failures, []);
assert.deepEqual(controlCheck.unresolved_omitted_failures, ['media']);
assert.equal(controlCheck.eligible_for_savings_estimate, false);
assert.equal(controlCheck.net_potential_savings_fraction, null);
console.log(JSON.stringify({ verified: true, changed, failing_test: files.media, failing_job: 'media',
  with_relationship: task.decision, without_relationship: controlPlan.tasks['media-behavior'].decision,
  selection_query: selectionQuery, selection: { ...binding, provenance, command: task.command },
  graph_rows: { plan: fullGraph.paths.length, control: controlGraph.paths.length },
  omitted_failures_without_relationship: controlCheck.unresolved_omitted_failures }, null, 2));
