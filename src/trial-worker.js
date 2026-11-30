// Experimental prioritization only. All native handles die with this worker.
import fs from 'node:fs';
import path from 'node:path';
import { Database } from '@relate/relate';
import { inventory, readBlobs } from './inventory.js';
import { readJSON, writeJSON } from './planner.js';

const directory = process.argv[2];
const input = readJSON(path.join(directory, 'input.json'));
const { repo, head, jobs, anchors, changed, historyReceipt, composer, paths, playwright, baseRuntime } = input;
const db = Database.open(path.join(directory, 'trial.rl'));
const conn = db.connect();
conn.setStatementTimeout(60000);
const inv = inventory(repo, head);
const wanted = [...new Set(jobs.flatMap(j => j.inputs ?? []))].sort();
// Batch-read immutable blob contents; no source parsing or application execution.
const available = wanted.filter(p => inv.files[p]?.kind === 'blob' && ['100644', '100755'].includes(inv.files[p].mode));
const blobs = readBlobs(repo, available.map(p => inv.files[p].blob));
const documents = [], rejected = [];
for (const [index, name] of available.entries()) {
  const bytes = blobs[index];
  if (bytes.length > 1024 * 1024 || bytes.includes(0)) { rejected.push(name); continue; }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  documents.push({ path: name, blob: inv.files[name].blob, text: `${name}\n${text}` });
}
const nativeFiles = conn.query('MATCH (f:File) RETURN f.path AS path').rows;
const nativeRoot = historyReceipt.command[3] + '/';
if (nativeFiles.some(f => !f.path.startsWith(nativeRoot))) throw new Error('native history path prefix mismatch');
conn.query('CREATE INDEX trial_file IF NOT EXISTS FOR (f:CodeFile) ON (f.path)');
conn.query('CREATE INDEX trial_job IF NOT EXISTS FOR (j:TrialJob) ON (j.id)');
conn.begin();
try {
  for (let i = 0; i < nativeFiles.length; i += 500) {
    conn.query('UNWIND $rows AS row MATCH (f:File {path:row.path}) SET f.repo_path=row.relative', { rows: nativeFiles.slice(i, i + 500).map(f => ({ path: f.path, relative: f.path.slice(nativeRoot.length) })) });
  }
  for (let i = 0; i < documents.length; i += 200) {
    conn.query('UNWIND $rows AS row CREATE (:CodeFile {path:row.path, blob:row.blob, text:row.text, revision:$head})', { rows: documents.slice(i, i + 200), head });
  }
  conn.query('MATCH (c:CodeFile), (f:File) WHERE c.path=f.repo_path CREATE (c)-[:HISTORY_OF]->(f)');
  for (const job of jobs) {
    conn.query('CREATE (:TrialJob {id:$id, runner:$runner})', { id: job.id, runner: job.runner ?? null });
    conn.query('UNWIND $paths AS path MATCH (j:TrialJob {id:$id}), (f:CodeFile {path:path}) CREATE (j)-[:HAS_INPUT]->(f)', { id: job.id, paths: job.inputs ?? [] });
  }
  conn.commit();
} catch (error) { conn.rollback(); throw error; }
conn.query('CREATE FULLTEXT INDEX trial_text IF NOT EXISTS FOR (f:CodeFile) ON EACH [f.text]');
const direct = conn.query('UNWIND $changed AS path MATCH (j:TrialJob)-[:HAS_INPUT]->(f:CodeFile {path:path}) RETURN j.id AS job, f.path AS file', { changed }).rows;
let packageMatches = [];
if (composer?.packages.length) {
  conn.query(`
    UNWIND $packages AS row
    CREATE (:ComposerPackageChange {name:row.name, lock:$lock, before:row.before, after:row.after,
      beforeReference:row.beforeReference, afterReference:row.afterReference, revision:row.revision, line:row.line})
  `, { packages: composer.packages, lock: composer.lock });
  conn.query(`
    UNWIND $requirements AS row
    MATCH (p:ComposerPackageChange {name:row.dependency})
    MERGE (m:ProjectModule {name:row.name, manifest:row.manifest, descriptor:row.descriptor})
    CREATE (p)-[:REQUIRED_BY {constraint:row.constraint, line:row.line}]->(m)
  `, { requirements: composer.requirements });
  conn.query(`
    MATCH (m:ProjectModule), (f:CodeFile)
    WITH m, f, '"' + m.name + '"' AS doubleQuoted, "'" + m.name + "'" AS singleQuoted
    WHERE f.path ENDS WITH '.feature' AND (f.text CONTAINS doubleQuoted OR f.text CONTAINS singleQuoted)
    WITH m, f, doubleQuoted, singleQuoted, split(f.text, '\\n') AS lines
    UNWIND range(1, size(lines) - 1) AS line
    WITH m, f, line, trim(lines[line]) AS text, doubleQuoted, singleQuoted
    WHERE NOT text STARTS WITH '#' AND (text CONTAINS doubleQuoted OR text CONTAINS singleQuoted)
    CREATE (m)-[:REFERENCED_BY {line:line, text:text}]->(f)
  `);
  packageMatches = conn.query(`
    MATCH (p:ComposerPackageChange)-[requirement:REQUIRED_BY]->(m:ProjectModule)
      -[reference:REFERENCED_BY]->(f:CodeFile)<-[:HAS_INPUT]-(j:TrialJob)
    RETURN j.id AS job, f.path AS file, p.name AS package, p.lock AS lock, p.before AS before, p.after AS after,
      p.beforeReference AS beforeReference, p.afterReference AS afterReference, p.revision AS lockRevision, p.line AS lockLine,
      m.name AS module, m.manifest AS manifest, m.descriptor AS descriptor,
      requirement.constraint AS constraint, requirement.line AS manifestLine,
      collect({line:reference.line, text:reference.text}) AS lines
    ORDER BY job, file, package, manifest
  `).rows;
}
let dependencyMatches = [];
if (paths.length) {
  conn.query(`
    UNWIND $paths AS row
    CREATE (p:DependencyEvidence {id:row.id, package:row.seed.package, file:row.seed.file, literals:row.literals, target:row.target})
    WITH p, row
    UNWIND range(0, size(row.steps) - 1) AS i
    WITH p, row, i, row.steps[i] AS step
    CREATE (s:DependencyStep {pathId:p.id, stepIndex:i, terminal:i = size(row.steps) - 1,
      name:step.name, file:step.file, line:step.line, text:step.text})
  `, { paths });
  conn.query(`
    MATCH (source:ComposerPackageChange), (p:DependencyEvidence)
    WHERE source.name=p.package CREATE (source)-[:HAS_DEPENDENCY_PATH]->(p)
  `);
  conn.query(`
    MATCH (p:DependencyEvidence) WHERE p.file IS NOT NULL
    MERGE (source:ChangedSource {path:p.file})
    CREATE (source)-[:HAS_DEPENDENCY_PATH]->(p)
  `);
  conn.query(`
    MATCH (p:DependencyEvidence), (s:DependencyStep {stepIndex:0})
    WHERE p.id=s.pathId CREATE (p)-[:BEGINS_WITH]->(s)
  `);
  conn.query(`
    MATCH (s:DependencyStep), (next:DependencyStep)
    WHERE s.pathId=next.pathId AND next.stepIndex=s.stepIndex + 1 CREATE (s)-[:NEXT_STEP]->(next)
  `);
  conn.query(`
    MATCH (p:DependencyEvidence), (last:DependencyStep {terminal:true}), (f:CodeFile)
    WHERE p.id=last.pathId AND (p.target IS NULL OR f.path=p.target)
      AND any(literal IN p.literals WHERE f.text CONTAINS literal)
    WITH p, last, f, split(f.text, '\\n') AS lines
    UNWIND range(1, size(lines) - 1) AS line
    WITH p, last, f, line, trim(lines[line]) AS text
    WHERE NOT text STARTS WITH '#' AND NOT text STARTS WITH '//' AND any(literal IN p.literals WHERE text CONTAINS literal)
    CREATE (last)-[:REFERENCED_BY {line:line, text:text}]->(f)
  `);
  dependencyMatches = conn.query(`
    MATCH (source)-[:HAS_DEPENDENCY_PATH]->(p:DependencyEvidence)-[:BEGINS_WITH]->(:DependencyStep)
      -[:NEXT_STEP*0..7]->(:DependencyStep)-[reference:REFERENCED_BY]->(f:CodeFile)<-[:HAS_INPUT]-(j:TrialJob)
    RETURN j.id AS job, p.id AS id, f.path AS file, collect({line:reference.line, text:reference.text}) AS lines
    ORDER BY job, id, file
  `).rows;
}
let runtimeMatches = [];
if (playwright || baseRuntime) {
  const routes = paths.filter(({ route }) => route && (route.kind !== 'generated' || route.catalog_verified) &&
    (!route.source_artifact || route.unchanged_at_base)).map(({ id, route }) => ({ id, ...route, base_artifact: Boolean(route.source_artifact) }));
  conn.query(`
    UNWIND $routes AS route
    MATCH (step:DependencyStep {pathId:route.id, stepIndex:route.step})
    CREATE (step)-[:DECLARES_ROUTE]->(:HttpRoute {path:route.path, file:route.file, line:route.line,
      pattern:route.pattern, unchanged_at_base:route.unchanged_at_base, method:route.method, redirect_path:route.redirect_path,
      base_artifact:route.base_artifact})
  `, { routes });
}
if (playwright) {
  conn.query(`
    CREATE (test:PlaywrightTest {file:$test.file, line:$test.line, title:$test.title, project:$test.project,
      temporary:$test.temporary, spec_sha256:$test.sha256, trace_sha256:$archive_sha256})
    WITH test UNWIND $requests AS row
    CREATE (:ObservedRequest {path:row.path, method:row.method, status:row.status})-[:OBSERVED_IN]->(test)
  `, playwright);
  conn.query(`
    MATCH (route:HttpRoute), (request:ObservedRequest)-[:OBSERVED_IN]->(:PlaywrightTest)
    WHERE request.path =~ route.pattern AND (route.method IS NULL OR route.method=request.method)
      AND route.redirect_path IS NULL AND route.base_artifact = false
    CREATE (route)-[:MATCHED_REQUEST]->(request)
  `);
  runtimeMatches = conn.query(`
    MATCH (source)-[:HAS_DEPENDENCY_PATH]->(p:DependencyEvidence)-[:BEGINS_WITH]->(:DependencyStep)
      -[:NEXT_STEP*0..7]->(:DependencyStep)-[:DECLARES_ROUTE]->(:HttpRoute)
      -[:MATCHED_REQUEST]->(r:ObservedRequest)-[:OBSERVED_IN]->(:PlaywrightTest)
    RETURN p.id AS id, r.method AS method, r.path AS path, r.status AS status
    ORDER BY id, method, path, status
  `).rows;
}
let baseMatches = [], baseCoverageMatches = [], baseBindings = [];
if (baseRuntime) {
  conn.query(`
    CREATE (revision:TraceRevision {revision:$revision, collector:$collector, environment:$environment})
    WITH revision UNWIND $tests AS row
    CREATE (test:RuntimeTest {key:row.key, runner:row.runner, file:row.file, line:row.line, title:row.title,
      blob:row.blob, artifact:row.artifact, artifact_sha256:row.artifact_sha256})-[:RAN_AT]->(revision)
    WITH test, row UNWIND row.observations AS request
    CREATE (:ObservedRequest {method:request.method, path:request.path, status:request.status,
      follow_path:request.followed_by.path, follow_status:request.followed_by.status})-[:OBSERVED_IN]->(test)
  `, baseRuntime);
  conn.query(`
    MATCH (route:HttpRoute {unchanged_at_base:true}), (request:ObservedRequest)-[:OBSERVED_IN]->(:RuntimeTest)
    WHERE request.path =~ route.pattern AND (route.method IS NULL OR route.method=request.method)
      AND ((route.redirect_path IS NULL AND request.status >= 200 AND request.status < 300) OR
        (route.redirect_path = request.follow_path AND request.status IN [302, 303]))
    CREATE (route)-[:MATCHED_REQUEST]->(request)
  `);
  conn.query(`
    MATCH (test:RuntimeTest), (file:CodeFile)
    WHERE test.file=file.path CREATE (test)-[:SOURCE_INPUT]->(file)
  `);
  baseMatches = conn.query(`
    MATCH (source)-[:HAS_DEPENDENCY_PATH]->(p:DependencyEvidence)-[:BEGINS_WITH]->(:DependencyStep)
      -[:NEXT_STEP*0..7]->(:DependencyStep)-[:DECLARES_ROUTE]->(:HttpRoute)
      -[:MATCHED_REQUEST]->(r:ObservedRequest)-[:OBSERVED_IN]->(test:RuntimeTest)
    RETURN p.id AS id, test.key AS key, r.method AS method, r.path AS path, r.status AS status,
      r.follow_path AS follow_path, r.follow_status AS follow_status
    ORDER BY key, id, method, path, status
  `).rows;
  const covered = baseRuntime.tests.flatMap(test => (test.coverage ?? []).map(row => ({ ...row, key: test.key })));
  if (covered.length) {
    conn.query(`
      UNWIND $covered AS row MATCH (test:RuntimeTest {key:row.key})
      CREATE (:ObservedCoverage {file:row.file, lines:row.lines})-[:OBSERVED_IN]->(test)
    `, { covered });
    conn.query(`
      UNWIND $changed AS path MATCH (coverage:ObservedCoverage {file:path})
      MERGE (source:ChangedSource {path:path}) CREATE (source)-[:MATCHED_COVERAGE]->(coverage)
    `, { changed });
    baseCoverageMatches = conn.query(`
      MATCH (:ChangedSource)-[:MATCHED_COVERAGE]->(coverage:ObservedCoverage)-[:OBSERVED_IN]->(test:RuntimeTest)
      RETURN test.key AS key, coverage.file AS file, coverage.lines AS lines ORDER BY key, file
    `).rows;
  }
  baseBindings = conn.query(`
    MATCH (test:RuntimeTest)-[:SOURCE_INPUT]->(:CodeFile)<-[:HAS_INPUT]-(j:TrialJob)
    WHERE j.runner=test.runner OR (j.runner IS NULL AND test.runner='behat')
    RETURN test.key AS key, j.id AS job ORDER BY key, job
  `).rows;
}
const lexical = [];
const searchAudit = [];
for (const anchor of anchors) {
  // Limit equals the entire indexed corpus, not a top-k that silently drops evidence.
  const query = `MATCH (f:CodeFile) SEARCH f IN (FULLTEXT INDEX trial_text FOR $anchor LIMIT ${Math.max(1, documents.length)}) SCORE AS score WHERE toLower(f.text) CONTAINS $anchor RETURN f.path AS file, score`;
  const indexed = conn.query(query, { anchor: anchor.toLowerCase() }).rows;
  // Full-text tokenization can omit substrings inside compound identifiers.
  // Supplement with Relate's literal predicate rather than treating those as absent.
  const literal = conn.query('MATCH (f:CodeFile) WHERE toLower(f.text) CONTAINS $anchor RETURN f.path AS file', { anchor: anchor.toLowerCase() }).rows;
  const rows = literal.map(row => ({ ...row, score: indexed.find(hit => hit.file === row.file)?.score ?? null,
    search: indexed.some(hit => hit.file === row.file) ? 'fulltext' : 'literal-compound-supplement' }));
  searchAudit.push({ anchor, fulltext_files: indexed.length, literal_files: literal.length, supplemented_files: rows.filter(r => r.score === null).length });
  for (const row of rows) {
    const bindings = conn.query('MATCH (j:TrialJob)-[:HAS_INPUT]->(f:CodeFile {path:$path}) RETURN j.id AS job', { path: row.file }).rows;
    const doc = documents.find(d => d.path === row.file);
    const lines = doc.text.split('\n').flatMap((text, index) => index > 0 && text.toLowerCase().includes(anchor.toLowerCase()) ? [{ line: index, text: text.slice(0, 240) }] : []).slice(0, 3);
    for (const b of bindings) lexical.push({ ...b, ...row, anchor, lines });
  }
}
const historical = [];
for (const seed of changed) {
  const hits = conn.query('MATCH (s:File {repo_path:$seed})-[r:CO_CHANGED]-(f:File)<-[:HISTORY_OF]-(code:CodeFile)<-[:HAS_INPUT]-(j:TrialJob) RETURN j.id AS job, code.path AS file, r.count AS count', { seed }).rows;
  for (const hit of hits) {
    const commits = conn.query('MATCH (c:Commit)-[:TOUCHED]->(s:File {repo_path:$seed}), (c)-[:TOUCHED]->(f:File {repo_path:$file}) WHERE c.files_changed <= $cap RETURN DISTINCT c.sha AS sha, c.subject AS subject ORDER BY sha', { seed, file: hit.file, cap: historyReceipt.max_changeset }).rows;
    historical.push({ ...hit, seed, commits });
  }
}
const historyCoverage = changed.map(file => ({ file, commits: conn.query('MATCH (c:Commit)-[:TOUCHED]->(f:File {repo_path:$file}) RETURN count(c) AS n', { file }).single().n }));
const jobHistory = conn.query('MATCH (j:TrialJob)-[:HAS_INPUT]->(f:CodeFile)-[:HISTORY_OF]->(h:File)<-[:TOUCHED]-(c:Commit) RETURN j.id AS job, count(DISTINCT f.path) AS files, count(DISTINCT c.sha) AS commits').rows;
writeJSON(path.join(directory, 'signals.json'), { direct, lexical, packageMatches, dependencyMatches, runtimeMatches, baseMatches, baseCoverageMatches, baseBindings, historical, historyCoverage, jobHistory, searchAudit, indexed_files: documents.length, rejected_files: wanted.filter(p => !documents.some(d => d.path === p)) });
db.checkpoint();
