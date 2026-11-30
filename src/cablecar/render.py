"""Render the JavaScript trial's selected paths using Relate's official renderer."""
from html import escape
from pathlib import Path
import json
import sys

import relate
from relate.viz import render_html, to_visualization_graph
from neo4j_viz import Direction, Layout

directory = Path(sys.argv[1])
data = json.loads((directory / "impact-view.json").read_text())
source = (directory / "impact.cypher").read_text().strip().removesuffix(";")
statements = source.split(";\n")
db = relate.connect(":memory:")
for statement in statements[:-1]:
    db.execute(statement.strip())
visualization = to_visualization_graph(db.execute(statements[-1].strip()))
native = render_html(
    visualization,
    layout=Layout.HIERARCHICAL,
    layout_options={"direction": Direction.DOWN},
    height="610px",
    fit=True,
    theme="light",
).data
frame = '<iframe title="Relate graph of the diff and test impact" srcdoc="' + escape(native, quote=True) + '"></iframe>'
payload = json.dumps(data, ensure_ascii=True).replace("<", "\\u003c")
page = (Path(__file__).parent / "impact.html").read_text()
before_graph, after_graph = page.split("__RELATE_GRAPH__", 1)
(directory / "impact.html").write_text(before_graph + frame + after_graph.replace("__IMPACT_DATA__", payload, 1))
