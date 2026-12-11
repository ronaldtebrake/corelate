#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inspect } from './inventory.js';
import { plan, readJSON, verify } from './planner.js';
import { compare } from './validation.js';

const help = `CoRelate — test selection with RelateDB
  demo     [--port 4185]    Run the bundled live query on localhost

Advisory commands read committed Git trees and never execute test commands.
  inspect  --repo PATH [--revision HEAD]
  plan     --repo PATH --base REV [--head HEAD] --config FILE --output NEW_DIRECTORY [--turbo-trace FILE]
  explain  --snapshot DIRECTORY --task ID
  check    --snapshot DIRECTORY --expect FILE
  validate --snapshot DIRECTORY --results FILE
  verify   --snapshot DIRECTORY
  enrich   --repo PATH --output NEW_DIRECTORY [--relate relate] [--max-commits 100]
  trial    --repo PATH --base REV --head REV --jobs FILE --anchors FILE --history DIRECTORY --output NEW_DIRECTORY [--dependencies FILE] [--base-traces FILE]
Snapshots include plan.json, graph.rl, graph.json, report.html and checksums.
`;
try {
  const { values: args, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
    'repo', 'revision', 'base', 'head', 'config', 'output', 'budget', 'snapshot', 'task', 'expect', 'results', 'relate', 'max-commits', 'jobs', 'anchors', 'history', 'port', 'dependencies', 'base-traces', 'turbo-trace'
  ].map(name => [name, { type: 'string' }]).concat([['help', { type: 'boolean', short: 'h' }]])) });
  const command = positionals[0];
  const required = (...names) => { for (const name of names) if (!args[name]) throw new Error(`--${name} is required`); };
  let result;
  if (!command || args.help) console.log(help);
  else if (command === 'demo') {
    const port = args.port ?? positionals[1] ?? '4185';
    if (positionals.length > (args.port === undefined ? 2 : 1) || !/^\d{1,5}$/.test(port) || Number(port) > 65535) {
      throw new Error('use corelate demo [--port 0-65535]');
    }
    const { startWalkthrough } = await import('../examples/serve-canvas-walkthrough.mjs');
    const server = await startWalkthrough({ port: Number(port) });
    const { address, port: bound } = server.address();
    console.log(`CoRelate walkthrough at http://${address}:${bound}/`);
  } else if (command === 'inspect') result = inspect(args.repo ?? '.', args.revision ?? 'HEAD');
  else if (command === 'plan') {
    required('base', 'config', 'output');
    result = plan({ repo: args.repo ?? '.', base: args.base, head: args.head, config: readJSON(args.config), output: args.output,
      budget: args.budget === undefined ? 100000 : Number(args.budget),
      turboTrace: args['turbo-trace'] === undefined ? undefined : readJSON(args['turbo-trace']) });
  } else if (command === 'enrich') {
    required('output');
    const { enrich } = await import('./enrich.js');
    result = enrich({ repo: args.repo ?? '.', revision: args.revision ?? 'HEAD', output: args.output, relate: args.relate ?? 'relate', maxCommits: Number(args['max-commits'] ?? 100) });
  } else if (command === 'trial') {
    required('base', 'head', 'jobs', 'anchors', 'history', 'output');
    const { trial } = await import('./trial.js');
    result = trial({ repo: args.repo ?? '.', base: args.base, head: args.head, jobs: readJSON(args.jobs), anchors: readJSON(args.anchors),
      dependencies: args.dependencies ? readJSON(args.dependencies) : null, baseTraces: args['base-traces'], history: args.history, output: args.output });
  } else if (['explain', 'check', 'validate', 'verify'].includes(command)) {
    required('snapshot');
    result = verify(args.snapshot);
    if (command !== 'verify' && result.kind !== 'plan') throw new Error(command + ' requires a generic plan snapshot');
    const data = command === 'verify' ? null : readJSON(path.join(args.snapshot, 'plan.json'));
    if (command === 'explain') {
      required('task');
      if (!Object.hasOwn(data.tasks, args.task)) throw new Error(`unknown task ${args.task}`);
      result = data.tasks[args.task];
    } else if (command === 'check') {
      required('expect');
      const expected = readJSON(args.expect);
      const mismatches = Object.entries(expected).filter(([name, decision]) => data.tasks[name]?.decision !== decision);
      result = { passed: !mismatches.length, mismatches };
      if (mismatches.length) process.exitCode = 1;
    } else if (command === 'validate') {
      required('results'); result = compare(data, readJSON(args.results));
    }
  } else throw new Error(`unknown command ${command}`);
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const hint = error.code === 'EADDRINUSE' ? ' Try corelate demo --port 0.' :
    ' Keep full CI running if planning fails.';
  console.error(`corelate: ${error.message}.${hint}`);
  process.exitCode = 2;
}
