"""Render the recorded GitHub PR proof from its original Relate store."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path

import relate
from neo4j_viz import Direction, Layout
from relate.viz import render_html, to_visualization_graph


APPEARANCE = {
    "ChangedSource": ("PR change", "Base coverage"),
    "ObservedCoverage": ("Lines 1–3", "Base coverage"),
    "RuntimeTest": ("Base test", "Base coverage"),
    "TraceRevision": ("Exact base", "Base coverage"),
    "File": ("", "Git history"),
    "Commit": ("Prior commit", "Git history"),
    "CodeFile": ("Test file", "Test binding"),
    "TrialJob": ("Media job", "Test binding"),
}

EDGE_COLORS = {
    "MATCHED_COVERAGE": "#16618c",
    "OBSERVED_IN": "#16618c",
    "RAN_AT": "#16618c",
    "SOURCE_INPUT": "#16618c",
    "CO_CHANGED": "#915b17",
    "HISTORY_OF": "#915b17",
    "TOUCHED": "#915b17",
    "HAS_INPUT": "#28735a",
}


def render_view(paths, params, output):
    graph = to_visualization_graph([paths])
    for node in graph.nodes:
        label = node.properties["labels"][0]
        caption, strand = APPEARANCE[label]
        if label == "File":
            caption = "Git source" if node.properties["repo_path"] == params["changed"] else "Git test"
        node.caption = caption
        node.properties["evidence"] = strand
        node.caption_size = 2
        node.size = 58
    graph.color_nodes(property="evidence", colors={
        "Base coverage": "#bcddf4", "Git history": "#f4dbac", "Test binding": "#abdccc",
    })
    for edge in graph.relationships:
        edge.color = EDGE_COLORS[edge.properties["type"]]
        edge.width = 2.5

    html = render_html(
        graph, layout=Layout.HIERARCHICAL, layout_options={"direction": Direction.DOWN},
        height="100vh", fit=True, theme="light",
    ).data
    output.write_text(html, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("site_output", type=Path)
    args = parser.parse_args()

    receipt_bytes = (args.capture / "receipt.json").read_bytes()
    receipt = json.loads(receipt_bytes)
    query = (args.capture / "proof.cypher").read_text(encoding="utf-8")
    recommendation = receipt["recommendation"]
    params = {
        "changed": receipt["source"]["path"],
        "test": recommendation["base_runtime_matches"][0]["file"],
        "base": recommendation["base"]["commit"],
        "prior": receipt["supporting_commit"]["sha"],
    }
    store = gzip.decompress((args.capture / "trial-store.gz").read_bytes())
    if hashlib.sha256(store).hexdigest() != receipt["store_sha256"]:
        raise ValueError("hosted Relate store does not match the verified artifact")

    graphs = args.site_output / "graphs"
    evidence = args.site_output / "evidence"
    graphs.mkdir(parents=True, exist_ok=True)
    evidence.mkdir(parents=True, exist_ok=True)
    store_path = evidence / "hosted-proof.rl"
    store_path.write_bytes(store)
    (evidence / "hosted-proof.json").write_bytes(receipt_bytes)

    with relate.connect(str(store_path), read_only=True) as database:
        paths = database.execute(query, params).single()
        render_view(paths, params, graphs / "hosted-proof.html")
        for name, keys in {
            "runtime": ("runtime", "atBase", "job"),
            "history": ("history", "touchesSource", "touchesTest", "job"),
        }.items():
            render_view({key: paths[key] for key in keys}, params, graphs / f"hosted-{name}.html")
    comments = [f"// ${key} = {json.dumps(value)}" for key, value in params.items()]
    (evidence / "hosted-proof.cypher").write_text("\n".join(comments) + "\n\n" + query, encoding="utf-8")


if __name__ == "__main__":
    main()
