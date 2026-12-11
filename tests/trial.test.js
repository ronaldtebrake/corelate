import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture } from './fixtures.js';
import { git, inventory } from '../src/inventory.js';
import { checksum } from '../src/config.js';
import { trial } from '../src/trial.js';
import { writeJSON, publish, verify } from '../src/planner.js';

function setup(t, { source = 'authorization/access.js', updated = 'changed special_anchor', historicalTest = 'export/unchanged.test.js', files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-trial-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'); fixture(repo);
  fs.writeFileSync(path.join(repo, 'media/unchanged.test.js'), 'special_anchor');
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(repo, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'test history');
  const base = git(repo, 'rev-parse', 'HEAD').toString().trim();
  const staging = path.join(dir, 'history-staging'); fs.mkdirSync(staging);
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import {Database} from '@relate/relate';
    const db=Database.open(process.argv[1]);const c=db.connect();
    const params = {source:'/history/' + process.argv[3],test:'/history/' + process.argv[4]};
    c.query('CREATE (:File {path:$source})-[:CO_CHANGED {count:1}]->(:File {path:$test})', params);
    c.query('MATCH (a:File),(b:File) WHERE a.path=$source AND b.path=$test CREATE (c:Commit {sha:$sha,subject:"fixture history",files_changed:2})-[:TOUCHED]->(a), (c)-[:TOUCHED]->(b)',{...params,sha:process.argv[2]});
    db.checkpoint();
  `, path.join(staging, 'history.rl'), base, source, historicalTest]);
  writeJSON(path.join(staging, 'receipt.json'), { commit: base, commits: 1, max_changeset: 50, command: ['relate', 'run', 'git-to-graph', '/history'] });
  writeJSON(path.join(staging, 'evidence.json'), {});
  fs.writeFileSync(path.join(staging, 'report.html'), 'Synthetic native-schema fixture');
  const history = path.join(dir, 'history'); publish(staging, history, 'git-enrichment');
  fs.writeFileSync(path.join(repo, source), updated);
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'PR change');
  const jobs = [
    { id: 'direct', inputs: ['authorization/access.js'], binding_complete: true },
    { id: 'lexical', inputs: ['media/unchanged.test.js'], binding_complete: true },
    { id: 'historical', inputs: ['export/unchanged.test.js'], binding_complete: true },
    { id: 'unknown', inputs: [], binding_complete: false }
  ];
  return { dir, repo, base, head: 'HEAD', jobs, anchors: ['special_anchor'], history, output: path.join(dir, 'result') };
}
test('trial joins native history and full text; preserves uncertainty and reports ablation', t => {
  const input = setup(t), result = trial(input);
  assert.equal(result.full_ci_required, true);
  assert.equal(result.selection_authority, false);
  assert.equal(result.counts.changed_test_baseline, 2);
  assert.equal(result.counts.added_by_enrichment, 2);
  assert.equal(result.counts.unique_git_additions_over_text, 1);
  assert.equal(result.decisions.find(j => j.id === 'historical').reasons.historical[0].commits[0].sha, input.base);
  assert.equal(result.decisions.find(j => j.id === 'lexical').reasons.lexical[0].lines[0].line, 1);
  verify(input.output);
  const report = fs.readFileSync(path.join(input.output, 'report.html'), 'utf8');
  fs.writeFileSync(path.join(input.dir, 'report.js'), report.match(/<\/script><script>([\s\S]*)<\/script>/)[1]);
  execFileSync(process.execPath, ['--check', path.join(input.dir, 'report.js')]);
});
test('trial proposes omissions explicitly without claiming safe independence', t => {
  const input = setup(t);
  input.jobs = [{ id: 'unrelated', inputs: ['media/unchanged.test.js'], binding_complete: true }];
  input.anchors = ['absent_word'];
  const result = trial(input);
  assert.equal(result.counts.proposed_omitted, 1);
  assert.equal(result.decisions[0].omission_validated, false);
  assert.match(result.decisions[0].reasons.omission, /Impact remains unknown/);
});
test('trial rejects history from the PR head and duplicate jobs', t => {
  const input = setup(t);
  assert.throws(() => trial({ ...input, base: 'HEAD' }), /prevent PR evidence leakage/);
  assert.throws(() => trial({ ...input, jobs: [...input.jobs, input.jobs[0]] }), /unique/);
  assert.equal(fs.existsSync(input.output), false);
});
test('missing job input remains retained even with a declared complete binding', t => {
  const input = setup(t);
  input.jobs = [{ id: 'missing', inputs: ['not-present.feature'], binding_complete: true }];
  const result = trial(input);
  assert.equal(result.counts.proposed_omitted, 0);
  assert.ok(result.decisions[0].reasons.retain.includes('input was not indexed'));
});
test('literal supplement retains compound identifier matches missed by full-text tokenization', t => {
  const input = setup(t);
  fs.writeFileSync(path.join(input.repo, 'media/unchanged.test.js'), 'prefixspecial_anchorSuffix');
  git(input.repo, 'add', '.'); git(input.repo, 'commit', '-qm', 'compound identifier');
  const result = trial(input);
  const lexical = result.decisions.find(j => j.id === 'lexical').reasons.lexical;
  assert.ok(lexical.length > 0);
  assert.equal(result.search_audit[0].literal_files, 2);
});

test('a root Composer change selects Drupal custom module references while lockfile history stays contextual', t => {
  const lock = 'composer.lock';
  const manifest = 'web/modules/custom/export_ui/composer.json';
  const descriptor = 'web/modules/custom/export_ui/export_ui.info.yml';
  const related = 'tests/features/export-settings.feature';
  const unrelated = 'tests/features/other.feature';
  const locked = reference => JSON.stringify({ packages: [
    { name: 'upstream/exporter', version: '1.0.0', source: { reference } },
    { name: 'upstream/other', version: '2.0.0' }
  ] }, null, 2);
  const input = setup(t, { source: lock, updated: locked('after'), historicalTest: unrelated, files: {
    [lock]: locked('before'),
    [manifest]: '{\n  "require": {\n    "upstream/exporter": "^1.0"\n  }\n}\n',
    [descriptor]: 'type: module\n',
    'web/modules/contrib/export_ui_other/composer.json': '{"require":{"upstream/exporter":"^1.0"}}',
    'web/modules/contrib/export_ui_other/export_ui_other.info.yml': 'type: module\n',
    [related]: 'Feature: Export settings\n  Given I enable the module "export_ui"\n',
    [unrelated]: 'Feature: Other\n  # Given I enable the module "export_ui"\n  Given I enable the module "export_ui_other"\n'
  } });
  const jobs = [related, unrelated].map(file => ({ id: file, inputs: [file], binding_complete: true }));
  const result = trial({ ...input, jobs, anchors: [] });
  assert.deepEqual(result.composer.packages.map(pkg => pkg.name), ['upstream/exporter']);
  assert.deepEqual(result.composer.requirements.map(module => module.manifest), [manifest]);
  const [selected, omitted] = result.decisions;
  assert.equal(selected.decision, 'prioritize');
  assert.deepEqual(selected.reasons.packageMatches[0].lines, [{ line: 2, text: 'Given I enable the module "export_ui"' }]);
  assert.equal(selected.reasons.packageMatches[0].manifest, manifest);
  assert.equal(selected.reasons.packageMatches[0].manifestLine, 3);
  assert.equal(selected.reasons.packageMatches[0].afterReference, 'after');
  assert.equal(omitted.decision, 'propose_omit');
  assert.equal(omitted.reasons.lockfileHistory[0].seed, lock);
  assert.equal(omitted.reasons.historical.length, 0);
});

test('a nested lockfile is only treated as the project lock when supplied explicitly', t => {
  const lock = 'tools/composer.lock';
  const input = setup(t, { source: lock, updated: '{"packages":[],"packages-dev":[]}', files: {
    'composer.lock': '{"packages":[]}',
    [lock]: '{"packages":[]}'
  } });
  assert.equal(trial(input).composer, null);
  const composer = { lock, packages: [], requirements: [] };
  const explicit = trial({ ...input, composer, output: input.output + '-explicit' });
  assert.deepEqual(explicit.composer, composer);
  assert.deepEqual(explicit.decisions.find(job => job.id === 'historical').reasons.lockfileHistory.map(hit => hit.seed), [lock]);
});

test('source-checked paths can resolve JavaScript test inputs to a changed file', t => {
  const helper = 'media/helper.js';
  const target = 'media/access.test.js';
  const different = 'export/access.test.js';
  const literal = 'from "./helper.js"';
  const input = setup(t, { files: {
    [helper]: 'export { canAccess } from "../authorization/access.js";\n',
    [target]: 'import { canAccess } from "./helper.js";\n',
    [different]: 'import { canAccess } from "./helper.js";\n'
  } });
  const head = inventory(input.repo, input.head).commit;
  const steps = [{ name: 'Helper uses authorization', file: helper, line: 1, text: 'from "../authorization/access.js"' }];
  const dependencies = { version: 1, head, paths: [{
    id: 'authorization', seed: { file: 'authorization/access.js' }, steps, literals: [literal], target
  }] };
  const jobs = [target, different].map(file => ({ id: file, inputs: [file], binding_complete: true }));
  const result = trial({ ...input, jobs, anchors: [], dependencies });
  const [selected, omitted] = result.decisions;
  assert.equal(selected.decision, 'prioritize');
  assert.deepEqual(selected.reasons.dependencyMatches[0].steps, steps);
  assert.equal(omitted.decision, 'propose_omit');
  steps[0].line = 2;
  assert.throws(() => trial({ ...input, output: input.output + '-mismatch', jobs, anchors: [], dependencies }), /does not match media\/helper.js line 2/);
});

test('normalized Playwright requests match only the changed Drupal route and method', t => {
  const routeFile = 'web/modules/custom/article_preview/article_preview.routing.yml';
  const controller = 'web/modules/custom/article_preview/src/Controller/PreviewController.php';
  const handler = "_controller: '\\Drupal\\article_preview\\Controller\\PreviewController::view'";
  const spec = 'tests/article-preview.spec.ts';
  const source = "test('Preview article', async ({ page }) => { await page.goto('/node/3/preview'); });\n";
  const preview = title => `<?php
namespace Drupal\\article_preview\\Controller;
class PreviewController {
  public function view() { return ['#markup' => '${title}']; }
}
`;
  const input = setup(t, { source: controller, updated: preview('Updated preview'), files: {
    [controller]: preview('Article preview'),
    [routeFile]: "article_preview.view:\n  path: '/node/{node}/preview'\n  defaults:\n    " + handler + "\n",
    [spec]: source
  } });
  const head = inventory(input.repo, input.head).commit;
  const dependencies = { version: 1, head, paths: [{
    id: 'article-preview',
    seed: { file: controller },
    steps: [{ name: 'Preview controller', file: routeFile, line: 4, text: handler }],
    literals: [],
    route: { step: 0, line: 2, path: '/node/{node}/preview', method: 'GET' }
  }] };
  const unrelated = [
    { method: 'GET', path: '/node/3/edit', status: 200 },
    { method: 'GET', path: '/node/3/preview/extra', status: 200 },
    { method: 'POST', path: '/node/3/preview', status: 200 }
  ];
  const matched = { method: 'GET', path: '/node/3/preview', status: 200 };
  const playwright = {
    test: { file: spec, line: 1, title: 'Preview article', project: 'chromium', temporary: false, sha256: checksum(source) },
    archive_sha256: checksum('preview trace'),
    requests: [...unrelated, matched]
  };
  const result = trial({ ...input, dependencies, playwright });
  assert.equal(result.playwright.decision, 'prioritize');
  assert.deepEqual(result.playwright.test, playwright.test);
  assert.equal(result.playwright.trace_sha256, playwright.archive_sha256);
  assert.equal(result.playwright.requests_considered, 4);
  assert.deepEqual(result.playwright.evidence, [{
    id: 'article-preview', request: matched, route: { file: routeFile, ...dependencies.paths[0].route }
  }]);
  verify(input.output);

  const control = trial({ ...input, output: input.output + '-control', dependencies,
    playwright: { ...playwright, archive_sha256: checksum('unrelated trace'), requests: unrelated } });
  assert.equal(control.playwright.decision, 'no_signal');
  assert.deepEqual(control.playwright.evidence, []);
});

test('pinned base observations select only existing tests with a matching generated route and method', t => {
  const sourceFile = 'routes.js';
  const matching = 'modules/cases/relevant.feature';
  const unrelated = 'modules/cases/unrelated.spec.js';
  const input = setup(t, { files: {
    [sourceFile]: "register('resource_read');\n",
    [matching]: 'Feature: A resource\n  Scenario: Read a resource\n',
    [unrelated]: "test('submit a resource', async () => {});\n"
  } });
  input.jobs = [{ id: 'behat', inputs: [matching], binding_complete: true }];
  input.anchors = [];
  fs.appendFileSync(path.join(input.repo, sourceFile), '// implementation update\n');
  git(input.repo, 'add', '.');
  git(input.repo, 'commit', '-qm', 'Keep the registered route while changing implementation');
  const head = inventory(input.repo, input.head);
  const base = inventory(input.repo, input.base);
  const route = '/api/resource/{id}';
  const dependencies = { version: 1, head: head.commit, paths: [{
    id: 'resource-read', seed: { file: 'authorization/access.js' },
    steps: [{ name: 'Resource operation', file: sourceFile, line: 1, text: 'resource_read' }], literals: [],
    route: { kind: 'generated', step: 0, line: 1, base_line: 1, path: route, method: 'GET', operation: 'resource_read' }
  }] };
  const artifact = 'requests.jsonl';
  const trace = 'sample runner artifact';
  fs.writeFileSync(path.join(input.dir, artifact), trace);
  const catalog = 'openapi.json';
  const catalogContent = JSON.stringify({ openapi: '3.1.0', paths: { [route]: { get: { operationId: 'resource_read' } } } });
  fs.writeFileSync(path.join(input.dir, catalog), catalogContent);
  const observed = (runner, file, line, method) => ({ runner, file, line, blob: base.files[file].blob, artifact,
    artifact_sha256: checksum(trace), observations: [{ method, path: '/api/resource/23', status: 200 }] });
  const receiptFile = path.join(input.dir, 'base-traces.json');
  const receipt = { version: 1, revision: base.commit, collector: 'test-fixture', environment: 'fixture',
    route_catalog: { artifact: catalog, artifact_sha256: checksum(catalogContent) },
    tests: [observed('behat', matching, 2, 'GET'), observed('playwright', unrelated, 1, 'POST')] };
  writeJSON(receiptFile, receipt);
  const result = trial({ ...input, dependencies, baseTraces: receiptFile });
  assert.deepEqual(result.base_runtime.tests.map(test => test.decision), ['prioritize', 'no_signal']);
  assert.equal(result.base_runtime.tests[0].evidence[0].route.operation, 'resource_read');
  assert.equal(result.decisions[0].decision, 'prioritize');
  assert.equal(result.counts.base_trace_jobs, 1);
  verify(input.output);

  const control = trial({ ...input, output: input.output + '-without', dependencies });
  assert.equal(control.decisions[0].decision, 'propose_omit');
  writeJSON(receiptFile, { ...receipt, revision: head.commit });
  assert.throws(() => trial({ ...input, output: input.output + '-wrong-revision', dependencies, baseTraces: receiptFile }), /exact comparison base/);
  writeJSON(receiptFile, receipt);
  fs.writeFileSync(path.join(input.dir, artifact), 'changed');
  assert.throws(() => trial({ ...input, output: input.output + '-wrong-digest', dependencies, baseTraces: receiptFile }), /digest mismatch/);
});

test('base line coverage connects a changed file to its exact traced case', t => {
  const cases = 'tests/AuthorizationTest.php';
  const input = setup(t, { files: { [cases]: 'public function testAuthorization() {}\npublic function testOther() {}\n' } });
  const base = inventory(input.repo, input.base);
  const artifact = 'clover.xml';
  const trace = 'sample native coverage report';
  fs.writeFileSync(path.join(input.dir, artifact), trace);
  const receiptFile = path.join(input.dir, 'base-coverage.json');
  const entry = (line, file) => ({ runner: 'phpunit', file: cases, line, blob: base.files[cases].blob,
    artifact, artifact_sha256: checksum(trace), observations: [], coverage: [{ file, lines: [1] }] });
  const receipt = { version: 1, revision: base.commit, collector: 'native coverage', environment: 'test fixture',
    tests: [entry(1, 'authorization/access.js'), entry(2, cases)] };
  writeJSON(receiptFile, receipt);
  const jobsFile = path.join(input.dir, 'jobs.json');
  const anchorsFile = path.join(input.dir, 'anchors.json');
  writeJSON(jobsFile, [
    { id: 'phpunit', runner: 'phpunit', inputs: [cases], binding_complete: true },
    { id: 'playwright', runner: 'playwright', inputs: [cases], binding_complete: true },
    { id: 'unlabelled', inputs: [cases], binding_complete: true }
  ]);
  writeJSON(anchorsFile, []);
  const result = JSON.parse(execFileSync(process.execPath, ['src/cli.js', 'trial', '--repo', input.repo,
    '--base', input.base, '--head', input.head, '--history', input.history, '--output', input.output,
    '--jobs', jobsFile, '--anchors', anchorsFile, '--base-traces', receiptFile], { encoding: 'utf8' }));
  assert.deepEqual(result.base_runtime.tests.map(test => test.decision), ['prioritize', 'no_signal']);
  assert.deepEqual(result.base_runtime.tests[0].evidence, [{ coverage: { file: 'authorization/access.js', lines: [1] } }]);
  assert.deepEqual(result.base_runtime.tests[0].jobs, ['phpunit', 'unlabelled']);
  assert.deepEqual(result.decisions.map(job => [job.id, job.decision]), [
    ['phpunit', 'prioritize'], ['playwright', 'propose_omit'], ['unlabelled', 'prioritize']
  ]);
  verify(input.output);

  receipt.tests[0].coverage[0].lines = [100];
  writeJSON(receiptFile, receipt);
  assert.throws(() => trial({ ...input, anchors: [], output: input.output + '-invalid', baseTraces: receiptFile }), /invalid executed line/);
});

test('an installed route declaration can support a verified base trace only', t => {
  const file = 'tests/confirm.feature';
  const input = setup(t, { files: { [file]: 'Feature: Confirmation\nScenario: Confirm\n' } });
  const base = inventory(input.repo, input.base);
  const head = inventory(input.repo, input.head);
  const artifact = 'requests.jsonl';
  const routeSource = { path: 'installed-routes.yml', sha256: checksum("confirm:\n  path: '/confirm/{id}'\n") };
  const request = { method: 'GET', path: '/confirm/42', status: 200 };
  fs.writeFileSync(path.join(input.dir, artifact), 'native request log');
  fs.writeFileSync(path.join(input.dir, routeSource.path), "confirm:\n  path: '/confirm/{id}'\n");
  const baseTraces = path.join(input.dir, 'base-traces.json');
  writeJSON(baseTraces, { version: 1, revision: base.commit, collector: 'fixture access log', environment: 'fixture',
    tests: [{ runner: 'behat', file, line: 2, blob: base.files[file].blob, artifact,
      artifact_sha256: checksum('native request log'), observations: [request] }] });
  const dependencies = { version: 1, head: head.commit, paths: [{ id: 'dependency-confirm',
    seed: { file: 'authorization/access.js' },
    steps: [{ name: 'Changed dependency input', file: 'authorization/access.js', line: 1, text: 'changed' }], literals: [],
    route: { step: 0, line: 2, path: '/confirm/{id}', method: 'GET', source_artifact: routeSource } }] };
  const jobs = [{ id: 'behat', inputs: [file], binding_complete: true }];
  const playwright = { test: {file:'control.spec.js', line:1, title:'Confirm', project:'default', temporary:true, sha256:checksum('spec')},
    archive_sha256: checksum('archive'), requests: [request] };
  const options = { ...input, anchors: [], jobs, dependencies, playwright };

  const staticResult = trial(options);
  assert.equal(staticResult.decisions[0].decision, 'propose_omit');
  assert.equal(staticResult.playwright.decision, 'no_signal');
  const traced = trial({ ...options, baseTraces, output: input.output + '-base' });
  assert.equal(traced.decisions[0].decision, 'prioritize');
  assert.equal(traced.playwright.decision, 'no_signal');
  assert.deepEqual(traced.base_runtime.tests[0].evidence[0].route.source_artifact, routeSource);

  const differentDeclaration = "confirm:\n  path: '/other/{id}'\n";
  fs.writeFileSync(path.join(input.dir, routeSource.path), differentDeclaration);
  assert.throws(() => trial({ ...options, baseTraces, output: input.output + '-digest' }), /digest mismatch/);
  routeSource.sha256 = checksum(differentDeclaration);
  assert.throws(() => trial({ ...options, baseTraces, output: input.output + '-route' }), /does not match its base source artifact/);
});

test('a traced form POST must reach its reviewed follow-up path', t => {
  const routeFile = 'web/routes.yml';
  const file = 'web/submit.feature';
  const input = setup(t, { files: { [routeFile]: "submit:\n  path: '/form/{id}'\n", [file]: 'Feature: Forms\nScenario: Submit\nScenario: Login\nScenario: Bare redirect\n' } });
  const base = inventory(input.repo, input.base);
  const head = inventory(input.repo, input.head);
  const artifact = 'requests.jsonl';
  fs.writeFileSync(path.join(input.dir, artifact), 'local trace');
  const receiptFile = path.join(input.dir, 'base-requests.json');
  const cases = ['/batch', '/login', null].map((next, index) => ({
    runner: 'behat', file, line: index + 2, blob: base.files[file].blob, artifact, artifact_sha256: checksum('local trace'),
    observations: [{ method: 'POST', path: '/form/34', status: 302, ...(next ? { followed_by: { method: 'GET', path: next, status: 200 } } : {}) }]
  }));
  writeJSON(receiptFile, { version: 1, revision: base.commit, collector: 'local proxy', environment: 'fixture', tests: cases });
  const dependencies = { version: 1, head: head.commit, paths: [{ id: 'submit', seed: { file: 'authorization/access.js' },
    steps: [{ name: 'Submission route', file: routeFile, line: 1, text: 'submit:' }], literals: [],
    route: { step: 0, line: 2, path: '/form/{id}', method: 'POST', redirect_path: '/batch' }
  }] };
  const result = trial({ ...input, anchors: [], baseTraces: receiptFile, dependencies });
  assert.deepEqual(result.base_runtime.tests.map(test => test.decision), ['prioritize', 'no_signal', 'no_signal']);
  assert.deepEqual(result.base_runtime.tests[0].evidence[0].request.followed_by, { method: 'GET', path: '/batch', status: 200 });
});
