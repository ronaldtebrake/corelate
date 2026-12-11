import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventory, readBlobs } from './inventory.js';
import { checksum, digest } from './config.js';
import { readJSON, writeJSON, publish, verify } from './planner.js';
import { dependencyPaths, routeDeclarationMatches } from './dependencies.js';
import { readBaseTraces } from './base-traces.js';
import { drupalComposerFacts } from './drupal-composer.js';

// Deliberately separate from plan(): proposed omissions do not authorize CI skipping.
export function trial({ repo, base, head, jobs, anchors, composer: suppliedComposer, dependencies = null, playwright = null, baseTraces, history, output, anchorSource = 'explicit literal anchors' }) {
  if (fs.existsSync(output)) throw new Error('output exists');
  const baseInv = inventory(repo, base), headInv = inventory(repo, head);
  verify(history);
  const historyReceipt = readJSON(path.join(history, 'receipt.json'));
  if (historyReceipt.commit !== baseInv.commit) throw new Error('history must be pinned to comparison base to prevent PR evidence leakage');
  if (!Array.isArray(anchors) || anchors.some(a => typeof a !== 'string' || !/^[a-zA-Z0-9_/-]+$/.test(a))) throw new Error('provide a list of literal search anchors');
  if (!Array.isArray(jobs) || !jobs.length || new Set(jobs.map(j => j.id)).size !== jobs.length) throw new Error('job IDs must be unique');
  for (const job of jobs) {
    if (typeof job.id !== 'string' || !job.id || !Array.isArray(job.inputs) || job.inputs.some(p => typeof p !== 'string')) {
      throw new Error('each job needs an ID and input paths');
    }
    if (job.runner !== undefined && (typeof job.runner !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(job.runner))) {
      throw new Error('job runner must be a lowercase runner identifier');
    }
  }
  const changed = [...new Set([...Object.keys(baseInv.files), ...Object.keys(headInv.files)])].filter(p => baseInv.files[p]?.blob !== headInv.files[p]?.blob || baseInv.files[p]?.mode !== headInv.files[p]?.mode).sort();
  const composer = suppliedComposer === undefined ? drupalComposerFacts(repo, baseInv, headInv, changed) : suppliedComposer;
  const paths = dependencyPaths(repo, headInv, dependencies, changed, composer);
  const baseRuntime = baseTraces ? readBaseTraces(repo, baseInv, headInv, baseTraces) : null;
  if (baseRuntime) {
    for (const { route } of paths) {
      if (!route) continue;
      if (route.source_artifact) {
        const declaration = baseRuntime.sourceArtifact(route.source_artifact).split('\n')[route.line - 1];
        if (!routeDeclarationMatches(route, declaration)) throw new Error('dependency route does not match its base source artifact');
        route.unchanged_at_base = true;
        continue;
      }
      route.unchanged_at_base = baseInv.files[route.file]?.blob === headInv.files[route.file].blob;
      if (route.base_line !== undefined) {
        const source = baseInv.files[route.file];
        if (source?.kind !== 'blob' || !['100644', '100755'].includes(source.mode) ||
            !routeDeclarationMatches(route, readBlobs(repo, [source.blob])[0].toString('utf8').split('\n')[route.base_line - 1])) {
          throw new Error('dependency route does not match its base declaration: ' + route.file + ':' + route.base_line);
        }
        route.unchanged_at_base = true;
      }
      if (route.kind === 'generated') {
        const operation = baseRuntime.catalog?.paths[route.path]?.[route.method.toLowerCase()];
        route.catalog_verified = Boolean(operation?.operationId === route.operation);
        if (route.catalog_verified) route.catalog_sha256 = baseRuntime.catalog.artifact_sha256;
      }
    }
  }
  const runtimeReceipt = baseRuntime && { revision: baseRuntime.revision, collector: baseRuntime.collector,
    environment: baseRuntime.environment, tests: baseRuntime.tests };
  const byPathId = new Map(paths.map(entry => [entry.id, entry]));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.trial-'));
  const start = performance.now();
  try {
    // SDK has no close; let a child release the copied native graph before publication.
    fs.copyFileSync(path.join(history, 'history.rl'), path.join(staging, 'trial.rl'));
    writeJSON(path.join(staging, 'input.json'), { repo: path.resolve(repo), base: baseInv.commit, head: headInv.commit, jobs, anchors, changed, historyReceipt, composer, paths, playwright, baseRuntime: runtimeReceipt });
    execFileSync(process.execPath, [fileURLToPath(new URL('./trial-worker.js', import.meta.url)), path.resolve(staging)], { timeout: 300000, maxBuffer: 4 * 1024 * 1024 });
    const signals = readJSON(path.join(staging, 'signals.json'));
    const routeEvidence = ({ id, follow_path, follow_status, ...request }) => {
      const { pattern: _pattern, unchanged_at_base: _unchanged, ...route } = byPathId.get(id).route;
      if (follow_path) request.followed_by = { method: 'GET', path: follow_path, status: follow_status };
      return { id, route, request };
    };
    const runtimeTests = baseRuntime?.tests.map(test => {
      const evidence = signals.baseMatches.filter(hit => hit.key === test.key).map(({ key: _key, ...hit }) => routeEvidence(hit));
      for (const { key, file, lines } of signals.baseCoverageMatches) {
        if (key === test.key) evidence.push({ coverage: { file, lines } });
      }
      return { ...test, decision: evidence.length ? 'prioritize' : 'no_signal', evidence,
        jobs: signals.baseBindings.filter(hit => hit.key === test.key).map(hit => hit.job) };
    }) ?? [];
    const uncertainChanges = changed.filter(p => !headInv.files[p] || ['120000', '160000'].includes(headInv.files[p]?.mode) || baseInv.files[p]?.mode === '160000' || baseInv.files[p]?.mode === '120000');
    const decisions = jobs.map(job => {
      const direct = signals.direct.filter(s => s.job === job.id);
      const lexical = signals.lexical.filter(s => s.job === job.id);
      const packageMatches = signals.packageMatches.filter(s => s.job === job.id);
      const dependencyMatches = signals.dependencyMatches.filter(s => s.job === job.id).map(hit => ({ ...hit, ...byPathId.get(hit.id) }));
      const runtime = runtimeTests.filter(test => test.evidence.length && test.jobs.includes(job.id)).map(({ key, file, line }) => ({ key, file, line }));
      const historical = signals.historical.filter(s => s.job === job.id && s.seed !== composer?.lock);
      const lockfileHistory = signals.historical.filter(s => s.job === job.id && s.seed === composer?.lock);
      const coverage = signals.jobHistory.find(s => s.job === job.id);
      const retain = [];
      if (!job.inputs.length || job.binding_complete !== true) retain.push('execution unit lacks a complete reviewed file binding');
      if (job.inputs.some(p => signals.rejected_files.includes(p))) retain.push('input was not indexed');
      if (job.always_run) retain.push('setup, quality check, prerequisite or explicit retention');
      if (uncertainChanges.length) retain.push('deleted or special-mode changed input requires conservative retention');
      const baseline = direct.length > 0 || retain.length > 0;
      const selected = baseline || lexical.length > 0 || packageMatches.length > 0 || dependencyMatches.length > 0 || historical.length > 0 || runtime.length > 0;
      return { ...job, decision: selected ? 'prioritize' : 'propose_omit', baseline_selected: baseline,
        evidence_coverage: { bound_files: job.inputs.length, historical_files: coverage?.files ?? 0, historical_commits: coverage?.commits ?? 0 },
        reasons: { direct, lexical, packageMatches, dependencyMatches, historical, lockfileHistory, retain, runtime,
          omission: selected ? null : 'No changed member, runtime dependency path, literal text match, or eligible one-hop co-change. Impact remains unknown.' },
        omission_validated: false };
    });
    const count = predicate => decisions.filter(predicate).length;
    const result = { schema_version: 1, mode: 'experimental-prioritization', full_ci_required: true, selection_authority: false,
      base: baseInv.commit, head: headInv.commit, changed_files: changed, anchors, anchor_source: anchorSource,
      jobs_digest: digest(jobs), history_digest: checksum(fs.readFileSync(path.join(history, 'history.rl'))),
      history: { commit: historyReceipt.commit, commits: historyReceipt.commits, max_changeset: historyReceipt.max_changeset },
      counts: { total: jobs.length, changed_test_baseline: count(j => j.baseline_selected), prioritized: count(j => j.decision === 'prioritize'), proposed_omitted: count(j => j.decision === 'propose_omit'),
        text_only: count(j => j.baseline_selected || j.reasons.lexical.length), git_only: count(j => j.baseline_selected || j.reasons.historical.length), unique_git_additions_over_text: count(j => !j.baseline_selected && !j.reasons.lexical.length && !j.reasons.packageMatches.length && !j.reasons.dependencyMatches.length && j.reasons.historical.length),
        package_matches: count(j => j.reasons.packageMatches.length), dependency_matches: count(j => j.reasons.dependencyMatches.length), lockfile_history_context: count(j => j.reasons.lockfileHistory.length),
        added_by_enrichment: count(j => !j.baseline_selected && j.decision === 'prioritize'), lexical_additions: count(j => !j.baseline_selected && j.reasons.lexical.length), history_additions: count(j => !j.baseline_selected && j.reasons.historical.length),
        ...(baseRuntime ? { base_trace_jobs: count(j => j.reasons.runtime.length), base_trace_tests: runtimeTests.filter(test => test.evidence.length).length } : {}) },
      history_coverage: signals.historyCoverage, search_audit: signals.searchAudit, composer, dependency_paths: paths,
      playwright: playwright ? {
        test: playwright.test, trace_sha256: playwright.archive_sha256, requests_considered: playwright.requests.length,
        decision: signals.runtimeMatches.length ? 'prioritize' : 'no_signal',
        evidence: signals.runtimeMatches.map(routeEvidence)
      } : null,
      ...(runtimeReceipt ? { base_runtime: { ...runtimeReceipt, tests: runtimeTests } } : {}),
      indexed_files: signals.indexed_files, analysis_seconds: (performance.now() - start) / 1000, decisions,
      limitations: ['Exploratory selection using literal anchors. Dependency coverage remains unproven.',
        'Text mentions and historical co-change are positive hints. Absence is not coverage completeness.',
        'One-hop co-change only; merge commits and large-commit pairs are omitted by the importer.',
        'Composer evidence joins changed package records to direct manifest requirements and quoted module references in runnable files.',
        'Supplied dependency paths are source-checked at the comparison head and matched to test inputs by literal references.',
        'Imported Playwright traces can corroborate supplied route dependencies for their exact tests.',
        ...(baseRuntime ? ['Base trace receipts attribute requests and executed source lines to unchanged tests. Coverage matches at file granularity. Unobserved behavior remains unknown.'] : []),
        'No PHP parsing, symbol resolution, or Behat step mapping.',
        'Only declared CI units are evaluated; unlisted units remain retained. No duration or safety savings claim.'] };
    writeJSON(path.join(staging, 'trial.json'), result);
    const payload = JSON.stringify(result).replaceAll('<', '\\u003c');
    fs.writeFileSync(path.join(staging, 'report.html'), `<!doctype html><meta charset="utf-8"><title>CoRelate enrichment experiment</title>
<style>body{font:16px system-ui;margin:2rem;background:#101d29;color:#e0ecee}h1{color:#5ddac6}input,select{font:inherit;padding:.7rem;margin:.4rem}summary{padding:.7rem;cursor:pointer}details{border-bottom:1px solid #416070}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:1rem}a{color:#5ddac6}</style>
<h1>PR enrichment experiment</h1><p>Proposed omissions for review · Full CI required · No execution authority</p><pre id="counts"></pre>
<input id="filter" placeholder="Filter job names"><select id="decision"><option value="">All decisions</option><option>prioritize</option><option>propose_omit</option><option value="added">Added by enrichment</option></select><div id="jobs"></div>
<h2>Evidence limits</h2><pre id="limits"></pre><script id="data" type="application/json">${payload}</script><script>
const data=JSON.parse(document.getElementById('data').textContent);const el=id=>document.getElementById(id);el('counts').textContent=JSON.stringify(data.counts,null,2);el('limits').textContent=JSON.stringify({anchors:data.anchors,history:data.history,coverage:data.history_coverage,limitations:data.limitations},null,2);
function render(){el('jobs').replaceChildren();for(const job of data.decisions){const mode=el('decision').value;if(!job.id.toLowerCase().includes(el('filter').value.toLowerCase()))continue;if(mode==='added'?(job.baseline_selected||job.decision!=='prioritize'):(mode&&job.decision!==mode))continue;let detail=document.createElement('details'),title=document.createElement('summary'),body=document.createElement('pre');title.textContent=job.decision.toUpperCase()+' · '+job.id;body.textContent=JSON.stringify(job,null,2);detail.append(title,body);el('jobs').append(detail)}}el('filter').oninput=render;el('decision').onchange=render;render();</script>`);
    publish(staging, output, 'enrichment-trial');
    return result;
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
