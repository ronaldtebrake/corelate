import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksum } from '../src/config.js';
import { git } from '../src/inventory.js';
import { plan, writeJSON } from '../src/planner.js';
import { compare } from '../src/validation.js';

const caseFiles = { media: 'media/unchanged.test.js', export: 'export/unchanged.test.js' };
const accessFile = 'authorization/access.js';
const testCommand = file => `node --test ${file}`;

export const demoConfig = {
  version: 1, inventory_complete: true,
  components: {
    authorization: { inputs: ['authorization/*'] },
    media: { inputs: ['media/*'], depends_on: ['authorization'] },
    export: { inputs: ['export/*'] }
  },
  tasks: {
    'media-behavior': { command: testCommand(caseFiles.media), components: ['media'], complete: true, job: 'media' },
    'report-export': { command: testCommand(caseFiles.export), components: ['export'], complete: true, job: 'export' }
  }
};
export function fixture(directory, files = Object.fromEntries([accessFile, ...Object.values(caseFiles)]
  .map(file => [file, '// synthetic fixture\n']))) {
  fs.mkdirSync(directory, { recursive: true });
  git(directory, 'init', '-q');
  git(directory, 'config', 'user.email', 'fixture@example.invalid');
  git(directory, 'config', 'user.name', 'CoRelate fixture');
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), contents);
  }
  git(directory, 'add', '.'); git(directory, 'commit', '-qm', 'base');
  return git(directory, 'rev-parse', 'HEAD').toString().trim();
}

const files = {
  [accessFile]: "exports.canRead = (viewer, owner) => viewer.id === owner.id;\n",
  [caseFiles.media]: `const test = require('node:test');
const assert = require('node:assert/strict');
const { canRead } = require('../authorization/access.js');
test('the owner can read their media', () => {
  assert.equal(canRead({ id: 1 }, { id: 1 }), true);
});
`,
  [caseFiles.export]: `const test = require('node:test');
const assert = require('node:assert/strict');
test('an export preserves the record id', () => {
  const record = { id: 42 };
  assert.equal(JSON.parse(JSON.stringify(record)).id, 42);
});
`
};

function runFixture(repo, directory, revision, expectedExitCodes) {
  return Object.entries(caseFiles).map(([id, file]) => {
    const start = performance.now();
    const invocation = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], {
      cwd: repo, encoding: 'utf8', timeout: 30000
    });
    const duration_seconds = (performance.now() - start) / 1000;
    const log = `${revision}-${id}.tap`;
    assert.ifError(invocation.error);
    const bytes = Buffer.from(invocation.stdout + invocation.stderr);
    fs.writeFileSync(path.join(directory, log), bytes);
    assert.equal(invocation.status, expectedExitCodes[id], `unexpected outcome in ${log}`);
    assert.match(invocation.stdout, /^# tests 1$/m, `missing native test summary in ${log}`);
    if (invocation.status === 1) assert.match(invocation.stdout, /AssertionError/);
    return { id, status: invocation.status === 0 ? 'passed' : 'failed', tests_complete: true, duration_seconds, log, log_sha256: checksum(bytes) };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = path.resolve(process.argv[2] ?? '.corelate/demo');
  const control = output + '-without-authorization-edge';
  const observations = output + '-evidence';
  assert.ok([output, control, observations].every(directory => !fs.existsSync(directory)), 'choose a fresh demo snapshot directory');
  const parent = path.dirname(output);
  fs.mkdirSync(parent, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-demo-'));
  try {
    fs.mkdirSync(observations);
    fixture(temporary, { [caseFiles.export]: files[caseFiles.export] });
    for (const file of [accessFile, caseFiles.media]) {
      const destination = path.join(temporary, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, files[file]);
    }
    git(temporary, 'add', '--', accessFile, caseFiles.media);
    git(temporary, 'commit', '-qm', 'add media authorization and its regression test');
    const base = git(temporary, 'rev-parse', 'HEAD').toString().trim();
    const baseJobs = runFixture(temporary, observations, 'base', { media: 0, export: 0 });
    fs.writeFileSync(path.join(temporary, accessFile), "exports.canRead = (viewer, owner) => viewer.id !== owner.id;\n");
    git(temporary, 'add', '.'); git(temporary, 'commit', '-qm', 'authorization change');
    const result = plan({ repo: temporary, base, config: demoConfig, output });
    const controlConfig = structuredClone(demoConfig);
    delete controlConfig.components.media.depends_on;
    const controlPlan = plan({ repo: temporary, base, config: controlConfig, output: control });
    const jobs = runFixture(temporary, observations, 'head', { media: 1, export: 0 });
    for (const file of Object.values(caseFiles)) {
      assert.deepEqual(git(temporary, 'rev-parse', `${base}:${file}`), git(temporary, 'rev-parse', `HEAD:${file}`));
    }
    const expectations = { 'media-behavior': 'run', 'report-export': 'would_skip' };
    for (const [task, expected] of Object.entries(expectations)) assert.equal(result.tasks[task].decision, expected);
    writeJSON(path.join(parent, 'demo-expectations.json'), expectations);
    const bundle = path.join(observations, 'fixture.bundle');
    git(temporary, 'bundle', 'create', bundle, '--all');
    const evidence = { fixture: 'synthetic-authorization-regression', node: process.version,
      commit: result.head.commit, tree: result.tested_tree, inventory_complete: true,
      base: result.base, base_jobs: baseJobs, jobs, bundle_sha256: checksum(fs.readFileSync(bundle)) };
    const results = path.join(observations, 'results.json');
    writeJSON(results, evidence);
    const validation = compare(result, evidence);
    assert.deepEqual(validation.unresolved_omitted_failures, []);
    const controlValidation = compare(controlPlan, evidence);
    assert.deepEqual(controlValidation.unresolved_omitted_failures, ['media']);
    assert.equal(controlValidation.net_potential_savings_fraction, null);
    console.log(JSON.stringify({ output, graph_store: path.join(output, 'graph.rl'), control, results,
      tasks: result.tasks, graph: result.graph }, null, 2));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}
