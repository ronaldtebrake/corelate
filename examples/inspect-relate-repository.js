import { Store } from '../src/store.js';
import { key } from '../src/planner.js';

const [file, ...requestedTasks] = process.argv.slice(2);
if (!file) throw new Error('usage: node examples/inspect-relate-repository.js STORE.rl [TASK ...]');

const store = new Store(file, true);
const { rows: changes } = store.conn.query(`
  MATCH (f:Fact {kind:'file'})
  WITH f.name AS path,
    collect(CASE WHEN f.revision = 'base' THEN [f.blob, f.mode] END) AS base,
    collect(CASE WHEN f.revision = 'head' THEN [f.blob, f.mode] END) AS head
  WHERE base <> head
  RETURN path ORDER BY path`);
const changed = changes.map(row => row.path);
const { rows: seeds } = store.conn.query(`
  MATCH (f:Fact {kind:'file'}) WHERE f.name IN $paths RETURN f.key AS key`, { paths: changed });
const impact = store.impact(seeds.map(row => row.key));
if (!impact.complete) throw new Error('Relate dependency traversal did not finish');

const taskNames = requestedTasks.length ? requestedTasks : ['rust-light--relate-executor', 'rust-light--relate-markdown'];
const tasks = taskNames.map(task => {
  const revisions = Object.fromEntries(['base', 'head'].map(revision => {
    const taskKey = key(revision, 'task', task);
    const present = store.conn.query('MATCH (t:Fact {key:$key}) RETURN count(t) AS count', { key: taskKey }).single().count;
    if (!present) throw new Error(`Unknown ${revision} test task ${task}`);
    const witness = impact.paths[taskKey]?.toReversed().map(edge => ({
      from: JSON.parse(edge.source)[2], to: JSON.parse(edge.target)[2], evidence: edge.evidence,
    })) ?? null;
    return [revision, { reaches_changed_input: witness !== null, witness }];
  }));
  return { task, revisions };
});

console.log(JSON.stringify({ graph: store.counts(), changed_files: changed, completed: impact.complete, tasks }, null, 2));
