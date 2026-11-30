export function compare(plan, results) {
  if (results.commit !== plan.head.commit || results.tree !== plan.tested_tree) throw new Error('CI results must match the exact planned commit and tested tree');
  const jobs = new Map();
  for (const task of Object.values(plan.tasks)) {
    if (!task.job) continue;
    if (!jobs.has(task.job)) jobs.set(task.job, []);
    jobs.get(task.job).push(task);
  }
  if (!Array.isArray(results.jobs)) throw new Error('results.jobs must be an array');
  const ids = results.jobs.map(r => r.id);
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw new Error('job identities must be unique strings; include shard and environment');
  const gaps = Object.entries(plan.tasks).filter(([, t]) => !t.job).map(([name]) => `unbound task: ${name}`);
  for (const job of jobs.keys()) if (!ids.includes(job)) gaps.push(`missing job: ${job}`);
  const omittedFailures = [], unknown = [];
  let total = 0, saved = 0;
  for (const row of results.jobs) {
    if (!Number.isFinite(row.duration_seconds) || row.duration_seconds < 0) throw new Error('job duration must be finite nonnegative seconds');
    total += row.duration_seconds;
    if (!jobs.has(row.id)) unknown.push(row.id);
    const omitted = jobs.has(row.id) && jobs.get(row.id).every(t => t.decision === 'would_skip');
    if (!['passed', 'failed'].includes(row.status) || row.tests_complete !== true) gaps.push(`incomplete outcome: ${row.id}`);
    else if (omitted) {
      saved += row.duration_seconds;
      if (row.status === 'failed') omittedFailures.push(row.id);
    }
  }
  if (results.inventory_complete !== true) gaps.push('CI result inventory is not certified complete');
  const eligible = !gaps.length && !omittedFailures.length;
  return { eligible_for_savings_estimate: eligible, evidence_gaps: gaps, unresolved_omitted_failures: omittedFailures,
    unknown_jobs_retained: unknown, observed_worker_seconds: total, potential_omitted_worker_seconds: saved,
    net_potential_savings_fraction: eligible && total ? Math.max(0, saved - plan.analysis_seconds) / total : null,
    failure_recall: null, actual_tests_skipped: 0,
    limitations: ['No causal failure attribution or recall claim.', 'Worker time is not pipeline latency or billing savings.'] };
}
