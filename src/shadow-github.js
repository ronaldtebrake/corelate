const maxMatrixRows = 256;
const recommendations = new Set(['retain', 'prioritize', 'no_signal']);
const identifier = /^[a-z0-9_-]+$/;
const yaml = value => JSON.stringify(value);

function matrixRow(task) {
  const { feature, update = '' } = task.binding;
  if (typeof feature !== 'string' || !/^[\w./-]+$/.test(feature) ||
      (typeof update !== 'boolean' && update !== '' && update !== 'update')) {
    throw new Error('invalid GitHub Actions matrix binding for ' + task.id);
  }
  return { task_id: task.id, recommendation: task.recommendation, feature, update };
}

function auditStep(task, recommendation, matrix = false) {
  return [
    '    steps:',
    '      - name: Record shadow job',
    '        shell: bash',
    '        env:',
    '          CORELATE_TASK_ID: ' + task,
    '          CORELATE_RECOMMENDATION: ' + recommendation,
    '          CORELATE_PLAN_SHA256: ${{ needs.plan.outputs.plan_sha256 }}',
    '          CORELATE_TESTED_TREE: ${{ needs.plan.outputs.tested_tree }}',
    ...(matrix ? [
      '          CORELATE_FEATURE: ${{ matrix.feature }}',
      '          CORELATE_UPDATE: ${{ matrix.update }}'
    ] : []),
    '        run: |',
    '          printf \'shadow task=%s recommendation=%s plan_sha256=%s tree=%s\\n\' "$CORELATE_TASK_ID" "$CORELATE_RECOMMENDATION" "$CORELATE_PLAN_SHA256" "$CORELATE_TESTED_TREE"',
    ...(matrix ? ['          printf \'feature=%s update=%s\\n\' "$CORELATE_FEATURE" "$CORELATE_UPDATE"'] : [])
  ];
}

function renderWorkflow(planDigest, tree, prerequisites, batches) {
  const matrixNames = batches.map((_, index) => 'matrix_' + (index + 1));
  const lines = [
    '# Frozen shadow preview. Receipts reference the analyzed head tree.',
    'name: CoRelate shadow preview',
    'on:',
    '  workflow_dispatch: {}',
    'permissions: {}',
    'jobs:',
    '  plan:',
    '    name: Load frozen shadow plan',
    '    runs-on: ubuntu-latest',
    '    outputs:',
    '      plan_sha256: ${{ steps.frozen.outputs.plan_sha256 }}',
    '      tested_tree: ${{ steps.frozen.outputs.tested_tree }}',
    ...matrixNames.map(name => '      ' + name + ': ${{ steps.frozen.outputs.' + name + ' }}'),
    '    steps:',
    '      - id: frozen',
    '        shell: bash',
    '        env:',
    '          CORELATE_PLAN_SHA256: ' + yaml(planDigest),
    '          CORELATE_TESTED_TREE: ' + yaml(tree),
    ...batches.map(({ matrix }, index) => '          ' + matrixNames[index].toUpperCase() + ': ' + yaml(JSON.stringify(matrix))),
    '        run: |',
    '          printf \'plan_sha256=%s\\n\' "$CORELATE_PLAN_SHA256" >> "$GITHUB_OUTPUT"',
    '          printf \'tested_tree=%s\\n\' "$CORELATE_TESTED_TREE" >> "$GITHUB_OUTPUT"',
    ...matrixNames.map(name => '          printf \'' + name + '=%s\\n\' "$' + name.toUpperCase() + '" >> "$GITHUB_OUTPUT"')
  ];

  for (const { job_id, task_id, needs, recommendation } of prerequisites) {
    lines.push(
      '  ' + job_id + ':',
      '    runs-on: ubuntu-latest',
      '    needs: ' + yaml(needs),
      ...auditStep(yaml(task_id), yaml(recommendation))
    );
  }

  for (const [index, job] of batches.entries()) {
    lines.push(
      '  ' + job.job_id + ':',
      '    name: Shadow ${{ matrix.task_id }}',
      '    runs-on: ubuntu-latest',
      '    needs: ' + yaml(job.needs),
      '    strategy:',
      '      fail-fast: false',
      '      matrix: ${{ fromJSON(needs.plan.outputs.' + matrixNames[index] + ') }}',
      ...auditStep('${{ matrix.task_id }}', '${{ matrix.recommendation }}', true)
    );
  }

  const jobs = [...prerequisites, ...batches].map(job => job.job_id);
  lines.push(
    '  shadow_summary:',
    '    name: CoRelate shadow summary',
    '    if: ${{ always() }}',
    '    runs-on: ubuntu-latest',
    '    needs: ' + yaml(['plan', ...jobs]),
    '    steps:',
    '      - name: Report dry-run result',
    '        shell: bash',
    '        env:',
    '          CORELATE_PLAN_SHA256: ${{ needs.plan.outputs.plan_sha256 }}',
    '          CORELATE_TESTED_TREE: ${{ needs.plan.outputs.tested_tree }}',
    '          CORELATE_PREVIEW_OK: ${{ !contains(needs.*.result, \'failure\') && !contains(needs.*.result, \'cancelled\') && !contains(needs.*.result, \'skipped\') }}',
    '        run: |',
    '          printf \'plan_sha256=%s tree=%s preview_ok=%s\\n\' "$CORELATE_PLAN_SHA256" "$CORELATE_TESTED_TREE" "$CORELATE_PREVIEW_OK" >> "$GITHUB_STEP_SUMMARY"',
    '          test "$CORELATE_PREVIEW_OK" = true',
    ''
  );
  return lines.join('\n');
}

