MATCH (test:RuntimeTest {base:$base})-[:OBSERVED_METHOD]->(:RuntimeMethod {base:$base})
  <-[:CHANGES_METHOD]-(change:ChangedMethod {base:$base})
RETURN DISTINCT test.id AS id, test.path AS spec, change.path AS file, change.name AS method
ORDER BY id, file, method
