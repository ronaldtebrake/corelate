import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { digest } from '../src/config.js';
import { turboSelectionLists } from '../src/turbo-trace.js';

const usage = 'node examples/capture-turbo.js --repo PATH --base REV [--head REV] --turbo PATH --output NEW_FILE';
const localEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('TURBO_')));
Object.assign(localEnv, {
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_OPTIONAL_LOCKS: '0',
});

function run(file, args, cwd, env = localEnv) {
  return execFileSync(file, args, { cwd, env, encoding: 'utf8', timeout: 120000, maxBuffer: 128 * 1024 * 1024 });
}

function git(repo, ...args) {
  return run('git', ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, ...args], repo);
}

function identity(repo, revision) {
  const commit = git(repo, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`).trim();
  const tree = git(repo, 'rev-parse', '--verify', `${commit}^{tree}`).trim();
  return { commit, tree };
}

function checkCheckout(repo, head) {
  const actual = identity(repo, 'HEAD');
  if (actual.commit !== head.commit || actual.tree !== head.tree) {
    throw new Error(`checkout HEAD must be ${head.commit} (found ${actual.commit})`);
  }
  if (git(repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none')) {
    throw new Error('checkout has staged, modified, or untracked files');
  }
  const files = git(repo, 'ls-files', '-v', '-z').split('\0');
  if (files.some(file => /^[Sa-z] /.test(file))) {
    throw new Error('checkout has skip-worktree or assume-unchanged index entries');
  }
}

function publish(output, evidence) {
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.corelate-turbo-'));
  try {
    const file = path.join(staging, 'capture.json');
    fs.writeFileSync(file, JSON.stringify(evidence, null, 2) + '\n');
    fs.linkSync(file, output);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function contains(directory, file) {
  const relative = path.relative(directory, file);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function capture(options) {
  const repo = fs.realpathSync(git(path.resolve(options.repo), 'rev-parse', '--show-toplevel').trim());
  const parent = fs.realpathSync(path.dirname(path.resolve(options.output)));
  const output = path.join(parent, path.basename(options.output));
  const gitDir = fs.realpathSync(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
  if (contains(repo, output) || contains(gitDir, output)) {
    throw new Error('--output must be outside the input checkout');
  }
  if (fs.lstatSync(output, { throwIfNoEntry: false })) throw new Error(`output already exists: ${output}`);

  const base = identity(repo, options.base);
  const head = identity(repo, options.head ?? 'HEAD');
  checkCheckout(repo, head);
  if (git(repo, 'ls-files', '--stage', '-z').split('\0').some(file => file.startsWith('160000 '))) {
    throw new Error('capture supports checkouts without Git submodules');
  }

  const turbo = fs.realpathSync(options.turbo);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-turbo-'));
  let evidence;
  try {
    // Turbo also keeps a repository-local trace store. Run it in a disposable local clone.
    const checkout = path.join(temp, 'checkout');
    git(temp, 'clone', '--quiet', '--shared', '--no-checkout', '--no-tags', '--template=', '--', repo, checkout);
    git(checkout, 'checkout', '--quiet', '--detach', head.commit);
    checkCheckout(checkout, head);
    if (git(checkout, 'merge-base', base.commit, head.commit).trim() !== base.commit) {
      throw new Error('--base must be an ancestor of --head for this Turbo comparison');
    }
    const env = { ...localEnv, DO_NOT_TRACK: '1', TURBO_EXPERIMENTAL_TRACE: '1', TURBO_TELEMETRY_DISABLED: '1' };
    const flags = ['--skip-infer', '--no-update-notifier'];
    const toolVersion = run(turbo, [...flags, '--version'], checkout, env).trim();
    if (!toolVersion || /[\r\n]/.test(toolVersion)) throw new Error('Turbo returned no single version string');
    // Older versions can interpret `trace` as an ordinary repo task.
    const help = run(turbo, [...flags, 'trace', 'affected', '--help'], checkout, env);
    if (!/^Usage: turbo trace affected\b/m.test(help) || !/\s--json\b/.test(help)) {
      throw new Error('Turbo does not support experimental trace affected JSON');
    }
    const selection = JSON.parse(run(turbo, [...flags, 'trace', 'affected', '--base', base.commit,
      '--head', head.commit, '--json', '--cache', 'local:rw', '--cache-dir', path.join(temp, 'cache')], checkout, env));
    turboSelectionLists(selection);
    evidence = { schema_version: 1, tool: 'turbo', tool_version: toolVersion, base, head, selection,
      selection_digest: digest(selection) };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  checkCheckout(repo, head);
  publish(output, evidence);
}

try {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' },
    turbo: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) console.log(usage);
  else {
    for (const required of ['repo', 'base', 'turbo', 'output']) {
      if (!values[required]) throw new Error(`--${required} is required\n${usage}`);
    }
    capture(values);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
