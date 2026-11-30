const stepLimit = 500;
const stepKey = id => `corelate-task-${id}`;
const preview = `node -e 'console.log(JSON.stringify({ mode: "shadow", task_id: process.env.CORELATE_TASK_ID, recommendation: process.env.CORELATE_RECOMMENDATION, plan_sha256: process.env.CORELATE_PLAN_SHA256, tree: process.env.CORELATE_TESTED_TREE }))'`;
const aggregate = `node -e 'console.log(JSON.stringify({ mode: "shadow", full_ci_required: true, result_reuse: false, projected_tasks: Number(process.env.CORELATE_TASK_COUNT), plan_sha256: process.env.CORELATE_PLAN_SHA256, tree: process.env.CORELATE_TESTED_TREE }))'`;

export function projectBuildkite(plan, planDigest) {
  const tree = plan?.revision?.head?.tree;
  if (plan?.mode !== 'shadow' || plan.full_ci_required !== true || plan.result_reuse !== false ||
    !Array.isArray(plan.tasks) || !/^[0-9a-f]{64}$/.test(planDigest) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) {
    throw new Error('Buildkite projection requires a pinned shadow plan');
  }
  if (plan.tasks.length + 2 > stepLimit) {
    throw new Error(`Buildkite projection exceeds ${stepLimit} steps in one pipeline file`);
  }

  const ids = new Set(plan.tasks.map(task => task.id));
  if (ids.size !== plan.tasks.length || [...ids].some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id))) {
    throw new Error('Buildkite projection requires unique provider-safe task IDs');
  }
  const steps = plan.tasks.map(task => {
    if (!Array.isArray(task.requires) || task.requires.some(id => !ids.has(id) || id === task.id)) {
      throw new Error(`Buildkite task ${task.id} has an invalid prerequisite`);
    }
    return {
      key: stepKey(task.id),
      label: `[Shadow] ${task.label}`,
      depends_on: task.requires.map(stepKey),
      checkout: { skip: true },
      command: preview,
      env: {
        CORELATE_TASK_ID: task.id,
        CORELATE_RECOMMENDATION: task.recommendation
      }
    };
  });
  return {
    env: {
      CORELATE_PLAN_SHA256: planDigest,
      CORELATE_TESTED_TREE: tree,
      CORELATE_TASK_COUNT: String(plan.tasks.length)
    },
    steps: [
      ...steps,
      { wait: null },
      {
        key: 'corelate-shadow-complete',
        label: 'CoRelate shadow projection receipt',
        checkout: { skip: true },
        command: aggregate
      }
    ]
  };
}
