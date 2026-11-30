import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { readShadowWorkflow } from '../src/cablecar/inputs.js';
import { digest } from '../src/config.js';
import { projectBuildkite } from '../src/shadow-buildkite.js';
import { dependencyWaves } from '../src/shadow-ci.js';
import { projectGitHub } from '../src/shadow-github.js';

const workflowPath = '.github/workflows/qualitychecks.yml';

function fixture(directoryCount = 238) {
  const prerequisites = [
    ['build-images', []],
    ['behat_release_discovery', []],
    ['quality-gate', []],
    ['behat_feature_discovery', ['quality-gate']],
    ['behat_install_open_social', ['build-images', 'behat_release_discovery']]
  ].map(([id, requires]) => ({ id, label: id, kind: 'prerequisite', requires, recommendation: 'retain',
    binding: { workflow: workflowPath, job: id } }));
  const matrix = ['behat', 'behat-update'].flatMap(job => Array.from({ length: directoryCount }, (_, index) => {
    const feature = `cms/group-${String(index).padStart(3, '0')}`;
    return { id: `${job}-${index}`, kind: 'behat', label: `${job} (${feature})`,
      requires: ['behat_feature_discovery', 'behat_release_discovery', 'behat_install_open_social'],
      recommendation: index < 9 ? 'prioritize' : 'no_signal',
      binding: { workflow: workflowPath, job, feature, update: job === 'behat-update' ? 'update' : '' } };
  }));
  return {
    schema_version: 1, mode: 'shadow', full_ci_required: true, result_reuse: false,
    revision: { base: { commit: '1'.repeat(40), tree: '2'.repeat(40) }, head: { commit: '3'.repeat(40), tree: '4'.repeat(40) } },
    tasks: [...prerequisites, ...matrix],
    waves: [prerequisites.slice(0, 3), prerequisites.slice(3), matrix].map(tasks => tasks.map(task => task.id))
  };
}

function byId(entries, key) {
  return new Map(entries.map(entry => [entry[key], entry]));
}

