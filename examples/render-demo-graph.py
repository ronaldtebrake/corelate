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

TURBO_QUERY = """
MATCH evidence = (:Fact {kind:'task'})-[:DEPENDS_ON]->(:Fact)-[:TURBO_AFFECTED_BY]->(:Fact)
RETURN evidence
"""

PLAN_CAPTIONS = {
    "authorization/access.js": "Change",
    "media-behavior": "Media task",
    "report-export": "Export task",
    "media/unchanged.test.js": "Media test",
    "export/unchanged.test.js": "Export test",
}


def style_plan(graph):
    graph.color_nodes(property="kind", colors={
        "file": "#a3dbcf",
        "component": "#d4e8f5",
        "task": "#b4d2ef",
    })
    for node in graph.nodes:
        node.caption = PLAN_CAPTIONS.get(node.caption, node.caption)
        node.caption_size = 2
        node.size = 53
    for edge in graph.relationships:
        if edge.properties.get("evidence", "").endswith("#/components/media/depends_on"):
            edge.caption = "reviewed dependency"
            edge.color = "#0d5f8b"
            edge.width = 3


def style_turbo(graph):
    graph.color_nodes(property="kind", colors={"file": "#a3dbcf", "task": "#b4d2ef"})
    for node in graph.nodes:
        node.caption_size = 2
        node.size = 57
    for edge in graph.relationships:
        if edge.properties["type"] == "TURBO_AFFECTED_BY":
            edge.caption = "Turbo source evidence"
            edge.color = "#4e5596"
            edge.width = 3
        else:
            edge.caption = "reviewed test input"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    parser.add_argument("output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--history", action="store_true", help="read the optional native history trial store")
    mode.add_argument("--turbo", action="store_true", help="show imported Turbo evidence and its task bindings")
    args = parser.parse_args()
    query = TURBO_QUERY if args.turbo else HISTORY_QUERY if args.history else PLAN_QUERY
    captions = {"File": "repo_path", "CodeFile": "path", "TrialJob": "id", "Commit": "sha"}
    with relate.connect(str(args.store), read_only=True) as database:
        graph = to_visualization_graph(database.execute(query), node_caption=captions)
        if args.turbo:
            style_turbo(graph)
        elif not args.history:
            style_plan(graph)
        html = render_html(
            graph,
            layout=Layout.HIERARCHICAL,
            layout_options={"direction": Direction.RIGHT if args.turbo else Direction.DOWN},
            height="100vh",
            fit=True,
            theme="light",
        ).data
    args.output.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()
