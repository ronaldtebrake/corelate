import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publishBaseEvidence, verifyBaseEvidence } from '../src/base-evidence.js';
import { checksum } from '../src/config.js';
import { enrich } from '../src/enrich.js';
import { inventory, readBlobs } from '../src/inventory.js';
import { writeJSON } from '../src/planner.js';
import { trial } from '../src/trial.js';

const fixture = 'examples/post-merge-fixture/';
const application = fixture + 'access.mjs';
const cases = { media: fixture + 'media.case.mjs', export: fixture + 'export.case.mjs' };
const jobs = Object.entries(cases).map(([id, file]) => ({
  id, inputs: [file], runner: 'node', binding_complete: true,
}));

function exactTree(repo, revision) {
  const snapshot = inventory(repo, revision);
  assert.equal(snapshot.commit, revision, 'use the exact checkout commit, not a moving Git ref');
  return snapshot;
}

function identity({ commit, tree }) {
  return { commit, tree };
}

function fixtureCheckout(repo, snapshot, output) {
  // Only execute the fixture files read from the pinned Git tree in a disposable directory.
  const files = [application, ...Object.values(cases)];
  const blobs = files.map(file => {
    const entry = snapshot.files[file];
    assert.ok(entry?.kind === 'blob' && ['100644', '100755'].includes(entry.mode), `missing fixture file: ${file}`);
    return entry.blob;
  });
  const bytes = readBlobs(repo, blobs);
  fs.mkdirSync(path.join(output, fixture), { recursive: true });
  files.forEach((file, index) => fs.writeFileSync(path.join(output, file), bytes[index]));
}

