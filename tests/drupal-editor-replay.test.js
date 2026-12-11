import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { replayDrupalEditor } from '../examples/replay-drupal-editor.mjs';

const site = new URL('../site/', import.meta.url);
const evidence = new URL('evidence/pr-2/', site);
const read = file => readFileSync(new URL(file, evidence));

test('PR #2 replays the original graph and matches the independent full run', () => {
  const before = read('main.rl');
  const live = replayDrupalEditor();
  assert.equal(live.mode, 'live');
  assert.equal(live.receipt.nativeQueryRan, true);
  assert.equal(live.receipt.recapture, false);
  assert.deepEqual(read('main.rl'), before);
  const lines = ids => live.cases.filter(c => ids.includes(c.id)).map(c => c.selector.line);
  assert.deepEqual(lines(live.selectedIds), [94, 166, 196, 322, 347]);
  assert.deepEqual(lines(live.skippedIds), [52, 251, 264]);
  assert.deepEqual(lines(live.failedIds), [166]);
  const {selected, full} = live.comparison.runs;
  assert.deepEqual(Object.keys(selected.statuses).sort(), live.selectedIds);
  for (const id of live.selectedIds) assert.equal(selected.statuses[id], full.statuses[id]);
  for (const id of live.skippedIds) assert.equal(full.statuses[id], 'passed');
  assert.equal(live.graph.parameters.case, live.failedIds[0]);
  assert.equal(live.request.httpMethod, 'PATCH');
  assert.equal(live.request.status, 200);
  assert.equal(live.diff.line, 158);
  assert(live.request.lines.includes(live.diff.line));
  assert.deepEqual(live.graph.edges.map(e => e.type), ['PRODUCED_COVERAGE', 'OBSERVED_LINES', 'CHANGES_METHOD']);

  const saved = JSON.parse(read('replay.json'));
  assert.deepEqual(saved, { ...live, mode:'recorded' });
  const window = {};
  runInNewContext(readFileSync(new URL('drupal-editor-data.js', site), 'utf8'), {window});
  assert.equal(JSON.stringify(window.drupalEditorReplay), JSON.stringify(saved));
  assert.equal(window.drupalEditorCaptions, readFileSync(new URL('media/corelate-drupal-pr.vtt', site), 'utf8'));
});

test('missing, corrupt or substituted PR evidence requires all eight cases', t => {
  const dir = mkdtempSync(join(tmpdir(), 'corelate-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  function expectFull() {
    const plan = replayDrupalEditor(dir);
    assert.equal(plan.mode, 'full');
    assert.equal(plan.runCount, 8);
    assert.deepEqual(plan.skippedIds, []);
  }
  expectFull();
  cpSync(evidence, dir, {recursive:true});
  for (const file of ['main.rl','selection.cypher','comparison.json','receipt.json','plan.json','rollback.patch']) {
    writeFileSync(join(dir,file), 'changed');
    expectFull();
    writeFileSync(join(dir,file), read(file));
  }
});

test('the README uses the demo install steps, actual PR query and recorded timings', () => {
  const readme = readFileSync(new URL('../README.md', site), 'utf8');
  const page = readFileSync(new URL('index.html', site), 'utf8');
  const commands = page.match(/<code id="run-commands">([^<]+)<\/code>/);
  assert.ok(commands && readme.includes(commands[1]), 'Check the setup commands on Pages and in the README');
  assert.ok(readme.includes(read('selection.cypher').toString().trim()), 'Update the README query');
  const { selected, full } = JSON.parse(read('comparison.json'));
  for (const run of [selected, full]) {
    const time = (run.durationMs / 1000).toFixed(1);
    assert.ok(readme.includes(`| ${run.lines.length} | ${time} s |`), 'Check README results against comparison.json');
  }
});
