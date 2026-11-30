import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '@relate/relate';
import { checksum } from '../src/config.js';
import { enrich } from '../src/enrich.js';
import { git } from '../src/inventory.js';
import { readJSON, verify, writeJSON } from '../src/planner.js';
import { trial } from '../src/trial.js';

const [snapshot, relate = 'relate'] = process.argv.slice(2);
assert.ok(snapshot, 'usage: node examples/demo-history.js PLAN_DIRECTORY [RELATE_EXECUTABLE]');
const planPath = path.resolve(snapshot);
assert.equal(verify(planPath).kind, 'plan');
const plan = readJSON(path.join(planPath, 'plan.json'));
const evidence = planPath + '-evidence';
const results = readJSON(path.join(evidence, 'results.json'));
const bundle = path.join(evidence, 'fixture.bundle');
assert.equal(checksum(fs.readFileSync(bundle)), results.bundle_sha256);
assert.deepEqual(results.base, plan.base);
assert.equal(results.commit, plan.head.commit);
assert.equal(results.tree, plan.tested_tree);

const changed = 'authorization/access.js';
const test = 'media/unchanged.test.js';
const jobs = [
  { id: 'media', inputs: [test], binding_complete: true },
  { id: 'export', inputs: ['export/unchanged.test.js'], binding_complete: true }
];
assert.deepEqual(plan.changed_files, [changed]);
const output = planPath + '-native-history';
assert.ok(!fs.existsSync(output), 'history output exists; use a fresh demo plan');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-demo-history-'));
const staging = fs.mkdtempSync(path.join(path.dirname(output), '.demo-history-'));
try {
  const repo = path.join(temporary, 'repo');
  git(temporary, 'clone', '--quiet', '--no-checkout', bundle, repo);
  const id = object => git(repo, 'rev-parse', object).toString().trim();
  assert.equal(id(results.base.commit + '^{tree}'), results.base.tree);
  assert.equal(id(results.commit + '^{tree}'), results.tree);
  assert.equal(id(results.base.commit + ':' + test), id(results.commit + ':' + test));
  const history = path.join(staging, 'history');
  const receipt = enrich({ repo, revision: results.base.commit, output: history, relate, maxCommits: 100 });
  const historyCheck = verify(history);
  assert.equal(receipt.commit, results.base.commit);
  assert.equal(historyCheck.kind, 'git-enrichment');
  const nativeHistory = readJSON(path.join(history, 'evidence.json'));
  const ancestors = git(repo, 'rev-list', results.base.commit).toString().trim().split('\n');
  assert.deepEqual(nativeHistory.commits.map(commit => commit.sha).sort(), ancestors.sort());
  const snapshotPath = path.join(staging, 'trial');
  const analysis = trial({ repo, base: results.base.commit, head: results.commit, jobs,
    anchors: [], history, output: snapshotPath });
  assert.equal(verify(snapshotPath).kind, 'enrichment-trial');
  assert.deepEqual(analysis.changed_files, [changed]);
  assert.equal(analysis.full_ci_required, true);
  assert.equal(analysis.selection_authority, false);
  assert.deepEqual(analysis.decisions.map(({ id, decision }) => [id, decision]), [['media', 'prioritize'], ['export', 'propose_omit']]);

  const media = analysis.decisions[0];
  const exportJob = analysis.decisions[1];
  assert.equal(media.baseline_selected, false);
  assert.deepEqual(media.reasons.retain, []);
  assert.equal(media.reasons.historical.length, 1);
  assert.deepEqual(exportJob.reasons.historical, []);
  assert.deepEqual(exportJob.evidence_coverage, { bound_files: 1, historical_files: 1, historical_commits: 1 });
  const match = media.reasons.historical[0];
  assert.deepEqual([match.seed, match.file], [changed, test]);
  assert.deepEqual(match.commits.map(commit => commit.sha), [results.base.commit]);
  const graph = Database.open(path.join(snapshotPath, 'trial.rl'), { readOnly: true }).connect();
  const pathQuery = `
    MATCH (change:File {repo_path:$changed})-[pair:CO_CHANGED]-(previous:File {repo_path:$test})
          <-[:HISTORY_OF]-(file:CodeFile)<-[:HAS_INPUT]-(job:TrialJob)
    MATCH (before:Commit)-[:TOUCHED]->(change), (before)-[:TOUCHED]->(previous)
    RETURN job.id AS job, file.path AS test, pair.count AS co_changes, before.sha AS supporting_commit
  `;
  const { rows } = graph.query(pathQuery, { changed, test });
  assert.deepEqual(rows, [{ job: 'media', test, co_changes: 1, supporting_commit: results.base.commit }]);
  const outcome = results.jobs.find(job => job.id === media.id);
  assert.equal(outcome.log, 'head-media.tap');
  const tap = fs.readFileSync(path.join(evidence, outcome.log));
  assert.equal(checksum(tap), outcome.log_sha256);
  assert.match(tap.toString(), /^# fail 1$/m);
  const report = { scope: 'synthetic shadow demo', base: plan.base, head: plan.head,
    graph_store: path.join(output, 'trial/trial.rl'),
    query: pathQuery, query_parameters: { changed, test }, graph_result: rows, native_import: receipt.version,
    direct_change_recommended: media.baseline_selected, git_history_recommended: media.decision === 'prioritize',
    native_test_result: outcome.status, actual_jobs_skipped: 0 };
  writeJSON(path.join(staging, 'proof.json'), report);
  fs.renameSync(staging, output);
  console.log(JSON.stringify(report, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.rmSync(staging, { recursive: true, force: true });
}