export function projectGitHub(plan, planDigest) {
  const tree = plan?.revision?.head?.tree;
  if (plan?.mode !== 'shadow' || plan.full_ci_required !== true || plan.result_reuse !== false ||
      !/^[a-f0-9]{64}$/.test(planDigest) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) {
    throw new Error('GitHub Actions requires a frozen full-CI shadow plan');
  }
  const tasks = new Map(plan.tasks.map(task => [task.id, task]));
  const taskJobs = new Map();
  const prerequisites = [];
  const batches = [];

  for (const [index, wave] of plan.waves.entries()) {
    const groups = new Map();
    const pending = new Map();
    for (const id of wave) {
      const task = tasks.get(id);
      if (!task || !identifier.test(id) || !recommendations.has(task.recommendation) || taskJobs.has(id) || pending.has(id)) {
        throw new Error('invalid GitHub Actions task ' + id);
      }
      const boundJobs = task.requires.map(required => {
        if (!taskJobs.has(required)) throw new Error('GitHub Actions prerequisite is outside an earlier wave: ' + required);
        return taskJobs.get(required);
      });
      const needs = ['plan', ...[...new Set(boundJobs)].sort()];
      if (task.kind === 'prerequisite') {
        const job_id = 'audit_task_' + id;
        pending.set(id, job_id);
        prerequisites.push({ job_id, task_id: id, wave: index + 1, needs, recommendation: task.recommendation });
        continue;
      }
      if (task.kind !== 'behat' || !identifier.test(task.binding?.job ?? '')) throw new Error('invalid GitHub Actions task binding for ' + id);
      const key = JSON.stringify([task.binding.job, needs]);
      let batch = groups.get(key);
      if (!batch || batch.matrix.include.length === maxMatrixRows) {
        batch = { job_id: 'audit_matrix_' + (batches.length + 1), wave: index + 1, binding_job: task.binding.job, needs, matrix: { include: [] } };
        batches.push(batch);
        groups.set(key, batch);
      }
      batch.matrix.include.push(matrixRow(task));
      pending.set(id, batch.job_id);
    }
    for (const [id, job] of pending) taskJobs.set(id, job);
  }
  if (taskJobs.size !== plan.tasks.length) throw new Error('GitHub Actions projection does not contain every shadow task');

  const workflow = renderWorkflow(planDigest, tree, prerequisites, batches);
  if (Buffer.byteLength(workflow) > 500_000) throw new Error('GitHub Actions shadow workflow exceeds the file size limit');
  const matrices = { schema_version: 1, plan_sha256: planDigest, tested_tree: tree, max_rows_per_matrix: maxMatrixRows, prerequisites, batches };
  return { workflow, matrices };
}
