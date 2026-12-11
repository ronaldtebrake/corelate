// The only application input in this experiment is a copy of the upstream hook.
// Run from the trusted CoRelate checkout. Never use PR results to construct the plan.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from '@relate/relate';
import { checksum } from '../../src/config.js';

const [action, dir, site, subject] = process.argv.slice(2);
const { BASE: base, MERGE: merge, PRODUCER_URL: producerUrl } = process.env;
const path = 'src/Hook/ReduxIntegratedFieldWidgetsHooks.php';
const hook = 'examples/canvas-ci/canvas/' + path;
const spec = 'tests/src/Playwright/componentOperations.spec.ts';
const upstream = join(site, 'web/modules/contrib/canvas');
const archive = join(dir, 'archive');
const graph = join(archive, 'main.rl');
const query = readFileSync(new URL('selection.cypher', import.meta.url), 'utf8');
const read = file => readFileSync(file, 'utf8');
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const sorted = ns => [...new Set(ns)].sort((a, b) => a - b);
const json = file => JSON.parse(read(file));
const source = read(hook);
const manifest = {
  base, source: checksum(source), spec: checksum(readFileSync(join(upstream, spec))),
};

// Derive the inventory independently of the test results. This pinned spec uses
// eight plain test() declarations, each with a distinct line selector.
const all = read(join(upstream, spec)).split('\n').flatMap((s, i) => /^  test\('/.test(s) ? [i + 1] : []);
function verifyInputs() {
  assert.match(base, /^[a-f0-9]{40}$/);
  assert.equal(manifest.spec, '2b68181bf0f75949ef8f93f48b17d0956f5e5a7341434b22b37b23bd8335589c');
  assert.equal(all.length, 8);
  assert.equal(checksum(readFileSync(join(upstream, path))), manifest.source, 'Expected pristine upstream hook before applying PR');
}

// Reflection uses only the baseline's installed class. Restrict changes to
// existing method bodies. Added declarations or unrecognized diffs require full CI.
function methods() {
  const script = `
    require $argv[1];
    require $argv[2];
    $class = new ReflectionClass('Drupal\\canvas\\Hook\\ReduxIntegratedFieldWidgetsHooks');
    foreach ($class->getMethods() as $m) {
      $ranges[] = ['start'=>$m->getStartLine(), 'end'=>$m->getEndLine(),
                   'name'=>$class->getName().'::'.$m->getName()];
    }
    echo json_encode($ranges);`;
  return JSON.parse(execFileSync('php', ['-r', script, join(site, 'vendor/autoload.php'), hook]));
}

function capture() {
  verifyInputs();
  const report = json(join(dir, 'results.json'));
  assert.equal(report.errors.length, 0);
  const specs = report.suites.flatMap(s => s.suites.flatMap(s => s.specs));
  assert.equal(specs.length, all.length);
  assert.deepEqual(sorted(specs.map(s => s.line)), all);
  const coverage = read(join(dir, 'coverage.ndjson')).trim().split('\n').map(s => JSON.parse(s));
  assert.deepEqual(sorted(coverage.map(r => r.line)), all);
  const db = Database.open(graph).connect();
  const ranges = methods();
  db.begin();
  for (const { name } of ranges) {
    db.query('CREATE (:RuntimeMethod {base:$base, path:$path, name:$name})', { base, path, name });
  }
  for (const s of specs) {
    assert.equal(s.tests.length, 1);
    assert.deepEqual(s.tests[0].results.map(r => r.status), ['passed']);
    const test = { base, id: s.id, path: spec, title: s.title, line: s.line };
    db.query('CREATE (:RuntimeTest {base:$base, id:$id, path:$path, title:$title, line:$line})', test);
    const observed = new Set();
    for (const r of coverage.filter(r => r.line === s.line && r.lines.length)) {
      const hits = ranges.filter(m => r.lines.some(n => m.start <= n && n <= m.end));
      if (!hits.length) continue;
      for (const hit of hits) observed.add(hit.name);
      db.query(`MATCH (t:RuntimeTest {id:$id})
        CREATE (t)-[:PRODUCED_COVERAGE]->(q:CoverageRequest {httpMethod:$verb, path:$url, status:$status, lines:$lines})
        WITH q MATCH (m:RuntimeMethod) WHERE m.name IN $names
        CREATE (q)-[:OBSERVED_LINES]->(m)`,
        { id:s.id, verb:r.method, url:r.path, status:r.status, lines:r.lines, names:hits.map(m => m.name) });
    }
    assert(observed.size > 0, 'No method coverage for ' + s.title);
    db.query(`MATCH (t:RuntimeTest {id:$id}), (m:RuntimeMethod) WHERE m.name IN $names
      CREATE (t)-[:OBSERVED_METHOD]->(m)`, { id:s.id, names:[...observed] });
  }
  db.commit();
  console.log('Captured', all.length, 'passing tests at', base);
}

function plan() {
  verifyInputs();
  const archiveSha256 = checksum(readFileSync(graph));
  assert.deepEqual(json(join(archive, 'receipt.json')), { ...manifest, archiveSha256, all });
  const git = (...args) => execFileSync('git', ['-C', subject, ...args], {encoding:'utf8'}).trim();
  assert.equal(git('rev-parse', 'HEAD'), merge);
  assert.equal(git('rev-parse', 'HEAD^1'), base);
  assert.equal(git('diff', '--name-only', base, merge), hook, 'Change outside the measured PHP file');
  const diff = git('diff', '--unified=0', base, merge, '--', hook);
  const hunks = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)];
  assert.equal(hunks.length, 1, 'Expected a single changed range');
  const start = Number(hunks[0][1]), count = Number(hunks[0][2] ?? 1);
  const match = methods().find(m => m.start < start && start + count <= m.end);
  assert(match && count > 0, 'Change is not inside one existing method');
  const method = match.name;
  const copy = join(dir, 'pr.rl');
  copyFileSync(graph, copy);
  const db = Database.open(copy).connect();
  const cases = db.query(`MATCH (t:RuntimeTest {base:$base})-[:OBSERVED_METHOD]->(:RuntimeMethod {base:$base})
    RETURN DISTINCT t.id AS id, t.line AS line, t.title AS title`, { base }).rows;
  assert.equal(cases.length, all.length);
  assert.deepEqual(sorted(cases.map(t => t.line)), all);
  assert.equal(db.query('MATCH (n:ChangedMethod) RETURN count(n) AS total').single().total, 0);
  db.query(`MATCH (m:RuntimeMethod {base:$base, path:$path, name:$name})
    CREATE (:ChangedMethod {base:$base, path:$path, name:$name})-[:CHANGES_METHOD]->(m)`,
    { base, path, name:method });
  const { rows } = db.query(query, { base });
  const selected = sorted(rows.map(row => cases.find(t => t.id === row.id).line));
  assert(selected.length && selected.length < all.length, 'No narrowing supported by the graph');
  const witness = db.query(`MATCH (t:RuntimeTest)-[:PRODUCED_COVERAGE]->(q:CoverageRequest)
    -[:OBSERVED_LINES]->(m:RuntimeMethod)<-[:CHANGES_METHOD]-(:ChangedMethod)
    RETURN DISTINCT t.line AS line, q.httpMethod AS verb, q.path AS path, q.lines AS lines`).rows;
  assert.deepEqual(sorted(witness.map(w => w.line)), selected);
  assert.equal(archiveSha256, checksum(readFileSync(graph)));
  return { mode:'selected', base, merge, producerUrl, method, query, selected, all, cases, archiveSha256, rows, witness };
}

mkdirSync(archive, {recursive:true});
if (action === 'capture') capture();
else if (action === 'seal') {
  // Relate closes the native writer when the capture process exits.
  save(join(archive, 'receipt.json'), { ...manifest, archiveSha256:checksum(readFileSync(graph)), all });
} else if (action === 'plan') {
  let decision;
  try { decision = plan(); }
  catch (error) {
    console.error(error);
    decision = {mode:'full', reason:'Could not prove safe narrowing for this baseline and diff.', base, merge, all, selected:all};
  }
  console.log(decision.mode, decision.selected);
  save(join(dir, 'plan.json'), decision);
} else throw new Error('Expected capture, seal or plan.');