function runNode(cwd, file, flags) {
  const result = spawnSync(process.execPath, ['--test', ...flags, file], {
    cwd, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, `native Node runner did not finish for ${file}`);
  return result;
}

function applicationCoverage(checkout, output) {
  let source;
  const lines = new Set();
  for (const row of output.split('\n')) {
    if (row.startsWith('SF:')) source = path.relative(checkout, path.resolve(checkout, row.slice(3)));
    if (row === 'end_of_record') source = undefined;
    if (source !== application) continue;
    const match = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(row);
    if (match && Number(match[2]) > 0) lines.add(Number(match[1]));
  }
  return lines.size ? [{ file: application, lines: [...lines].sort((a, b) => a - b) }] : [];
}

function captureBase(repo, revision, repository, variant, output) {
  const base = exactTree(repo, revision);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-post-merge-'));
  try {
    const checkout = path.join(scratch, 'checkout');
    fixtureCheckout(repo, base, checkout);
    const traces = path.join(scratch, 'traces');
    fs.mkdirSync(traces);
    const tests = Object.entries(cases).map(([id, file]) => {
      const native = runNode(checkout, file, ['--experimental-test-coverage', '--test-reporter=lcov',
        '--test-coverage-include=' + application]);
      assert.equal(native.status, 0, `fixture failed at the trusted base: ${file}`);
      const coverage = applicationCoverage(checkout, native.stdout);
      assert.equal(Boolean(coverage.length), id === 'media', `unexpected source coverage for ${file}`);
      const artifact = `${id}.coverage.json`;
      const artifactPath = path.join(traces, artifact);
      writeJSON(artifactPath, { test: file, coverage });
      const line = fs.readFileSync(path.join(checkout, file), 'utf8').split('\n').findIndex(text => text.startsWith('test(')) + 1;
      assert.ok(line, `fixture must contain a test declaration: ${file}`);
      return { runner: 'node', file, line, blob: base.files[file].blob, artifact,
        artifact_sha256: checksum(fs.readFileSync(artifactPath)), observations: [], coverage };
    });
    const traceReceipt = path.join(traces, 'receipt.json');
    writeJSON(traceReceipt, { version: 1, revision: base.commit, collector: 'Node.js V8 coverage via LCOV', environment: variant, tests });
    const history = path.join(scratch, 'history');
    enrich({ repo, revision: base.commit, output: history, relate: process.env.RELATE_EXECUTABLE || 'relate' });
    publishBaseEvidence({ repo, revision: base.commit, repository, variant, history, traceReceipt, output });
    return { base: identity(base), variant, tests: tests.map(({ file, coverage }) => ({ file, coverage })) };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function planNext(repo, baseRevision, headRevision, repository, variant, bundle, output) {
  const base = exactTree(repo, baseRevision), head = exactTree(repo, headRevision);
  assert.notEqual(base.commit, head.commit, 'the PR checkout must differ from its base');
  assert.ok(!fs.existsSync(output), 'choose a fresh plan directory');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.post-merge-plan-'));
  try {
    const receipt = { version: 1, repository, variant, base: identity(base), head: identity(head),
      evidence_status: 'missing', history: null, traces: null, base_runtime_matches: [],
      decisions: [], full_ci_required: true, selection_authority: false };
    if (bundle !== '-') {
      const { history, baseTraces } = verifyBaseEvidence({ repo, revision: base.commit, repository, variant, bundle });
      const unchanged = Object.values(cases).every(file => base.files[file]?.blob === head.files[file]?.blob &&
        base.files[file]?.mode === head.files[file]?.mode);
      const result = trial({ repo, base: base.commit, head: head.commit, jobs, anchors: [], history,
        baseTraces: unchanged ? baseTraces : undefined, output: path.join(staging, 'trial') });
      receipt.evidence_status = 'hit';
      receipt.history = { commit: result.history.commit, sha256: result.history_digest, commits: result.history.commits };
      receipt.traces = result.base_runtime ? { status: 'loaded', revision: result.base_runtime.revision,
        tests: result.base_runtime.tests.map(({ file }) => file) } : { status: 'case-files-changed' };
      receipt.base_runtime_matches = (result.base_runtime?.tests ?? []).filter(test => test.evidence.length)
        .map(({ file, line, jobs: matchedJobs, evidence }) => ({ file, line, jobs: matchedJobs, evidence }));
      receipt.decisions = result.decisions.map(({ id, decision, reasons, inputs }) => ({ id, decision, inputs,
        history_matches: reasons.historical.length, runtime_matches: reasons.runtime.length }));
      assert.equal(result.full_ci_required, receipt.full_ci_required);
      assert.equal(result.selection_authority, receipt.selection_authority);
    }
    writeJSON(path.join(staging, 'receipt.json'), receipt);
    fs.renameSync(staging, output);
    return receipt;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function observe(repo, baseRevision, headRevision, output) {
  const base = exactTree(repo, baseRevision), head = exactTree(repo, headRevision);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-post-merge-observe-'));
  try {
    const outcomes = [base, head].map(snapshot => {
      const checkout = path.join(scratch, snapshot.commit);
      fixtureCheckout(repo, snapshot, checkout);
      return Object.fromEntries(Object.entries(cases).map(([job, file]) => {
        const result = runNode(checkout, file, ['--test-reporter=tap']);
        assert.match(result.stdout, /^# tests 1$/m);
        assert.match(result.stdout, result.status === 0 ? /^# pass 1$/m : /^# fail 1$/m);
        if (result.status !== 0) assert.match(result.stdout, /AssertionError/);
        return [job, { file, status: result.status ? 'failed' : 'passed' }];
      }));
    });
    const result = { base: identity(base), head: identity(head), base_tests: outcomes[0], head_tests: outcomes[1] };
    fs.mkdirSync(path.dirname(output), { recursive: true });
    writeJSON(output, result);
    return result;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const [command, ...args] = process.argv.slice(2);
const commands = { publish: captureBase, plan: planNext, observe };
const counts = { publish: 5, plan: 7, observe: 4 };
assert.ok(Object.hasOwn(commands, command) && args.length === counts[command],
  'usage: post-merge.js publish REPO REVISION OWNER/REPO VARIANT OUTPUT\n' +
  '       post-merge.js plan REPO BASE HEAD OWNER/REPO VARIANT BUNDLE OUTPUT\n' +
  '       post-merge.js observe REPO BASE HEAD OUTPUT_JSON');
console.log(JSON.stringify(commands[command](...args), null, 2));
