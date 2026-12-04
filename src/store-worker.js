// SDK 1.4 has no close(). A short-lived worker releases native locks before publication.
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
const directory = process.argv[2];
const { nodes, edges, seeds, budget, turboEdges } = JSON.parse(fs.readFileSync(path.join(directory, 'import.json')));
const store = new Store(path.join(directory, 'graph.rl'));
store.build(nodes, edges, turboEdges);
fs.writeFileSync(path.join(directory, 'graph.json'), JSON.stringify(store.export(), null, 2));
fs.writeFileSync(path.join(directory, 'traversal.json'), JSON.stringify({ ...store.impact(seeds, budget),
  counts: store.counts(), turboPaths: turboEdges?.length ? store.turboImpact() : {} }));
