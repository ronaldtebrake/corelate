"""Render a public CoRelate pilot graph excerpt with Relate's visualization API."""

import argparse
import json
from pathlib import Path

import relate
from neo4j_viz import Layout
from relate.viz import render_html, to_visualization_graph


ADD_FACTS = """
UNWIND $nodes AS node
CREATE (:Fact {
  key:node.key, kind:node.kind, name:node.name,
  revision:node.revision, blob:node.blob, mode:node.mode
})
"""
ADD_DEPENDENCIES = """
UNWIND $edges AS edge
MATCH (source:Fact {key:edge.source}), (target:Fact {key:edge.target})
CREATE (source)-[:DEPENDS_ON {evidence:edge.evidence}]->(target)
"""
READ_DEPENDENCIES = """
MATCH (source:Fact)-[dependency:DEPENDS_ON]->(target:Fact)
RETURN source, dependency, target
"""
COLORS = {
    "Run": "#92d7b4",
    "Omit": "#c2c6e7",
    "Changed file": "#f6cf73",
    "Dependency": "#d8e6e2",
}


def style_graph(graph, excerpt):
    successors = {edge["source"]: edge["target"] for edge in excerpt["edges"]}
    coordinates = {}
    for row, start in enumerate((excerpt["selected_task"], excerpt["omitted_task"])):
        key, column = start, 0
        while key is not None:
            if key in coordinates:
                raise ValueError(f"Expected two separate paths, found repeated node {key}")
            coordinates[key] = (column * 145, row * 160)
            key = successors.get(key)
            column += 1

    for node in graph.nodes:
        key = node.properties["key"]
        name = node.properties["name"]
        if key == excerpt["selected_task"]:
            label, role = "Executor", "Run"
        elif key == excerpt["omitted_task"]:
            label, role = "Markdown", "Omit"
        elif key in excerpt["changed_files"]:
            label, role = "Changed file", "Changed file"
        else:
            label = "Test inputs" if name.startswith("test-") else name.removeprefix("relate-")
            if label == "markdown":
                label = "MD crate"
            role = "Dependency"
        node.caption, node.properties["Role"] = label, role
        node.size, node.caption_size = 43, 2
        node.x, node.y = coordinates[key]
    graph.color_nodes(property="Role", colors=COLORS)
    for edge in graph.relationships:
        edge.caption = ""
        edge.color = "#598479"
        edge.width = 3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    excerpt = json.loads(args.receipt.read_text(encoding="utf-8"))["graph_excerpt"]

    # This excerpt only illustrates the paths. The original full graph produced the decisions.
    with relate.connect(":memory:") as database:
        database.execute(ADD_FACTS, {"nodes": excerpt["nodes"]})
        database.execute(ADD_DEPENDENCIES, {"edges": excerpt["edges"]})
        graph = to_visualization_graph(database.execute(READ_DEPENDENCIES))
        if len(graph.nodes) != len(excerpt["nodes"]) or len(graph.relationships) != len(excerpt["edges"]):
            raise ValueError("Rendered excerpt does not match the recorded graph")
        style_graph(graph, excerpt)
        html = render_html(
            graph,
            layout=Layout.COORDINATE,
            height="100vh",
            theme="light",
            fit=True,
            show_search_button=False,
            show_layout_button=False,
        ).data
        args.output.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()
