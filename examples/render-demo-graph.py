"""Render a synthetic CoRelate demo store with Relate's visualization API."""

import argparse
from pathlib import Path

import relate
from neo4j_viz import Direction, Layout
from relate.viz import render_html, to_visualization_graph


PLAN_QUERY = """
MATCH (consumer:Fact {revision:'head'})-[dependency:DEPENDS_ON]->(input:Fact {revision:'head'})
RETURN consumer, dependency, input
"""

HISTORY_QUERY = """
MATCH evidence = (change:File {repo_path:'authorization/access.js'})
  -[:CO_CHANGED]-(previous:File {repo_path:'media/unchanged.test.js'})
  <-[:HISTORY_OF]-(:CodeFile)<-[:HAS_INPUT]-(:TrialJob {id:'media'})
MATCH changed = (commit:Commit)-[:TOUCHED]->(change)
MATCH tested = (commit)-[:TOUCHED]->(previous)
RETURN evidence, changed, tested
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--history", action="store_true", help="read the optional native history trial store")
    args = parser.parse_args()
    query = HISTORY_QUERY if args.history else PLAN_QUERY
    captions = {"File": "repo_path", "CodeFile": "path", "TrialJob": "id", "Commit": "sha"}
    with relate.connect(str(args.store), read_only=True) as database:
        graph = to_visualization_graph(database.execute(query), node_caption=captions)
        html = render_html(
            graph,
            layout=Layout.HIERARCHICAL,
            layout_options={"direction": Direction.DOWN},
            height="100vh",
            fit=True,
            theme="light",
        ).data
    args.output.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()
