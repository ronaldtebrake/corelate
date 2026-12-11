import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checksum } from '../src/config.js';

const site = fileURLToPath(new URL('../site/', import.meta.url));
const root = join(site, 'evidence/pr-2');
const self = fileURLToPath(import.meta.url);

// Original artifacts from GitHub Actions 48879367847 and 48879733015.
// The baseline digest lives in the pinned producer receipt.
const hashes = {
  'receipt.json': '7e2f92eff8467778f74f286cc4c235130a26ca12dd2c218831714a82d7d520dd',
  'plan.json': '365c1afe15267e65a7970ca3c2b0a96c4fb42b4094c60de39b691a56614e5e97',
  'comparison.json': 'a88de33b3f191ce7b48e9bdf8059614334be148663a36e9d577aa9da082c79f7',
  'rollback.patch': '4d739f13f8cf0f50cf286a15c32e4fad0f8540846ee605485977a089a3001c00',
};
function verified(dir, name) {
  const bytes = readFileSync(join(dir, name));
  assert.equal(checksum(bytes), hashes[name], 'Invalid evidence: ' + name);
  return bytes.toString('utf8');
}

async function queryCopy(dir, copy) {
  const { Database } = await import('@relate/relate');
  const receipt = JSON.parse(verified(dir, 'receipt.json'));
  const { base, archiveSha256 } = receipt;
  const plan = JSON.parse(verified(dir, 'plan.json'));
  const outcome = JSON.parse(verified(dir, 'comparison.json'));
  const query = readFileSync(join(dir, 'selection.cypher'), 'utf8');
  assert.equal(plan.query, query);
  assert.equal(plan.base, base);
  assert.equal(plan.archiveSha256, archiveSha256);
  const archive = join(dir, 'main.rl');
  const bytes = readFileSync(archive);
  assert.equal(checksum(bytes), archiveSha256);
  writeFileSync(copy, bytes, { mode:0o600, flag:'wx' });
  const db = Database.open(copy).connect();
  const parameters = { base };
  const inventory = db.query(`MATCH (t:RuntimeTest {base:$base})-[:OBSERVED_METHOD]->(:RuntimeMethod {base:$base})
    RETURN DISTINCT t.id AS id, t.line AS line, t.title AS title, t.path AS path ORDER BY line`, parameters).rows;
  assert.deepEqual(inventory.map(t => t.line), receipt.all);
  assert.equal(db.query('MATCH (n:ChangedMethod) RETURN count(n) AS total').single().total, 0);

  // The PR planner resolved this hunk against PHP reflection on the base.
  // Replay only that edit, then compare fresh query rows with the PR receipt.
  const patch = verified(dir, 'rollback.patch');
  const method = plan.method;
  const path = patch.match(/^--- a\/examples\/canvas-ci\/canvas\/(.+)$/m)[1];
  assert(patch.includes('public function ' + method.split('::')[1] + '('));
  const lines = patch.split('\n');
  const hunk = lines.findIndex(s => s.startsWith('@@ '));
  const removed = lines.findIndex(s => s.startsWith('-') && s.includes('unset('));
  assert(removed > hunk);
  const line = Number(lines[hunk].match(/^@@ -(\d+)/)[1]) +
    lines.slice(hunk + 1, removed).filter(s => !s.startsWith('+')).length;
  db.query(`MATCH (m:RuntimeMethod {base:$base, path:$path, name:$name})
    CREATE (:ChangedMethod {base:$base, path:$path, name:$name})-[:CHANGES_METHOD]->(m)`,
    { base, path, name: method });
  const { rows } = db.query(query, parameters);
  assert.deepEqual(rows, plan.rows);
  const selectedIds = rows.map(r => r.id);
  const skippedIds = inventory.filter(t => !selectedIds.includes(t.id)).map(t => t.id);
  const cases = inventory.map(t => ({ id:t.id, path:t.path,
    selector:{ file:t.path.split('/').at(-1), line:t.line, titlePath:[t.title] } }));
  function run(result, tests) {
    assert.deepEqual(result.lines, tests.map(t => t.line));
    const statuses = {};
    for (const t of tests) {
      assert.equal(result.cases[t.line].title, t.title);
      statuses[t.id] = result.cases[t.line].status;
    }
    return { durationMs:result.durationMs, statuses };
  }
  assert(outcome.verified && !outcome.missed.length);
  const selected = run(outcome.selected, inventory.filter(t => selectedIds.includes(t.id)));
  const full = run(outcome.full, inventory);
  const failedIds = inventory.filter(t => full.statuses[t.id] === 'failed').map(t => t.id);
  assert.equal(failedIds.length, 1);
  assert.equal(selected.statuses[failedIds[0]], 'failed');

  // Trace the failing test back through its recorded request to the removed line.
  const trace = `MATCH p = (t:RuntimeTest {id:$case,base:$base})-[:PRODUCED_COVERAGE]->(q:CoverageRequest)
  -[:OBSERVED_LINES]->(m:RuntimeMethod {base:$base,name:$method})<-[:CHANGES_METHOD]-(:ChangedMethod {base:$base})
WHERE $line IN q.lines RETURN p`;
  const args = { base, case:failedIds[0], method, line };
  const result = db.query(trace, args);
  assert.equal(result.rows.length, 1);
  const { nodes, relationships } = result.graph();
  const graph = {
    query:trace, parameters:args,
    nodes:nodes.map(({id, labels, properties}) => ({id, label:labels[0], properties})),
    edges:relationships.map(({id, startId, endId, type}) => ({id, from:startId, to:endId, type})),
  };
  const request = graph.nodes.find(n => n.label === 'CoverageRequest').properties;
  assert.equal(checksum(readFileSync(archive)), archiveSha256);
  return {
    mode:'live', baseline:{commit:base, artifact:'main.rl', rawSha256:archiveSha256},
    diff:{path, method, line, patch}, query, parameters, rows, cases, selectedIds, skippedIds, failedIds,
    graph, request, comparison:{runs:{selected, full}, merge:plan.merge},
    receipt:{nativeQueryRan:true, immutableBaselineUnchanged:true, recapture:false, rawSha256:archiveSha256},
  };
}

export function replayDrupalEditor(dir = root) {
  // Exit the native writer before removing the scratch copy.
  const tmp = mkdtempSync(join(tmpdir(), 'corelate-pr2-'));
  try {
    return JSON.parse(execFileSync(process.execPath, [self, 'query', dir, join(tmp,'pr.rl')],
      { encoding:'utf8', stdio:'pipe', timeout:15000 }));
  } catch {
    return {mode:'full', runCount:8, skippedIds:[], receipt:{nativeQueryRan:false}};
  } finally {
    rmSync(tmp, {recursive:true, force:true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, dir, file] = process.argv.slice(2);
  if (action === 'query') {
    console.log(JSON.stringify(await queryCopy(dir, file)));
  } else if (action === 'snapshot') {
    const replay = replayDrupalEditor();
    assert.equal(replay.mode, 'live', 'Cannot export an unverified result');
    const json = JSON.stringify({ ...replay, mode:'recorded' }, null, 2);
    const captions = readFileSync(join(site,'media/corelate-drupal-pr.vtt'), 'utf8');
    writeFileSync(join(root,'replay.json'), json + '\n');
    writeFileSync(join(site,'drupal-editor-data.js'),
      'window.drupalEditorReplay = ' + json + ';\nwindow.drupalEditorCaptions = ' + JSON.stringify(captions) + ';\n');
  } else throw new Error('Use snapshot to regenerate the offline replay.');
}
