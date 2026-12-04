import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { demoConfig, fixture } from '../examples/demo.js';
import { checksum, digest } from '../src/config.js';
import { git, inventory } from '../src/inventory.js';
import { key, plan, readJSON, verify, writeJSON } from '../src/planner.js';
import { Store } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const changedFile = 'authorization/access.js';
const mediaTest = 'media/unchanged.test.js';
const exportTest = 'export/unchanged.test.js';

function item(file, filePath, kind = 'FileChanged') {
  return { path: file, package: '//', task: '//#test', reason: { __typename: kind, filePath } };
}

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-turbo-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const repo = path.join(directory, 'repo');
  const base = inventory(repo, fixture(repo));
  fs.writeFileSync(path.join(repo, changedFile), '// this file changed\n');
  git(repo, 'add', '--', changedFile);
  git(repo, 'commit', '-qm', 'change authorization');
  const head = inventory(repo, 'HEAD');
  const config = structuredClone(demoConfig);
  delete config.components.media.depends_on;
  config.tasks['media-behavior'].inputs = ['media/*.test.js'];
  config.tasks['media-peer'] = { command: 'node --test media', components: ['media'], complete: true, job: 'media' };
  config.tasks['access-policy'] = { command: 'node --test authorization', components: ['authorization'], complete: true };
  const revision = ({ commit, tree }) => ({ commit, tree });
  const envelope = items => {
    const selection = { affectedTests: { items, length: items.length }, uncoveredTasks: { items: [], length: 0 } };
    return { schema_version: 1, tool: 'turbo', tool_version: '2.11.13', base: revision(base), head: revision(head),
      selection, selection_digest: digest(selection) };
  };
  const run = (name, turboTrace) => plan({ repo, base: base.commit, head: head.commit, config,
    output: path.join(directory, name), ...(turboTrace === undefined ? {} : { turboTrace }) });
  return { directory, repo, base, head, config, envelope, run };
}

test('a pinned Turbo witness adds a run reason, retains job peers and remains inspectable', t => {
  const f = setup(t);
  const control = f.run('control');
  assert.equal(control.tasks['media-behavior'].decision, 'would_skip');
  assert.equal(control.tasks['media-peer'].decision, 'would_skip');

  const envelope = f.envelope([item(mediaTest, changedFile)]);
  const traceFile = path.join(f.directory, 'trace.json');
  const configFile = path.join(f.directory, 'config.json');
  const output = path.join(f.directory, 'snapshot');
  writeJSON(traceFile, envelope);
  writeJSON(configFile, f.config);
  const result = JSON.parse(execFileSync(process.execPath, [cli, 'plan', '--repo', f.repo, '--base', f.base.commit,
    '--head', f.head.commit, '--config', configFile, '--turbo-trace', traceFile, '--output', output], { encoding: 'utf8' }));

  const task = result.tasks['media-behavior'];
  assert.equal(task.decision, 'run');
  assert.equal(task.reasons.some(reason => reason.kind === 'omission'), false);
  const reason = task.reasons.find(reason => reason.kind === 'turbo_trace');
  assert.equal(reason?.revision, 'head');
  const source = key('head', 'file', mediaTest);
  const target = key('head', 'file', changedFile);
  assert.ok(reason.path.some(edge => edge.source === source && edge.target === target));
  assert.equal(result.tasks['media-peer'].decision, 'run');
  assert.ok(result.tasks['media-peer'].reasons.some(reason => reason.kind === 'execution'));
  assert.deepEqual(result.tasks['access-policy'], control.tasks['access-policy']);
  assert.deepEqual(result.tasks['report-export'], control.tasks['report-export']);
  assert.equal(result.full_ci_required, true);

  const traceEdges = readJSON(path.join(output, 'graph.json')).edges.filter(edge => edge.type === 'TURBO_AFFECTED_BY');
  assert.equal(traceEdges.length, 1);
  assert.equal(traceEdges[0].source, source);
  assert.equal(traceEdges[0].target, target);
  const store = new Store(path.join(output, 'graph.rl'), true);
  const query = 'MATCH (:Fact {key:$source})-[r:TURBO_AFFECTED_BY]->(:Fact {key:$target}) RETURN r.evidence AS evidence';
  assert.equal(store.conn.query(query, { source, target }).single().evidence, traceEdges[0].evidence);
  const saved = path.join(output, 'turbo-trace.json');
  assert.deepEqual(readJSON(saved), envelope);
  assert.equal(verify(output).files['turbo-trace.json'], checksum(fs.readFileSync(saved)));
  fs.appendFileSync(saved, ' ');
  assert.throws(() => verify(output), /checksum/);
});

test('stale trace identity or altered selection cannot publish a plan', t => {
  const f = setup(t);
  const evidence = f.envelope([item(mediaTest, changedFile)]);
  const invalid = {
    'stale-base': { ...evidence, base: { ...evidence.base, tree: evidence.head.tree } },
    'stale-head': { ...evidence, head: { ...evidence.head, commit: evidence.base.commit } },
    'altered-selection': { ...evidence, selection: { ...evidence.selection, affectedTests: { items: [], length: 0 } } },
  };
  for (const [name, envelope] of Object.entries(invalid)) {
    assert.throws(() => f.run(name, envelope), /turbo|revision|digest/i);
    assert.equal(fs.existsSync(path.join(f.directory, name)), false);
  }
});

test('ungrounded and unbound Turbo rows cannot supply a task reason or remove existing retention', t => {
  const f = setup(t);
  const trace = f.envelope([
    item(mediaTest, changedFile, 'UnknownTest'),
    item(mediaTest, exportTest),
    item('media/missing.test.js', changedFile),
    item(exportTest, changedFile),
  ]);
  const control = f.run('control');
  const withTrace = f.run('ignored', trace);
  assert.deepEqual(withTrace.tasks, control.tasks);

  f.config.inventory_complete = false;
  const incomplete = f.run('incomplete', f.envelope([...trace.selection.affectedTests.items, item(mediaTest, changedFile)]));
  assert.ok(Object.values(incomplete.tasks).every(task => task.decision === 'run' &&
    task.reasons.some(reason => reason.kind === 'fallback')));
  assert.ok(incomplete.tasks['media-behavior'].reasons.some(reason => reason.kind === 'turbo_trace'));
  assert.equal(incomplete.full_ci_required, true);
});
