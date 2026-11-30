import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from '@relate/relate';
import { git } from '../inventory.js';
import { writeJSON } from '../planner.js';

export function writeImpact({ repo, folder, pr, trial, inputs }) {
  const { delta, composer, disabled, emptyDirectories } = inputs;
  const remote = 'https://github.com/goalgorilla/cablecar';
  const link = (file, line, revision = trial.head) => remote + '/blob/' + revision + '/' + file.split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line : '');
  const byPath = new Map(delta.files.map((file, index) => [file.path, 'file-' + index]));
  const nodes = new Map();
  const edges = new Map();
  function node(id, label, name, properties = {}) { nodes.set(id, { id, label, name, ...properties }); }
  function edge(from, type, to, properties = {}) { edges.set(JSON.stringify([from, type, to]), { from, type, to, ...properties }); }

  node('diff', 'Diff', 'PR #' + pr.number + ' diff', { base: trial.base, head: trial.head, url: remote + '/compare/' + trial.base + '...' + trial.head });
  for (const file of delta.files) {
    const name = path.basename(file.path);
    const caption = name === 'composer.json' ? (file.path.includes('/profiles/') ? 'Profile composer.json' : 'CMS composer.json') : name;
    node(byPath.get(file.path), 'ChangedFile', caption, { path: file.path, status: file.status, url: link(file.path, file.added[0]?.line) });
    edge('diff', file.status === 'Added' ? 'ADDED' : 'MODIFIED', byPath.get(file.path), { source: 'Git diff of exact revisions' });
  }
  if (composer) {
    for (const pkg of composer.packages) {
      const id = 'package:' + pkg.name;
      const url = link(composer.lock, pkg.line, pkg.revision);
      node(id, 'ComposerPackageChange', pkg.name, { before: pkg.before, after: pkg.after,
        beforeReference: pkg.beforeReference, afterReference: pkg.afterReference, url });
      edge(byPath.get(composer.lock), 'PACKAGE_CHANGED', id, { source: 'Composer package record comparison', url });
    }
    for (const requirement of composer.requirements) {
      const id = 'module:' + requirement.manifest;
      const url = link(requirement.manifest, requirement.line);
      node(id, 'ProjectModule', requirement.name, { manifest: requirement.manifest, descriptor: requirement.descriptor, url });
      edge('package:' + requirement.dependency, 'REQUIRED_BY', id, { constraint: requirement.constraint, source: 'Composer require', url });
    }
  }
  const dependencyEnds = new Map();
  const baseRuntime = trial.base_runtime;
  const runtimeSelected = baseRuntime?.tests.filter(test => test.decision === 'prioritize') ?? [];
  const matchedPaths = new Set(trial.decisions.flatMap(job => job.reasons.dependencyMatches.map(hit => hit.id)));
  for (const entry of trial.dependency_paths) {
    let previous = entry.seed.package ? 'package:' + entry.seed.package : byPath.get(entry.seed.file);
    for (const [index, step] of entry.steps.entries()) {
      const id = 'dependency:' + entry.id + ':' + index;
      const url = link(step.file, step.line);
      node(id, 'DependencyStep', step.name, { path: step.file, line: step.line, text: step.text, url });
      edge(previous, 'EVIDENCE_STEP', id, { source: 'Source-checked dependency evidence', url });
      previous = id;
    }
    dependencyEnds.set(entry.id, previous);
    if (entry.literals.length && !matchedPaths.has(entry.id)) {
      const id = 'unresolved:' + entry.id;
      node(id, 'Unresolved', 'Behat coverage unresolved', { searched: entry.literals });
      edge(previous, 'NO_FEATURE_MATCH', id, { source: 'No runnable Behat input matched the supplied references' });
    }
  }
  const playwright = trial.playwright;
  const playwrightSelected = playwright?.decision === 'prioritize';
  if (playwrightSelected) {
    const { test, trace_sha256 } = playwright;
    node('playwright-test', 'PlaywrightTest', 'RUN · ' + test.file, {
      title: test.title, project: test.project, line: test.line, temporary: test.temporary, trace_sha256,
      url: './' + encodeURIComponent(test.file)
    });
    for (const { id, route, request } of playwright.evidence) {
      const routeId = 'route:' + id;
      const requestId = 'request:' + JSON.stringify([request.method, request.path, request.status]);
      const url = link(route.file, route.line);
      node(routeId, 'HttpRoute', route.path, { path: route.file, line: route.line, url });
      node(requestId, 'ObservedRequest', request.method + ' ' + request.path + ' · ' + request.status, request);
      edge('dependency:' + id + ':' + route.step, 'DECLARES_ROUTE', routeId, { url });
      edge(routeId, 'MATCHED_REQUEST', requestId, { source: 'Relate matched the browser request path to the declared route' });
      edge(requestId, 'OBSERVED_IN', 'playwright-test', { source: 'Playwright browser trace' });
    }
  }
  if (runtimeSelected.length) {
    node('trace-base', 'TraceRevision', 'Base ' + baseRuntime.revision.slice(0, 8), {
      revision: baseRuntime.revision, collector: baseRuntime.collector, environment: baseRuntime.environment,
      url: remote + '/commit/' + baseRuntime.revision
    });
    for (const test of runtimeSelected) {
      node(test.key, 'RuntimeTest', 'RUN · ' + path.basename(test.file) + ':' + test.line, {
        runner: test.runner, path: test.file, line: test.line, title: test.title, blob: test.blob,
        artifact: test.artifact, artifact_sha256: test.artifact_sha256, url: link(test.file, test.line, baseRuntime.revision)
      });
      edge(test.key, 'RAN_AT', 'trace-base');
      for (const { id, route, request, coverage } of test.evidence) {
        if (coverage) {
          const coverageId = 'coverage:' + JSON.stringify([test.key, coverage.file]);
          const url = link(coverage.file, coverage.lines[0], baseRuntime.revision);
          node(coverageId, 'ObservedCoverage', path.basename(coverage.file) + ' · ' + coverage.lines.length + ' executed lines', {
            path: coverage.file, lines: coverage.lines, url
          });
          edge(byPath.get(coverage.file), 'MATCHED_COVERAGE', coverageId, { source: 'Relate matched the changed file to base line coverage' });
          edge(coverageId, 'OBSERVED_IN', test.key, { source: baseRuntime.collector });
          continue;
        }
        const routeId = 'route:' + id;
        const { followed_by, ...properties } = request;
        const requestId = 'request:' + JSON.stringify([test.key, request.method, request.path, request.status, followed_by?.path]);
        const source = route.source_artifact;
        const url = source ? null : link(route.file, route.line);
        node(routeId, 'HttpRoute', (route.method ? route.method + ' ' : '') + route.path, {
          path: route.path, line: route.line,
          ...(source ? { source_artifact: source.path, source_sha256: source.sha256 } : { source_file: route.file, url }),
          ...(route.operation ? { operation: route.operation, catalog_sha256: route.catalog_sha256 } : {})
        });
        const followLabel = followed_by ? ' → ' + followed_by.method + ' ' + followed_by.path + ' · ' + followed_by.status : '';
        node(requestId, 'ObservedRequest', request.method + ' ' + request.path + ' · ' + request.status + followLabel,
          { ...properties, ...(followed_by ? { follow_up_path: followed_by.path, follow_up_status: followed_by.status } : {}) });
        const declaration = source ? 'DECLARES_DEPENDENCY_ROUTE' : route.operation ? 'REGISTERS_ROUTE' : 'DECLARES_ROUTE';
        const provenance = source ? 'Reviewed dependency path and verified base source artifact' :
          route.operation ? 'Operation source and pinned base OpenAPI export' : 'Committed route declaration';
        edge('dependency:' + id + ':' + route.step, declaration, routeId, { source: provenance, ...(url ? { url } : {}) });
        edge(routeId, 'MATCHED_REQUEST', requestId, { source: 'Relate Cypher joined the route and request' });
        edge(requestId, 'OBSERVED_IN', test.key, { source: baseRuntime.collector });
      }
    }
  }
  const jobs = trial.decisions.map(job => ({
    name: job.id,
    direct: job.reasons.direct,
    current: job.reasons.lexical,
    packageMatches: job.reasons.packageMatches,
    dependencyMatches: job.reasons.dependencyMatches,
    runtime: job.reasons.runtime,
    git: job.reasons.historical,
    lockfileHistory: job.reasons.lockfileHistory,
    retain: job.reasons.retain,
    inputs: job.inputs,
    historyCoverage: job.evidence_coverage
  }));
  const hasEvidence = job => job.direct.length || job.current.length || job.packageMatches.length || job.dependencyMatches.length || job.git.length || job.runtime.length;
  const selected = jobs.filter(job => hasEvidence(job) || job.retain.length);
  assert.equal(selected.length, trial.counts.prioritized);
  const fallbackCount = selected.filter(job => job.retain.length && !hasEvidence(job)).length;
  if (fallbackCount) {
    node('fallback', 'Fallback', 'Retain ' + fallbackCount + ' jobs', { source: 'Conservative policy; see the job decisions for the affected scope' });
    edge('diff', 'RETAINS_BY_POLICY', 'fallback');
  }

  const groups = new Map();
  const runFiles = new Map();
  const termOrigins = new Map();
  for (const job of selected) {
    const dirs = new Set(job.inputs.map(path.posix.dirname));
    assert.equal(dirs.size, 1, 'Each selected Behat job binds one feature directory');
    const [directory] = dirs;
    const group = groups.get(directory) ?? { directory, jobs: [], selectedBy: new Set() };
    group.jobs.push(job.name);
    groups.set(directory, group);
    for (const file of job.inputs) {
      const entry = runFiles.get(file) ?? { path: file, jobs: [], evidence: new Map() };
      entry.jobs.push(job.name);
      for (const [kind, hits] of [['changed', job.direct], ['text', job.current], ['composer', job.packageMatches], ['dependency', job.dependencyMatches], ['git', job.git], ['runtime', job.runtime]]) {
        for (const { job: _job, ...hit } of hits.filter(hit => hit.file === file)) {
          const key = JSON.stringify([kind, hit]);
          entry.evidence.set(key, { kind, ...hit });
          group.selectedBy.add(file);
        }
      }
      runFiles.set(file, entry);
    }
  }
  for (const [file, item] of runFiles) {
    if (!item.evidence.size) continue;
    const featureId = 'feature:' + file;
    node(featureId, 'Feature', path.basename(file), { path: file, url: link(file) });
    for (const hit of item.evidence.values()) {
      if (hit.kind === 'changed') edge(byPath.get(file), 'CHANGED_TEST', featureId, { source: 'Git diff' });
      if (hit.kind === 'runtime') edge(hit.key, 'SOURCE_INPUT', featureId, { source: 'Identical base and head test input' });
      if (hit.kind === 'text') {
        if (!termOrigins.has(hit.anchor)) {
          const origins = delta.files.filter(file => file.path !== composer?.lock).flatMap(file => file.added.filter(line => line.terms.includes(hit.anchor))
            .map(line => ({ file: file.path, line: line.line, text: line.text.trim() })));
          assert.ok(origins.length, 'Every matched term has an added diff line');
          termOrigins.set(hit.anchor, origins);
        }
        const termId = 'term:' + hit.anchor;
        node(termId, 'DiffTerm', hit.anchor);
        for (const origin of termOrigins.get(hit.anchor)) {
          edge(byPath.get(origin.file), 'EXTRACTED', termId, { line: origin.line, text: origin.text, url: link(origin.file, origin.line) });
        }
        const line = hit.lines[0];
        edge(termId, hit.search === 'fulltext' ? 'FULLTEXT_MATCH' : 'LITERAL_MATCH', featureId, {
          match: line?.text.trim() ?? file, ...(line ? { line: line.line } : {}),
          ...(hit.score !== null ? { score: hit.score } : {}), url: link(file, line?.line), source: 'Relate text search'
        });
      }
      if (hit.kind === 'composer') {
        const line = hit.lines[0];
        edge('module:' + hit.manifest, 'REFERENCED_BY', featureId, {
          line: line.line, text: line.text, url: link(file, line.line), source: 'Relate literal match of quoted module identifier'
        });
      }
      if (hit.kind === 'dependency') {
        const line = hit.lines[0];
        edge(dependencyEnds.get(hit.id), 'REFERENCED_BY', featureId, { line: line.line, text: line.text, url: link(file, line.line), source: 'Relate literal match in test input' });
      }
      if (hit.kind === 'git') {
        edge(byPath.get(hit.seed), 'CO_CHANGED', featureId, {
          count: hit.count, commits: hit.commits.map(commit => commit.sha), source: 'Relate git-to-graph on base'
        });
        for (const commit of hit.commits) {
          const commitId = 'commit:' + commit.sha;
          if (!nodes.has(commitId)) {
            const date = git(repo, 'show', '-s', '--format=%cs', commit.sha).toString().trim();
            node(commitId, 'GitCommit', commit.sha.slice(0, 8), { date, subject: commit.subject, url: remote + '/commit/' + commit.sha });
          }
          edge(commitId, 'TOUCHED', byPath.get(hit.seed), { source: 'Relate git-to-graph' });
          edge(commitId, 'TOUCHED', featureId, { source: 'Relate git-to-graph' });
        }
      }
    }
  }
  for (const group of groups.values()) {
    if (!group.selectedBy.size) continue;
    const nodeId = 'run:' + group.directory;
    const name = group.directory.split('/').slice(-2).join('/');
    node(nodeId, 'Run', 'RUN · ' + name, { jobs: group.jobs, source: 'Regular and update jobs from the committed workflow' });
    for (const file of group.selectedBy) {
      edge('feature:' + file, 'SELECTS', nodeId, { source: 'CoRelate policy; feature bound through CableCar workflow' });
    }
  }

  const db = Database.open(':memory:');
  const conn = db.connect();
  function properties(item) {
    return '{' + Object.entries(item).map(([key, value]) => key + ': ' + JSON.stringify(value)).join(', ') + '}';
  }
  const statements = [
    ...[...nodes.values()].map(({ label, ...item }) => 'CREATE (:' + label + ' ' + properties(item) + ')'),
    ...[...edges.values()].map(({ from, to, type, ...item }) => {
      assert.ok(nodes.has(from) && nodes.has(to), 'Every relationship has both endpoints');
      return 'MATCH (a {id: ' + JSON.stringify(from) + '}), (b {id: ' + JSON.stringify(to) + '}) CREATE (a)-[:' + type + ' ' + properties(item) + ']->(b)';
    })
  ];
  for (const statement of statements) conn.query(statement);
  const query = 'MATCH (n) OPTIONAL MATCH (n)-[r]->(m) RETURN n, r, m';
  const graph = conn.query(query).graph();
  assert.equal(graph.nodes.length, nodes.size);
  assert.equal(graph.relationships.length, edges.size);
  fs.writeFileSync(folder + '/impact.cypher', [...statements, query].join(';\n') + ';\n');
  const files = [...runFiles.values()].map(file => ({ ...file, evidence: [...file.evidence.values()] })).sort((a, b) =>
    Number(Boolean(b.evidence.length)) - Number(Boolean(a.evidence.length)) || path.basename(a.path).localeCompare(path.basename(b.path)));
  writeJSON(folder + '/impact-view.json', {
    pr, delta, composer, disabled, emptyDirectories, fallbackCount, baseRuntime,
    trial: { counts: trial.counts, history: trial.history, history_coverage: trial.history_coverage, search_audit: trial.search_audit },
    jobs, files, playwright, termOrigins: Object.fromEntries(termOrigins),
    graph: { nodes: [...nodes.values()], edges: [...edges.values()] },
    remote
  });
  const matchedCount = files.filter(file => file.evidence.length).length;
  const manifest = [
    '# PR #' + pr.number + ' · Behat files in the run recommendation',
    '',
    selected.length + ' selected jobs cover ' + files.length + ' distinct feature files. Relate found evidence for ' + matchedCount +
      ' files. The other ' + (files.length - matchedCount) + ' are included by job membership or conservative retention.',
    '',
    'Both regular and update variants are included for each listed file. The selection is a recommendation and no tests were executed.',
    '',
    '## Files matched by evidence'
  ];
  for (const file of files.filter(file => file.evidence.length)) {
    manifest.push('', '- [' + path.basename(file.path) + '](' + link(file.path) + ')');
    for (const hit of file.evidence) {
      if (hit.kind === 'text') {
        const sources = termOrigins.get(hit.anchor).map(origin => '[' + path.basename(origin.file) + ':' + origin.line + '](' + link(origin.file, origin.line) + ')').join(', ');
        manifest.push('  - Current text matches `' + hit.anchor + '`' + (hit.lines[0] ? ' at [line ' + hit.lines[0].line + '](' + link(file.path, hit.lines[0].line) + ')' : '') + '. Diff sources are ' + sources + '.');
      }
      if (hit.kind === 'git') {
        const history = hit.commits.map(commit => '[' + commit.sha.slice(0, 8) + '](' + remote + '/commit/' + commit.sha + ')').join(', ');
        manifest.push('  - Co-changed with [' + path.basename(hit.seed) + '](' + link(hit.seed) + ') in ' + history + '.');
      }
      if (hit.kind === 'composer') {
        const source = link(hit.lock, hit.lockLine, hit.lockRevision);
        manifest.push('  - [`' + hit.package + '`](' + source + ') is required by [`' + hit.module + '`](' +
          link(hit.manifest, hit.manifestLine) + '), which the test references at [line ' + hit.lines[0].line + '](' + link(file.path, hit.lines[0].line) + ').');
      }
      if (hit.kind === 'dependency') {
        const steps = hit.steps.map(step => '[' + step.name + '](' + link(step.file, step.line) + ')');
        manifest.push('  - ' + [...steps, '[Feature line ' + hit.lines[0].line + '](' + link(file.path, hit.lines[0].line) + ')'].join(' → '));
      }
      if (hit.kind === 'changed') manifest.push('  - The feature file itself changed.');
      if (hit.kind === 'runtime') manifest.push('  - A [base trace for this scenario](' + link(file.path, hit.line, baseRuntime.revision) + ') matched a changed file or a source-backed route.');
    }
  }
  manifest.push('', '## Other files in the recommended jobs', '');
  for (const file of files.filter(file => !file.evidence.length)) manifest.push('- [' + path.basename(file.path) + '](' + link(file.path) + ')');
  if (playwright) {
    manifest.push('', '## Playwright trace', '',
      (playwrightSelected ? 'RUN · ' : 'NO SIGNAL · ') + '[' + playwright.test.file + '](./' + encodeURIComponent(playwright.test.file) + ') · ' +
      playwright.test.project + ' · line ' + playwright.test.line);
    for (const { route, request } of playwright.evidence) {
      manifest.push('- The trace recorded `' + request.method + ' ' + request.path + '` (HTTP ' + request.status +
        '). Relate matched it to [`' + route.path + '`](' + link(route.file, route.line) + ').');
    }
  }
  if (baseRuntime) {
    manifest.push('', '## Existing tests selected from base traces', '',
      runtimeSelected.length + ' of ' + baseRuntime.tests.length + ' traced cases matched changed files or source-backed routes.', '');
    for (const test of runtimeSelected) {
      manifest.push('- RUN · [' + test.file + ':' + test.line + '](' + link(test.file, test.line, baseRuntime.revision) + ') · ' + test.runner);
      for (const { route, request, coverage } of test.evidence) {
        if (coverage) {
          manifest.push('  - The base test executed ' + coverage.lines.length + ' lines in changed file [' + coverage.file + '](' +
            link(coverage.file, coverage.lines[0], baseRuntime.revision) + ').');
          continue;
        }
        const follow = request.followed_by ? ' after observing GET `' + request.followed_by.path + '` (HTTP ' + request.followed_by.status + ')' : '';
        const declaration = route.source_artifact ? '`' + route.path + '` in `' + route.source_artifact.path + ':' + route.line + '`' :
          '[`' + route.path + '`](' + link(route.file, route.line) + ')';
        manifest.push('  - `' + request.method + ' ' + request.path + '` (HTTP ' + request.status + ') matched ' + declaration + follow + '.');
      }
    }
  }
  fs.writeFileSync(folder + '/run-files.md', manifest.join('\n') + '\n');
  const summary = { jobs: selected.length, files: files.length, evidence_files: matchedCount, fallback_only_jobs: fallbackCount,
    ...(playwright ? { playwright_tests: Number(playwrightSelected) } : {}),
    ...(baseRuntime ? { base_trace_tests: runtimeSelected.length, traced_tests: baseRuntime.tests.length, base_trace_jobs: trial.counts.base_trace_jobs } : {}),
    no_signal_jobs: jobs.length - selected.length, disabled_files: disabled.length, graph_nodes: graph.nodes.length, graph_relationships: graph.relationships.length };
  writeJSON(folder + '/run-files.json', { pr, base: trial.base, head: trial.head,
    scope: baseRuntime ? 'CableCar CMS Behat and existing tests with supplied base traces' :
      playwright ? 'CableCar CMS Behat and supplied Playwright trace' : 'CableCar CMS Behat',
    full_ci_required: true, summary, files, disabled, ...(playwright ? { playwright } : {}),
    ...(baseRuntime ? { base_runtime: baseRuntime } : {}) });
  return summary;
}