function readReceipt(command, env) {
  const script = /^node -e '([^']+)'$/.exec(command)?.[1];
  assert.match(script ?? '', /^console\.log\(JSON\.stringify\(\{/);
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' }));
}

test('Buildkite projects every task and dependency into receipt-only preview steps', () => {
  const plan = fixture();
  const sha = digest(plan);
  const projected = projectBuildkite(plan, sha);
  const { steps, env } = projected;
  assert.deepEqual(projected, projectBuildkite(plan, sha));
  assert.equal(env.CORELATE_PLAN_SHA256, sha);
  assert.equal(env.CORELATE_TESTED_TREE, plan.revision.head.tree);
  const previews = steps.filter(step => step.env?.CORELATE_TASK_ID);
  const previewById = new Map(previews.map(step => [step.env.CORELATE_TASK_ID, step]));
  assert.equal(previews.length, 481);
  assert.equal(previewById.size, previews.length);
  assert.equal(new Set(previews.map(step => step.command)).size, 1);
  for (const task of plan.tasks) {
    const preview = previewById.get(task.id);
    assert.equal(preview.key, `corelate-task-${task.id}`);
    assert.equal(preview.checkout.skip, true);
    assert.equal(preview.env.CORELATE_RECOMMENDATION, task.recommendation);
    assert.deepEqual(preview.depends_on, task.requires.map(id => `corelate-task-${id}`));
  }
  const preview = previewById.get('behat-237');
  assert.deepEqual(readReceipt(preview.command, { ...env, ...preview.env }), {
    mode: 'shadow', task_id: 'behat-237', recommendation: 'no_signal', plan_sha256: sha, tree: plan.revision.head.tree
  });
  assert.deepEqual(steps.at(-2), { wait: null });
  const summary = steps.at(-1);
  assert.equal(summary.key, 'corelate-shadow-complete');
  assert.deepEqual(readReceipt(summary.command, env), {
    mode: 'shadow', full_ci_required: true, result_reuse: false, projected_tasks: 481, plan_sha256: sha, tree: plan.revision.head.tree
  });
});

test('GitHub Actions expands both Behat matrix jobs and retains every no-signal row', () => {
  const plan = fixture();
  const sha = digest(plan);
  const projected = projectGitHub(plan, sha);
  const { workflow, matrices } = projected;
  assert.deepEqual(projected, projectGitHub(plan, sha));
  assert.equal(matrices.plan_sha256, sha);
  assert.equal(matrices.max_rows_per_matrix, 256);
  const prerequisites = byId(matrices.prerequisites, 'task_id');
  assert.deepEqual([...prerequisites.keys()].sort(), plan.tasks.filter(task => task.kind === 'prerequisite').map(task => task.id).sort());
  for (const task of plan.tasks.filter(task => task.kind === 'prerequisite')) {
    assert.deepEqual(prerequisites.get(task.id).needs, ['plan', ...task.requires.map(id => prerequisites.get(id).job_id).sort()]);
  }

  const { batches } = matrices;
  assert.deepEqual(batches.map(batch => [batch.binding_job, batch.matrix.include.length]).sort(), [['behat', 238], ['behat-update', 238]]);
  const rows = batches.flatMap(batch => batch.matrix.include);
  const rowsById = byId(rows, 'task_id');
  assert.equal(rowsById.size, rows.length);
  assert.equal(rows.filter(row => row.recommendation === 'no_signal').length, 458);
  for (const task of plan.tasks.filter(task => task.kind === 'behat')) {
    const row = rowsById.get(task.id);
    assert.deepEqual([row.recommendation, row.feature, row.update], [task.recommendation, task.binding.feature, task.binding.update]);
    const batch = batches.find(batch => batch.binding_job === task.binding.job);
    assert.ok(batch.matrix.include.includes(row));
    assert.deepEqual(batch.needs, ['plan', ...task.requires.map(id => prerequisites.get(id).job_id).sort()]);
  }
  assert.equal([...workflow.matchAll(/matrix:\s*\$\{\{\s*fromJSON\(/g)].length, batches.length);
  assert.match(workflow, /GITHUB_OUTPUT/);
  assert.match(workflow, /shadow_summary:/);
  assert.match(workflow, /workflow_dispatch/);
  assert.doesNotMatch(workflow, /uses:\s*|pipeline upload|\b(?:docker (?:run|compose)|composer (?:install|update)|(?:npx|pnpm) playwright test)\b/);
});

test('GitHub Actions splits a matrix over 256 rows without dropping task IDs', () => {
  const plan = fixture(257);
  const { batches } = projectGitHub(plan, digest(plan)).matrices;
  assert.deepEqual(batches.map(batch => batch.matrix.include.length), [256, 1, 256, 1]);
  assert.deepEqual(batches.flatMap(batch => batch.matrix.include.map(row => row.task_id)).sort(),
    plan.tasks.filter(task => task.kind === 'behat').map(task => task.id).sort());
});

test('shadow dependency waves are ordered and reject invalid task graphs', () => {
  const plan = fixture();
  const { tasks, waves } = plan;
  assert.deepEqual(dependencyWaves([...tasks].reverse()), waves.map(wave => [...wave].sort()));
  assert.throws(() => dependencyWaves([...tasks, tasks[0]]), /unique/);
  assert.throws(() => dependencyWaves([{ id: 'broken', requires: ['absent'] }]), /missing prerequisite/);
  assert.throws(() => dependencyWaves([{ id: 'a', requires: ['b'] }, { id: 'b', requires: ['a'] }]), /cycle/);
});

test('CableCar shadow workflow records prerequisite edges and existing Playwright shards', () => {
  const workflow = `jobs:
  build-images:
    name: Build
  quality-result-aggregator:
    name: Aggregate
  quality-gate:
    needs:
      - quality-result-aggregator
  behat_release_discovery:
    name: Discover releases
  behat_feature_discovery:
    needs: ['quality-gate']
  behat_install_open_social:
    needs: [build-images, behat_release_discovery]
  behat:
    needs: [behat_feature_discovery, behat_install_open_social]
  behat-update:
    needs: [behat_feature_discovery, behat_install_open_social]
  playwright-tests:
    needs: ['quality-gate', 'behat_install_open_social']
    strategy:
      matrix:
        shard: [1, 2, 3]
`;
  const parsed = readShadowWorkflow(workflow);
  assert.equal(parsed.path, workflowPath);
  assert.deepEqual(parsed.needs['quality-gate'], ['quality-result-aggregator']);
  assert.deepEqual(parsed.needs.behat_install_open_social, ['build-images', 'behat_release_discovery']);
  assert.deepEqual(parsed.needs['playwright-tests'], ['quality-gate', 'behat_install_open_social']);
  assert.deepEqual(parsed.playwright.shards, [1, 2, 3]);
  assert.throws(() => readShadowWorkflow(workflow.replace('[1, 2, 3]', '[1, 3]')), /shard numbering/);
  assert.throws(() => readShadowWorkflow(workflow.replace('- quality-result-aggregator', '- missing-job')), /dependency: missing-job/);
});
