import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checksum, digest, matches, validateConfig } from './config.js';
import { inventory } from './inventory.js';
import { markdown, html } from './report.js';
import { turboTraceEvidence } from './turbo-trace.js';

export const key = (revision, kind, name) => JSON.stringify([revision, kind, name]);
export function facts(inventories, config) {
  const nodes = [], edges = [];
  const provenance = `reviewed-config:${digest(config)}`;
  for (const [revision, inv] of Object.entries(inventories)) {
    const node = (kind, name, blob = '', mode = '') => nodes.push({ key: key(revision, kind, name), kind, name, revision, blob, mode });
    const edge = (aKind, a, bKind, b, pointer) => edges.push({ source: key(revision, aKind, a), target: key(revision, bKind, b), evidence: `${provenance}#${pointer}` });
    for (const [file, fact] of Object.entries(inv.files)) node('file', file, fact.blob, fact.mode);
    for (const [name, component] of Object.entries(config.components)) {
      node('component', name);
      for (const file of Object.keys(inv.files)) if (matches(file, component.inputs)) edge('component', name, 'file', file, `/components/${name}/inputs`);
      for (const dep of component.depends_on ?? []) edge('component', name, 'component', dep, `/components/${name}/depends_on`);
    }
    for (const [name, task] of Object.entries(config.tasks)) {
      node('task', name);
      for (const dep of task.components ?? []) edge('task', name, 'component', dep, `/tasks/${name}/components`);
      for (const file of Object.keys(inv.files)) if (matches(file, task.inputs)) edge('task', name, 'file', file, `/tasks/${name}/inputs`);
      for (const dep of task.requires ?? []) edge('task', name, 'task', dep, `/tasks/${name}/requires`);
    }
  }
  return { nodes, edges };
}

