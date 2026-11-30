import path from 'node:path';
import { git, inventory, readBlobs } from '../inventory.js';
import { composerFacts } from './composer.js';

const cms = 'applications/community_management_system/';
const workflowPath = '.github/workflows/qualitychecks.yml';
const roots = [
  ['cms', 'tests/behat/features/capabilities'],
  ['install-profile', 'html/profiles/contrib/social/tests/behat/features/capabilities']
];

export function addedLines(diff) {
  const added = [];
  let line;
  for (const row of diff.split('\n')) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (line === undefined) continue;
    if (row.startsWith('+')) {
      const text = row.slice(1);
      const terms = new Set();
      const code = text.replace(/https?:\/\/[^\s"'<>]+/g, '');
      for (const [word] of code.toLowerCase().matchAll(/\b[a-z][a-z0-9]*(?:[_-][a-z][a-z0-9]*){2,}\b/g)) {
        terms.add(word);
        terms.add(word.replaceAll('_', '-'));
      }
      added.push({ line: line++, text, terms: [...terms].sort() });
    } else if (row.startsWith(' ')) {
      line++;
    }
  }
  return added;
}

function workflowJobs(workflow) {
  const jobs = new Map();
  let job;
  let insideJobs = false;
  for (const [index, text] of workflow.split('\n').entries()) {
    if (!insideJobs) {
      insideJobs = /^jobs:\s*(?:#.*)?$/.test(text);
      continue;
    }
    if (/^\w[\w-]*:/.test(text)) break;
    const id = text.match(/^  ([\w-]+):\s*$/)?.[1];
    if (id) jobs.set(id, job = []);
    if (job) job.push({ text, line: index + 1 });
  }
  return jobs;
}

// Match CableCar's checked-in matrix contract rather than guessing from test extensions.
export function readWorkflowContract(workflow) {
  const jobs = workflowJobs(workflow);
  const requireLine = (id, predicate, description) => {
    const row = jobs.get(id)?.find(row => predicate(row.text.trim()));
    if (!row) throw new Error('unsupported CableCar Behat workflow: ' + id + ' is missing ' + description);
    return row.line;
  };
  const escaped = root => root.replaceAll('/', '\\/');
  const discoverRoots = roots.map(([, root]) => root).join(',');
  const discover = requireLine('behat_feature_discovery', text =>
    text.startsWith('find {' + discoverRoots + '} -type d -exec ') &&
    roots.every(([key, root]) => text.includes('s/' + escaped(root) + '/' + key + '/g')), 'the known feature-directory discovery');
  const variants = [['behat', 'Behat Tests', ''], ['behat-update', 'Behat Tests (Update)', 'update']].map(([id, name, update]) => {
    requireLine(id, text => /^feature:.*fromJson\(needs\.behat_feature_discovery\.outputs\.features\)/.test(text), 'the discovered feature matrix');
    requireLine(id, text => text === "name: '" + name + "'" || text === 'name: "' + name + '"' || text === 'name: ' + name, 'the expected job name');
    const rows = jobs.get(id);
    const matrixStart = rows.findIndex(({text}) => /^ {6}matrix:\s*$/.test(text));
    const matrix = [];
    for (const row of rows.slice(matrixStart + 1)) {
      if (!row.text.trim() || row.text.trim().startsWith('#')) continue;
      if (!/^ {8}/.test(row.text)) break;
      if (/^ {8}\S/.test(row.text)) matrix.push(row);
    }
    if (matrixStart < 0 || matrix.length !== 2 || matrix.some(({text}) => !/^ {8}(feature|update):/.test(text))) {
      throw new Error('unsupported CableCar Behat workflow: unexpected ' + id + ' matrix dimensions');
    }
    const updateAxis = matrix.find(({text}) => text.trim() === 'update:');
    const following = rows.find(row => row.line === updateAxis?.line + 1)?.text.trim();
    const next = rows.find(row => row.line === updateAxis?.line + 2)?.text;
    if (following !== '- "' + update + '"' && following !== "- '" + update + "'") {
      throw new Error('unsupported CableCar Behat workflow: unexpected ' + id + ' update variant');
    }
    if (next && /^ {8,}\S/.test(next) && !next.trim().startsWith('#')) {
      throw new Error('unsupported CableCar Behat workflow: extra ' + id + ' matrix dimensions');
    }
    const mapping = requireLine(id, text => text.startsWith('TEST_PATH=') && text.includes('matrix.feature') &&
      roots.every(([key, root]) => text.includes('s/' + key + '/' + escaped(root) + '/g')), 'the known path mapping');
    const loop = requireLine(id, text => text === 'for test in ' + cms + '$TEST_PATH/*.feature; do', 'the feature glob');
    const disabled = requireLine(id, text => text === 'if head -n1 $test | grep -q "@disabled"; then', 'the first-line disabled-file check');
    const block = rows.slice(rows.findIndex(row => row.line === loop) + 1);
    const loopEnd = block.findIndex(row => row.text.trim() === 'done');
    const body = block.slice(0, loopEnd);
    const guardEnd = body.find(row => row.line > disabled && row.text.trim() === 'fi');
    const continuation = body.filter(row => row.text.trim() === 'continue');
    if (loopEnd < 0 || !guardEnd || continuation.length !== 1 || continuation[0].line <= disabled || continuation[0].line >= guardEnd.line) {
      throw new Error('unsupported CableCar Behat workflow: unexpected file filters in ' + id);
    }
    return { id, name, update, lines: [discover, mapping] };
  });
  return { path: workflowPath, variants };
}

export function readShadowWorkflow(workflow) {
  const jobs = workflowJobs(workflow);
  const prerequisites = ['build-images', 'quality-gate', 'behat_release_discovery', 'behat_feature_discovery', 'behat_install_open_social'];
  const needed = id => {
    const rows = jobs.get(id);
    if (!rows) throw new Error('unsupported CableCar shadow workflow: missing ' + id);
    const index = rows.findIndex(({ text }) => /^ {4}needs:/.test(text));
    if (index < 0) return [];
    const value = rows[index].text.trim().slice('needs:'.length).trim();
    const entries = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1).split(',').filter(entry => entry.trim()) : [];
    if (!value) {
      for (const { text } of rows.slice(index + 1)) {
        if (!text.trim() || text.trimStart().startsWith('#')) continue;
        const entry = text.match(/^ {6}- (.+)$/)?.[1];
        if (entry === undefined) break;
        entries.push(entry);
      }
    }
    if (!entries.length && value !== '[]') throw new Error('unsupported CableCar shadow workflow needs: ' + id);
    return entries.map(entry => {
      const token = entry.trim();
      const job = token.match(/^(['"]?)([A-Za-z0-9_-]+)\1$/)?.[2];
      if (!job || !jobs.has(job)) throw new Error('unsupported CableCar shadow workflow dependency: ' + token);
      return job;
    });
  };
  const playwright = 'playwright-tests';
  const needs = Object.fromEntries([...prerequisites, 'behat', 'behat-update', playwright].map(id => [id, needed(id)]));
  const rows = jobs.get(playwright);
  const matrixStart = rows.findIndex(({ text }) => /^ {6}matrix:\s*$/.test(text));
  const dimensions = [];
  for (const row of rows.slice(matrixStart + 1)) {
    if (!row.text.trim() || row.text.trimStart().startsWith('#')) continue;
    if (!/^ {8}/.test(row.text)) break;
    if (/^ {8}\S/.test(row.text)) dimensions.push(row);
  }
  const axis = matrixStart >= 0 && dimensions.length === 1 && dimensions.find(({ text }) => /^ {8}shard:\s*\[[\d, ]+\]\s*$/.test(text));
  if (!axis) throw new Error('unsupported CableCar shadow workflow: missing fixed Playwright shard axis');
  const shards = axis.text.match(/\d+/g).map(Number);
  if (shards.some((shard, index) => shard !== index + 1)) throw new Error('unsupported CableCar shadow workflow: unexpected Playwright shard numbering');
  return { path: workflowPath, prerequisites, needs, playwright: { job: playwright, shards, line: axis.line } };
}

export function cableCarInputs(repo, base, head) {
  const before = inventory(repo, base);
  const after = inventory(repo, head);
  const changedPaths = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])]
    .filter(file => before.files[file]?.blob !== after.files[file]?.blob || before.files[file]?.mode !== after.files[file]?.mode)
    .sort();
  const files = changedPaths.map(file => {
    const diff = git(repo, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0',
      before.commit, after.commit, '--', ':(literal)' + file).toString();
    const status = !before.files[file] ? 'Added' : !after.files[file] ? 'Deleted' : 'Modified';
    return { path: file, status, added: addedLines(diff), diff };
  });
  const composer = composerFacts(repo, cms, before, after, changedPaths);
  const anchors = [...new Set(files.filter(file => file.path !== composer?.lock)
    .flatMap(file => file.added.flatMap(line => line.terms)))].sort();
  const workflowSource = git(repo, 'show', after.commit + ':' + workflowPath).toString();
  const workflow = readWorkflowContract(workflowSource);
  const features = Object.keys(after.files).sort().filter(file => file.endsWith('.feature') &&
    !path.posix.basename(file).startsWith('.') && roots.some(([, root]) => file.startsWith(cms + root + '/')));
  for (const file of features) {
    if (after.files[file].kind !== 'blob' || !['100644', '100755'].includes(after.files[file].mode)) {
      throw new Error('unsupported feature file mode: ' + file);
    }
    if (!/^[\w./-]+$/.test(file)) throw new Error('unsupported feature path in the workflow glob: ' + file);
  }
  const content = readBlobs(repo, features.map(file => after.files[file].blob));
  const directories = new Map();
  const disabled = [];
  for (const [index, file] of features.entries()) {
    const [prefix, root] = roots.find(([, root]) => file.startsWith(cms + root + '/'));
    const directory = path.posix.dirname(file.slice((cms + root + '/').length));
    const key = directory === '.' ? prefix : prefix + '/' + directory;
    if (!directories.has(key)) directories.set(key, []);
    if (content[index].toString('utf8').split('\n', 1)[0].includes('@disabled')) disabled.push(file);
    else directories.get(key).push(file);
  }
  const emptyDirectories = [...directories].filter(([, inputs]) => !inputs.length).map(([key]) => key);
  const jobs = [], bindings = new Map();
  for (const [directory, inputs] of directories) {
    if (!inputs.length) continue;
    for (const variant of workflow.variants) {
      const id = variant.name + ' (' + directory + (variant.update ? ', ' + variant.update : '') + ')';
      jobs.push({ id, inputs, binding_complete: true, evidence: { workflow: workflow.path, lines: variant.lines } });
      bindings.set(id, { workflow: workflow.path, job: variant.id, feature: directory, update: variant.update });
    }
  }
  if (!jobs.length) throw new Error('No runnable Behat feature files found in the supported workflow');
  return { delta: { base: before.commit, head: after.commit, files }, jobs, bindings, workflowSource, anchors, composer, disabled, emptyDirectories };
}
