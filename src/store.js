import { Database } from '@relate/relate';

export class Store {
  constructor(file, readOnly = false) {
    this.db = Database.open(file, { readOnly });
    this.conn = this.db.connect();
    this.conn.setStatementTimeout(30000);
  }
  build(nodes, edges) {
    this.conn.query('CREATE INDEX fact_key IF NOT EXISTS FOR (n:Fact) ON (n.key)');
    this.conn.begin();
    try {
      for (let i = 0; i < nodes.length; i += 500) {
        this.conn.query('UNWIND $rows AS row CREATE (:Fact {key:row.key, kind:row.kind, name:row.name, revision:row.revision, blob:row.blob, mode:row.mode})', { rows: nodes.slice(i, i + 500) });
      }
      for (let i = 0; i < edges.length; i += 500) {
        this.conn.query('UNWIND $rows AS row MATCH (a:Fact {key:row.source}), (b:Fact {key:row.target}) CREATE (a)-[:DEPENDS_ON {evidence:row.evidence}]->(b)', { rows: edges.slice(i, i + 500) });
      }
      const counts = this.counts();
      if (counts.nodes !== nodes.length || counts.edges !== edges.length) throw new Error('incomplete graph import');
      this.conn.commit();
    } catch (error) { this.conn.rollback(); throw error; }
    this.db.checkpoint();
  }
  counts() {
    return { nodes: this.conn.query('MATCH (n:Fact) RETURN count(n) AS n').single().n,
      edges: this.conn.query('MATCH (:Fact)-[r:DEPENDS_ON]->(:Fact) RETURN count(r) AS n').single().n };
  }
  impact(seeds, budget = 100000) {
    const paths = new Map([...seeds].sort().map(key => [key, []]));
    const queue = [...paths.keys()];
    let queries = 0;
    for (let i = 0; i < queue.length; i++) {
      if (queries >= budget) return { paths: Object.fromEntries(paths), complete: false, queries };
      const target = queue[i];
      const { rows } = this.conn.query('MATCH (a:Fact)-[r:DEPENDS_ON]->(b:Fact {key:$key}) RETURN a.key AS source, b.key AS target, r.evidence AS evidence ORDER BY source', { key: target });
      queries++;
      for (const edge of rows) {
        if (paths.has(edge.source)) continue;
        paths.set(edge.source, [...paths.get(target), edge]);
        queue.push(edge.source);
      }
    }
    return { paths: Object.fromEntries(paths), complete: true, queries };
  }
  export() {
    return { nodes: this.conn.query('MATCH (n:Fact) RETURN n.key AS key, n.kind AS kind, n.name AS name, n.revision AS revision, n.blob AS blob, n.mode AS mode ORDER BY key').rows,
      edges: this.conn.query('MATCH (a:Fact)-[r:DEPENDS_ON]->(b:Fact) RETURN a.key AS source, b.key AS target, r.evidence AS evidence ORDER BY source, target').rows };
  }
}
