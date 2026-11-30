import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { git, resolveRevision } from '../inventory.js';
import { enrich } from '../enrich.js';
import { publish, readJSON, verify, writeJSON } from '../planner.js';
import { trial } from '../trial.js';
import { cableCarInputs } from './inputs.js';
import { writeImpact } from './impact.js';
import { readPlaywrightTrace } from './playwright-trace.js';

const remote = 'git@github.com:goalgorilla/cablecar.git';
const endpoint = 'repos/goalgorilla/cablecar/pulls/';
const shaPattern = /^[a-f0-9]{40}$/;
const renderScript = fileURLToPath(new URL('./render.py', import.meta.url));

function execute(command, args, timeout = 300000) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(command + ': ' + result.error.message);
  if (result.status !== 0) throw new Error(command + ' failed: ' + result.stderr.trim());
  return result.stdout;
}

function isBare(repo) {
  return String(git(repo, 'rev-parse', '--is-bare-repository')).trim() === 'true';
}

function ensureCommit(repo, commit) {
  if (!shaPattern.test(commit ?? '')) throw new Error('GitHub did not provide a valid commit SHA');
  const hasCommit = spawnSync('git', ['-C', repo, 'cat-file', '-e', commit + '^{commit}']);
  if (hasCommit.status === 0) return;
  execute('git', ['-C', repo, 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', remote, commit]);
  if (resolveRevision(repo, commit) !== commit) throw new Error('fetched revision does not match GitHub');
}

function pullFromGitHub(number, mirror, progress) {
  const url = endpoint + number;
  progress('Reading CableCar PR #' + number + ' from GitHub');
  const metadata = JSON.parse(execute('gh', ['api', '--hostname', 'github.com', url]));
  const pr = {
    number, title: metadata.title, url: metadata.html_url, source: 'github',
    base_ref: metadata.base?.ref, target: metadata.base?.sha, head: metadata.head?.sha
  };
  if (metadata.number !== number || !shaPattern.test(pr.target ?? '') || !shaPattern.test(pr.head ?? '')) {
    throw new Error('GitHub PR metadata did not include exact base and head revisions');
  }
  const listed = JSON.parse(execute('gh', ['api', '--hostname', 'github.com', '--paginate', '--slurp',
    url + '/files?per_page=100'])).flat();
  if (listed.length !== metadata.changed_files) throw new Error('GitHub returned an incomplete changed-file inventory for this PR');
  const expected = [...new Set(listed.flatMap(file => file.status === 'renamed' ?
    [file.previous_filename, file.filename] : [file.filename]))].sort();
  progress('Resolving and verifying the diff in the local bare mirror');
  ensureCommit(mirror, pr.target);
  ensureCommit(mirror, pr.head);
  const pins = new Set();
  function compareTo(target, source) {
    const base = String(git(mirror, 'merge-base', target, pr.head)).trim();
    if (pins.has(base)) return null;
    pins.add(base);
    const changed = String(git(mirror, 'diff', '--no-renames', '--name-only', '-z', base, pr.head)).split('\0').filter(Boolean).sort();
    return JSON.stringify(changed) === JSON.stringify(expected) ? { ...pr, base, comparison: source } : null;
  }
  const comparison = compareTo(pr.target, 'merge base with PR target');
  if (comparison) return comparison;
  // In older merged PRs the target may already contain the original head.
  if (metadata.merged && shaPattern.test(metadata.merge_commit_sha ?? '')) {
    ensureCommit(mirror, metadata.merge_commit_sha);
    const [parent] = String(git(mirror, 'show', '-s', '--format=%P', metadata.merge_commit_sha)).trim().split(' ');
    if (shaPattern.test(parent)) {
      const atMerge = compareTo(parent, 'merge base at the integration commit');
      if (atMerge) return atMerge;
    }
  }
  const firstParent = execute('gh', ['api', '--hostname', 'github.com',
    url + '/commits?per_page=1', '--jq', '.[0].parents[0].sha']).trim();
  if (shaPattern.test(firstParent)) {
    ensureCommit(mirror, firstParent);
    const fromFirst = compareTo(firstParent, 'merge base with the first PR commit parent');
    if (fromFirst) return fromFirst;
  }
  throw new Error('could not reconcile local revisions with GitHub’s PR diff; pass an exact --base/--head pair for a historical replay');
}

export function cableCar({ number, mirror = '.corelate/cablecar/mirror.git', base, head, history,
  output, relate, python, dependencies = null, baseTraces, playwrightTrace, traceReceipt, maxCommits = 1000, progress = () => {} }) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('provide a positive CableCar PR number');
  if ((base === undefined) !== (head === undefined)) throw new Error('provide both --base and --head for a historical replay');
  if (!Number.isSafeInteger(maxCommits) || maxCommits < 1) throw new Error('max-commits must be a positive integer');
  if (output && fs.existsSync(output)) throw new Error('output exists; choose a fresh --output directory');
  mirror = path.resolve(mirror);
  if (!fs.existsSync(mirror)) {
    if (base !== undefined) throw new Error('a historical replay requires an existing local bare --mirror');
    execute('git', ['init', '--quiet', '--bare', mirror]);
  }
  if (!isBare(mirror)) throw new Error('--mirror must be a bare Git repository; use a CoRelate mirror');
  const localRelate = path.resolve('.corelate/bin/relate');
  relate ??= fs.existsSync(localRelate) ? localRelate : 'relate';
  const localPython = path.resolve('.venv/bin/python');
  python ??= fs.existsSync(localPython) ? localPython : 'python3';
  try {
    execFileSync(python, ['-c', 'from relate.viz import render_html; import neo4j_viz'], { stdio: 'pipe', timeout: 15000 });
  } catch {
    throw new Error('Relate’s official renderer requires relate-db and neo4j-viz in --python (see README.md)');
  }
  const pr = base === undefined ? pullFromGitHub(number, mirror, progress) : {
    number, url: 'https://github.com/goalgorilla/cablecar/pull/' + number, source: 'explicit local revisions',
    base: resolveRevision(mirror, base), head: resolveRevision(mirror, head), comparison: 'historical replay'
  };
  output = path.resolve(output ?? ('.corelate/cablecar/pr-' + number + '-' + pr.head.slice(0, 8)));
  if (fs.existsSync(output)) throw new Error('output exists; choose a fresh --output directory');
  const trace = readPlaywrightTrace({ archive: playwrightTrace, receiptFile: traceReceipt, pr });
  progress('Reading the CableCar Behat workflow and exact feature files');
  const inputs = cableCarInputs(mirror, pr.base, pr.head);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.cablecar-'));
  try {
    writeJSON(path.join(staging, 'pr.json'), pr);
    writeJSON(path.join(staging, 'jobs.json'), inputs.jobs);
    writeJSON(path.join(staging, 'anchors.json'), inputs.anchors);
    if (dependencies) writeJSON(path.join(staging, 'dependency-evidence.json'), dependencies);
    if (trace) fs.writeFileSync(path.join(staging, trace.evidence.test.file), trace.source);
    const historyPath = history ? path.resolve(history) : path.join(staging, 'history');
    if (!history) {
      progress('Importing up to ' + maxCommits + ' pre-PR commits with Relate git-to-graph');
      const configHome = path.resolve('.corelate/config');
      const environment = !process.env.XDG_CONFIG_HOME && relate === localRelate && fs.existsSync(path.join(configHome, 'relate/extensions/git-to-graph'))
        ? { ...process.env, XDG_CONFIG_HOME: configHome } : process.env;
      enrich({ repo: mirror, revision: pr.base, relate, output: historyPath, maxCommits, env: environment });
    }
    progress('Querying dependencies, text and Git evidence in Relate');
    const analysis = trial({ repo: mirror, base: pr.base, head: pr.head, jobs: inputs.jobs, anchors: inputs.anchors,
      composer: inputs.composer, dependencies, baseTraces, playwright: trace?.evidence, history: historyPath, output: path.join(staging, 'trial'),
      anchorSource: 'compound identifiers taken from added non-lockfile diff lines, with hyphenated variants' });
    const summary = writeImpact({ repo: mirror, folder: staging, pr, trial: analysis, inputs });
    progress('Rendering the official Relate graph');
    execute(python, [renderScript, staging], 60000);
    verify(path.join(staging, 'trial'));
    publish(staging, output, 'cablecar-impact');
    const baseTests = analysis.base_runtime?.tests.filter(test => test.decision === 'prioritize')
      .map(({ runner, file, line }) => ({ runner, file, line }));
    return { pr, full_ci_required: true, summary, ...(analysis.playwright ? { playwright: analysis.playwright } : {}),
      ...(baseTests ? { base_tests: baseTests } : {}), report: path.join(output, 'impact.html'),
      files: path.join(output, 'run-files.json'), graph: path.join(output, 'impact.cypher') };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
