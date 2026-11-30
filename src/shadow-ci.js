import fs from 'node:fs';
import path from 'node:path';
import { checksum, digest } from './config.js';
import { cableCarInputs, readShadowWorkflow } from './cablecar/inputs.js';
import { git } from './inventory.js';
import { publish, readJSON, verify, writeJSON } from './planner.js';
import { projectBuildkite } from './shadow-buildkite.js';
import { projectGitHub } from './shadow-github.js';

export function dependencyWaves(tasks) {
  const pending = new Map(tasks.map(task => [task.id, task.requires]));
  if (pending.size !== tasks.length) throw new Error('shadow task IDs must be unique');
  const done = new Set();
  const waves = [];
  while (pending.size) {
    const ready = [...pending].filter(([, requires]) => requires.every(id => done.has(id))).map(([id]) => id).sort();
    if (!ready.length) throw new Error('shadow tasks contain a dependency cycle or missing prerequisite');
    waves.push(ready);
    for (const id of ready) {
      pending.delete(id);
      done.add(id);
    }
  }
  return waves;
}

function revision(repo, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('shadow analysis requires exact Git commit IDs');
  return { commit, tree: git(repo, 'rev-parse', '--verify', '--end-of-options', commit + '^{tree}').toString().trim() };
}

export function cableCarShadowPlan({ snapshot, mirror }) {
  const manifest = verify(snapshot);
  if (manifest.kind !== 'cablecar-impact') throw new Error('shadow-ci requires a verified cablecar snapshot');
  const trialManifest = verify(path.join(snapshot, 'trial'));
  const pr = readJSON(path.join(snapshot, 'pr.json'));
  const trial = readJSON(path.join(snapshot, 'trial', 'trial.json'));
  if (!Number.isSafeInteger(pr.number) || pr.number < 1 || trial.base !== pr.base || trial.head !== pr.head ||
      trial.full_ci_required !== true || trial.selection_authority !== false) {
    throw new Error('CableCar trial and PR revisions or shadow policy differ');
  }
  const base = revision(mirror, pr.base), head = revision(mirror, pr.head);
  const input = cableCarInputs(mirror, base.commit, head.commit);
  const jobs = readJSON(path.join(snapshot, 'jobs.json'));
  if (trial.jobs_digest !== digest(jobs) || trial.jobs_digest !== digest(input.jobs) || input.emptyDirectories.length) {
    throw new Error('CableCar shadow workflow does not match the full analyzed Behat discovery matrix');
  }
  const decisions = new Map(trial.decisions.map(decision => [decision.id, decision]));
  if (decisions.size !== jobs.length || trial.decisions.length !== jobs.length) throw new Error('CableCar trial job inventory mismatch');
  const workflow = readShadowWorkflow(input.workflowSource);
  const inScope = new Set(workflow.prerequisites);
  const prerequisites = job => workflow.needs[job].filter(id => inScope.has(id));
  const external = job => workflow.needs[job].filter(id => !inScope.has(id));
  const tasks = workflow.prerequisites.map(job => ({
    id: job, label: job, kind: 'prerequisite', requires: prerequisites(job), external_requires: external(job),
    recommendation: 'retain', binding: { workflow: workflow.path, job }
  }));
  for (const job of jobs) {
    const decision = decisions.get(job.id);
    if (!decision || !['prioritize', 'propose_omit'].includes(decision.decision) || digest(decision.inputs) !== digest(job.inputs)) {
      throw new Error('CableCar trial has an invalid decision or test binding: ' + job.id);
    }
    const binding = input.bindings.get(job.id);
    const reasons = ['direct', 'lexical', 'packageMatches', 'dependencyMatches', 'historical', 'runtime', 'retain']
      .filter(key => decision.reasons[key]?.length);
    const recommendation = decision.decision === 'propose_omit' ? 'no_signal' :
      reasons.some(reason => reason !== 'retain') ? 'prioritize' : 'retain';
    tasks.push({ id: 'behat-' + digest([binding.job, binding.feature, binding.update]).slice(0, 20),
      label: job.id, kind: 'behat', requires: prerequisites(binding.job), external_requires: external(binding.job),
      recommendation, binding, inputs: job.inputs, reasons, evidence: job.evidence });
  }
  const observations = trial.base_runtime?.tests.map(({ runner, file, line, title, decision, evidence }) => ({
    runner, file, line, title, recommendation: decision, evidence
  })) ?? [];
  const play = workflow.playwright;
  const behat = tasks.filter(task => task.kind === 'behat');
  return {
    schema_version: 1, mode: 'shadow', execution_authority: false, full_ci_required: true, result_reuse: false,
    repository: 'goalgorilla/cablecar', pull_request: pr.number, revision: { base, head },
    analysis: { engine: 'Relate JavaScript SDK', snapshot_sha256: checksum(fs.readFileSync(path.join(snapshot, 'manifest.json'))),
      trial_sha256: trialManifest.files['trial.json'], graph_sha256: manifest.files['impact.cypher'] },
    counts: { behat: behat.length, prioritized_behat: behat.filter(task => task.recommendation === 'prioritize').length,
      retained_behat: behat.filter(task => task.recommendation === 'retain').length,
      no_signal_behat: behat.filter(task => task.recommendation === 'no_signal').length,
      prerequisite_groups: workflow.prerequisites.length, playwright_shards_in_existing_ci: play.shards.length,
      prioritized_base_cases: observations.filter(test => test.recommendation === 'prioritize').length },
    tasks, waves: dependencyWaves(tasks),
    existing_ci: { keep_full_workflow: true, playwright: { workflow: workflow.path, job: play.job,
      shards: play.shards, needs: workflow.needs[play.job], line: play.line } },
    base_observations: observations
  };
}

export function shadowCI({ snapshot, mirror, output }) {
  output = path.resolve(output);
  if (fs.existsSync(output)) throw new Error('output exists; choose a fresh --output directory');
  const plan = cableCarShadowPlan({ snapshot, mirror });
  const planDigest = digest(plan);
  const github = projectGitHub(plan, planDigest);
  const buildkite = projectBuildkite(plan, planDigest);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.shadow-ci-'));
  try {
    writeJSON(path.join(staging, 'plan.json'), plan);
    writeJSON(path.join(staging, 'github-matrices.json'), github.matrices);
    fs.writeFileSync(path.join(staging, 'github-workflow.yml'), github.workflow);
    writeJSON(path.join(staging, 'buildkite-pipeline.json'), buildkite);
    publish(staging, output, 'ci-shadow');
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { plan_sha256: planDigest, revision: plan.revision, full_ci_required: true, counts: plan.counts,
    plan: path.join(output, 'plan.json'), github_workflow: path.join(output, 'github-workflow.yml'),
    github_matrices: path.join(output, 'github-matrices.json'), buildkite_pipeline: path.join(output, 'buildkite-pipeline.json') };
}
