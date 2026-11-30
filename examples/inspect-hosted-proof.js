import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Database } from '@relate/relate';
import { checksum } from '../src/config.js';

const capture = new URL('./hosted-proof/', import.meta.url);
const receipt = JSON.parse(fs.readFileSync(new URL('receipt.json', capture), 'utf8'));
const query = fs.readFileSync(new URL('proof.cypher', capture), 'utf8');
const store = gunzipSync(fs.readFileSync(new URL('trial-store.gz', capture)));
assert.equal(checksum(store), receipt.store_sha256, 'hosted store checksum mismatch');

const { recommendation, observation, source } = receipt;
const { file: test, line, jobs } = recommendation.base_runtime_matches[0];
const params = { changed: source.path, test, base: recommendation.base.commit, prior: receipt.supporting_commit.sha };
assert.deepEqual(recommendation.base, observation.base);
assert.deepEqual(recommendation.head, observation.head);
assert.equal(recommendation.traces.revision, params.base);
assert.equal(recommendation.history.commit, params.base);
assert.equal(observation.base_tests.media.file, test);
assert.equal(observation.head_tests.media.file, test);

fs.mkdirSync('.corelate', { recursive: true });
const directory = fs.mkdtempSync(path.join('.corelate', 'hosted-proof-'));
const graphPath = path.join(directory, 'graph.rl');
fs.writeFileSync(graphPath, store);

const { rows } = Database.open(graphPath, { readOnly: true }).connect().query(query, params);
assert.equal(rows.length, 1, 'expected one matching evidence path pair from the hosted store');
const { runtime, history, job } = rows[0];
const coverage = runtime.find(entity => entity.labels?.includes('ObservedCoverage')).properties;
const matchedJob = job.find(entity => entity.labels?.includes('TrialJob')).properties.id;
assert.deepEqual(coverage.lines, source.base_covered_lines);
assert.deepEqual([matchedJob], jobs);
const relationshipTypes = evidencePath => evidencePath.filter(entity => entity.type).map(entity => entity.type);

console.log(JSON.stringify({
  store: graphPath,
  query_rows: rows.length,
  changed_file: params.changed,
  exact_test: { file: test, line, jobs },
  base_commit: params.base,
  base_tree: recommendation.base.tree,
  tested_merge: recommendation.head.commit,
  tested_merge_tree: recommendation.head.tree,
  co_change_commit: params.prior,
  relate_paths: {
    runtime: relationshipTypes(runtime),
    history: relationshipTypes(history),
    test_binding: relationshipTypes(job),
    base_coverage_lines: coverage.lines,
  },
  recorded_recommendations: recommendation.decisions,
  recorded_ci_outcomes: { base: observation.base_tests, merge: observation.head_tests },
  full_ci_required: recommendation.full_ci_required,
}, null, 2));
