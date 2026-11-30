import fs from 'node:fs';
import { Database } from '@relate/relate';
const conn = Database.open(process.argv[2], { readOnly: true }).connect();
const graph = {
  commits: conn.query('MATCH (c:Commit) RETURN c.sha AS sha, c.subject AS subject, c.files_changed AS files_changed ORDER BY sha').rows,
  co_changes: conn.query('MATCH (a:File)-[r:CO_CHANGED]->(b:File) RETURN a.path AS source, b.path AS target, r.count AS count ORDER BY count DESC, source, target').rows,
  touched: conn.query('MATCH (c:Commit)-[:TOUCHED]->(f:File) RETURN c.sha AS commit, f.path AS path ORDER BY commit, path').rows
};
fs.writeFileSync(process.argv[3], JSON.stringify(graph, null, 2));
