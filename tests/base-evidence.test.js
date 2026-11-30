import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixture } from '../examples/demo.js';
import { publishBaseEvidence, verifyBaseEvidence } from '../src/base-evidence.js';
import { checksum } from '../src/config.js';
import { git, inventory } from '../src/inventory.js';
import { publish, readJSON, writeJSON } from '../src/planner.js';

function setup(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-base-evidence-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  const testFile = 'tests/example.js';
  const coveredFile = 'src/example.js';
  const revision = fixture(repo, {
    [testFile]: 'test("example");\n',
    [coveredFile]: 'export const example = true;\n',
  });
  const base = inventory(repo, revision);
  const variant = 'node-22.23.5-linux-arm64-v8-v1';

  const historyStaging = path.join(parent, 'history-staging');
  fs.mkdirSync(historyStaging);
  fs.writeFileSync(path.join(historyStaging, 'history.rl'), 'synthetic file for archive verification');
  fs.writeFileSync(path.join(historyStaging, 'report.html'), 'Synthetic history report');
  writeJSON(path.join(historyStaging, 'evidence.json'), { commits: [] });
  writeJSON(path.join(historyStaging, 'receipt.json'), { commit: revision });
  const history = path.join(parent, 'history');
  publish(historyStaging, history, 'git-enrichment');

  const traceRoot = path.join(parent, 'source-traces');
  const artifact = 'coverage/example.json';
  const artifactFile = path.join(traceRoot, artifact);
  fs.mkdirSync(path.dirname(artifactFile), { recursive: true });
  writeJSON(artifactFile, { coverage: [{ file: coveredFile, lines: [1] }] });
  const catalog = path.join(traceRoot, 'routes.json');
  writeJSON(catalog, { openapi: '3.1.0', paths: {} });
  const traceReceipt = path.join(traceRoot, 'trace.json');
  writeJSON(traceReceipt, {
    version: 1, revision, collector: 'Synthetic coverage', environment: variant,
    route_catalog: { artifact: 'routes.json', artifact_sha256: checksum(fs.readFileSync(catalog)) },
    tests: [{
      runner: 'node', file: testFile, line: 1, blob: base.files[testFile].blob,
      artifact, artifact_sha256: checksum(fs.readFileSync(artifactFile)),
      observations: [], coverage: [{ file: coveredFile, lines: [1] }],
    }],
  });

  const output = path.join(parent, 'bundle');
  const request = { repo, revision, repository: 'Example/CoRelate', variant };
  return { base, artifact, artifactFile, request, output, traceReceipt,
    publishArgs: { ...request, history, traceReceipt, output } };
}

test('base evidence binds exact revision, repository and execution variant', t => {
  const { base, request, output, publishArgs, artifact } = setup(t);
  const published = publishBaseEvidence(publishArgs);
  assert.deepEqual(verifyBaseEvidence({ ...request, bundle: output }), published);
  assert.deepEqual(published.manifest.base, { commit: base.commit, tree: base.tree });
  assert.equal(published.manifest.repository, 'example/corelate');
  assert.equal(published.manifest.variant, request.variant);
  assert.ok(Object.hasOwn(published.manifest.files, 'traces/' + artifact));
  assert.ok(Object.hasOwn(published.manifest.files, 'traces/routes.json'));
  assert.equal(published.baseTraces, path.join(output, 'traces/receipt.json'));
  assert.throws(() => publishBaseEvidence(publishArgs), /already exists/);
  assert.throws(() => verifyBaseEvidence({ ...request, bundle: output, repository: 'Other/Repository' }), /does not match/);
  assert.throws(() => verifyBaseEvidence({ ...request, bundle: output, variant: 'another-variant' }), /does not match/);

  git(request.repo, 'commit', '--allow-empty', '-qm', 'a different, byte-identical base');
  const newer = inventory(request.repo, 'HEAD');
  assert.equal(newer.tree, base.tree);
  assert.notEqual(newer.commit, base.commit);
  assert.throws(() => verifyBaseEvidence({ ...request, bundle: output, revision: newer.commit }), /exact comparison base/);
});

test('base evidence fails verification for new files or modified checksummed contents', t => {
  const { request, output, publishArgs, artifact } = setup(t);
  publishBaseEvidence(publishArgs);
  const extra = path.join(output, 'traces/extra.json');
  fs.writeFileSync(extra, '{}');
  assert.throws(() => verifyBaseEvidence({ ...request, bundle: output }), /exactly its declared files/);
  fs.unlinkSync(extra);
  fs.writeFileSync(path.join(output, 'traces', artifact), 'modified');
  assert.throws(() => verifyBaseEvidence({ ...request, bundle: output }), /checksum mismatch/);
});

test('base evidence does not publish stale trace receipts or linked input artifacts', t => {
  const { output, artifactFile, publishArgs, traceReceipt } = setup(t);
  const receipt = readJSON(traceReceipt);
  writeJSON(traceReceipt, { ...receipt, revision: '0'.repeat(40) });
  assert.throws(() => publishBaseEvidence(publishArgs), /exact comparison base/);
  assert.equal(fs.existsSync(output), false);

  const traversal = structuredClone(receipt);
  traversal.tests[0].artifact = '../outside.json';
  writeJSON(traceReceipt, traversal);
  assert.throws(() => publishBaseEvidence(publishArgs), /trace artifact path/);
  writeJSON(traceReceipt, receipt);
  const actual = artifactFile + '.contents';
  fs.renameSync(artifactFile, actual);
  fs.symlinkSync(actual, artifactFile);
  assert.throws(() => publishBaseEvidence(publishArgs), /without symlinks/);
  assert.equal(fs.existsSync(output), false);
});