export function plan({ repo, base, head = 'HEAD', config, output, budget = 100000, turboTrace }) {
  const start = performance.now();
  config = validateConfig(config);
  if (!Number.isSafeInteger(budget) || budget < 0) throw new Error('budget must be a nonnegative integer');
  if (fs.existsSync(output)) throw new Error('output exists; choose a new immutable snapshot directory');
  const inventories = { base: inventory(repo, base), head: inventory(repo, head) };
  const changed = [...new Set([...Object.keys(inventories.base.files), ...Object.keys(inventories.head.files)])]
    .filter(p => JSON.stringify(inventories.base.files[p]) !== JSON.stringify(inventories.head.files[p])).sort();
  const trace = turboTrace === undefined ? undefined : turboTraceEvidence(turboTrace, inventories, changed);
  const turboEdges = trace?.edges.map(edge => ({
    source: key('head', 'file', edge.test), target: key('head', 'file', edge.source), evidence: edge.evidence,
  }));
  const graphFacts = facts(inventories, config);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.corelate-'));
  try {
    const seeds = Object.entries(inventories).flatMap(([revision, inv]) => changed.filter(p => Object.hasOwn(inv.files, p)).map(p => key(revision, 'file', p)));
    writeJSON(path.join(staging, 'import.json'), { ...graphFacts, seeds, budget, turboEdges });
    execFileSync(process.execPath, [fileURLToPath(new URL('./store-worker.js', import.meta.url)), path.resolve(staging)], { timeout: 300000, maxBuffer: 4 * 1024 * 1024 });
    const traversal = readJSON(path.join(staging, 'traversal.json'));
    const graph = readJSON(path.join(staging, 'graph.json'));
    fs.unlinkSync(path.join(staging, 'import.json'));
    fs.unlinkSync(path.join(staging, 'traversal.json'));
    const unresolved = [];
    const globalChanges = changed.filter(p => matches(p, config.global_inputs));
    for (const file of changed) {
      // A lint task matching a file is not a claim about behavioral ownership.
      if (!Object.values(config.components).some(c => matches(file, c.inputs)) && !globalChanges.includes(file)) {
        unresolved.push({ path: file, reason: 'no reviewed component owner' });
      }
      if (Object.values(inventories).some(inv => ['120000', '160000'].includes(inv.files[file]?.mode))) {
        unresolved.push({ path: file, reason: 'symlink or submodule input is unresolved' });
      }
    }
    const fallback = [];
    if (!config.inventory_complete) fallback.push('task inventory is not certified complete');
    if (unresolved.length) fallback.push('changed inputs have unresolved ownership');
    if (globalChanges.length) fallback.push(`global inputs changed: ${globalChanges.join(', ')}`);
    if (!traversal.complete) fallback.push('graph traversal budget exhausted');
    const tasks = Object.create(null);
    for (const name of Object.keys(config.tasks).sort()) {
      const task = config.tasks[name];
      const reasons = fallback.map(message => ({ kind: 'fallback', message }));
      if (!task.complete) reasons.push({ kind: 'uncertainty', message: 'task dependency boundary is incomplete' });
      if (task.always_run) reasons.push({ kind: 'policy', message: 'always_run' });
      for (const revision of Object.keys(inventories)) {
        const k = key(revision, 'task', name);
        if (Object.hasOwn(traversal.paths, k)) reasons.push({ kind: 'dependency', revision, path: traversal.paths[k] });
      }
      for (const tracePath of traversal.turboPaths[key('head', 'task', name)] ?? []) {
        reasons.push({ kind: 'turbo_trace', revision: 'head', path: tracePath });
      }
      tasks[name] = { ...task, decision: reasons.length ? 'run' : 'would_skip', reasons };
      if (!reasons.length) reasons.push({ kind: 'omission', message: 'no changed input reaches this task within the reviewed complete boundary' });
    }
    // Retain prerequisites and whole execution units, including transitive additions.
    let added;
    do {
      added = false;
      for (const [name, task] of Object.entries(tasks)) {
        if (task.decision !== 'run') continue;
        const peers = new Set(task.requires ?? []);
        if (task.job) for (const [peer, other] of Object.entries(tasks)) if (other.job === task.job) peers.add(peer);
        for (const peer of peers) if (tasks[peer].decision !== 'run') {
          tasks[peer].decision = 'run';
          tasks[peer].reasons = tasks[peer].reasons.filter(r => r.kind !== 'omission');
          tasks[peer].reasons.push({ kind: 'execution', message: `required by or shares whole job with ${name}` });
          added = true;
        }
      }
    } while (added);
    const identity = inv => ({ commit: inv.commit, tree: inv.tree });
    const result = { schema_version: 1, policy_version: 'shadow-v1', tool_version: '0.1.0', mode: 'shadow', status: 'ready',
      repository: path.resolve(repo), base: identity(inventories.base), head: identity(inventories.head), tested_tree: inventories.head.tree,
      config_digest: digest(config), graph_digest: digest(graph), changed_files: changed, unresolved, tasks,
      inventory: Object.fromEntries(Object.entries(inventories).map(([r, inv]) => [r, Object.keys(inv.files).length])),
      graph: { ...traversal.counts, queries: traversal.queries, traversal_complete: traversal.complete },
      result_reuse: false, full_ci_required: true, analysis_seconds: Math.round((performance.now() - start) / 100) / 10 };
    if (trace) {
      result.turbo_trace = { ...trace.summary, matched_tasks: Object.keys(traversal.turboPaths).length };
      writeJSON(path.join(staging, 'turbo-trace.json'), turboTrace);
    }
    writeJSON(path.join(staging, 'plan.json'), result);
    writeJSON(path.join(staging, 'config.json'), config);
    fs.writeFileSync(path.join(staging, 'summary.md'), markdown(result));
    fs.writeFileSync(path.join(staging, 'report.html'), html(result, graph));
    publish(staging, output);
    return result;
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
export function writeJSON(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); }
export function readJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
export function publish(staging, output, kind = 'plan') {
  const files = Object.fromEntries(fs.readdirSync(staging).filter(n => fs.statSync(path.join(staging, n)).isFile()).map(n => [n, checksum(fs.readFileSync(path.join(staging, n)))]));
  writeJSON(path.join(staging, 'manifest.json'), { schema_version: 1, kind, status: 'ready', files });
  if (fs.existsSync(output)) throw new Error('output already exists');
  fs.renameSync(staging, output);
}
export function verify(directory) {
  const manifest = readJSON(path.join(directory, 'manifest.json'));
  const required = manifest.kind === 'cablecar-impact'
    ? ['pr.json', 'jobs.json', 'anchors.json', 'impact.html', 'impact.cypher', 'impact-view.json', 'run-files.md', 'run-files.json']
    : manifest.kind === 'ci-shadow'
    ? ['plan.json', 'github-matrices.json', 'github-workflow.yml', 'buildkite-pipeline.json']
    : manifest.kind === 'enrichment-trial'
    ? ['trial.json', 'trial.rl', 'signals.json', 'input.json', 'report.html']
    : manifest.kind === 'git-enrichment'
    ? ['receipt.json', 'history.rl', 'evidence.json', 'report.html']
    : ['plan.json', 'graph.rl', 'graph.json', 'config.json', 'report.html', 'summary.md'];
  if (manifest.status !== 'ready' || !required.every(n => Object.hasOwn(manifest.files ?? {}, n))) throw new Error('snapshot manifest is incomplete');
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (name === '.' || name === '..' || path.basename(name) !== name || checksum(fs.readFileSync(path.join(directory, name))) !== expected) throw new Error(`snapshot checksum mismatch: ${name}`);
  }
  if (manifest.kind === 'plan' || manifest.kind === undefined) {
    const trace = readJSON(path.join(directory, 'plan.json')).turbo_trace;
    if (trace && (!Object.hasOwn(manifest.files, 'turbo-trace.json') ||
        digest(readJSON(path.join(directory, 'turbo-trace.json'))) !== trace.receipt_digest)) {
      throw new Error('snapshot Turbo trace receipt is missing or mismatched');
    }
  }
  if (manifest.kind === 'cablecar-impact') {
    verify(path.join(directory, 'trial'));
    if (fs.existsSync(path.join(directory, 'history'))) verify(path.join(directory, 'history'));
  }
  return manifest;
}
