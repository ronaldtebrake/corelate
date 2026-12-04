"""Query the original Relate pilot store and render a public repository explorer."""

import argparse
import json
from pathlib import Path
import re

from neo4j_viz import Layout, VisualizationGraph
from relate.viz import render_html, to_visualization_graph

from relate_repository_queries import (
    collect_data, load_proof, open_store, query_diff, query_impact_path, query_modules, query_omission_evidence,
    query_task_context, query_witness, store_bytes, workspace_dependency_layers,
)


PALETTE = {
    "Engine and storage": "#b3cef0",
    "Client surfaces": "#cbbbf1",
    "Extensions": "#a5e0dc",
    "Test tools": "#d2d7e9",
    "Documentation": "#d9e1eb",
    "Dependency": "#c4d6e8",
    "Test inputs": "#adcddd",
    "Changed file": "#f6ce76",
    "Changed package": "#ffd48a",
    "Run": "#93dfbf",
    "Proposed omission": "#cbc5ee",
    "Focused omission": "#ae96dc",
    "Unchanged example file": "#dce4ec",
}
SECTIONS = {"relate": "Engine and storage", "surfaces": "Client surfaces",
            "extensions": "Extensions", "testing": "Test tools"}
ANCHORS = {
    "Engine and storage": (-575, -220, 5),
    "Client surfaces": (200, -220, 4),
    "Extensions": (-575, 240, 5),
    "Test tools": (200, 240, 4),
    "Documentation": (-165, 240, 3),
}
DATA_BLOCK = re.compile(r'<script type="application/json" id="(neo4j-viz-data-[^"]+)">(.*?)</script>', re.DOTALL)
STANDALONE_RENDER = re.compile(r'\.render\(\{model:(?P<model>[\w$]+),el:[\w$]+\}\);(?=</script>)')
VIEW_LOADER = """<script src="repository-graph.data.js"></script>
<script>
(() => {
  const views = window.relateRepositoryGraphs;
  const parameters = new URLSearchParams(location.search);
  const requested = parameters.get('view');
  const key = requested && Object.hasOwn(views, requested) ? requested : 'overview';
  let graph = views[key];
  const shardPrefix = 'decision-shard:';
  const omissions = key.startsWith('decision-omissions:');
  if (omissions || key.startsWith('decision-diff:')) {
    document.documentElement.dataset.graphScope = omissions ? 'omissions' : 'diff';
    if (window.parent !== window) graph = { ...graph, legend: { ...graph.legend, visible: false } };
    if (innerWidth >= 820) {
      const extent = axis => 2 * Math.max(...graph.nodes.map(node => Math.abs(node[axis]) + node.size));
      const zoom = Math.min(innerWidth * .85 / extent('x'), innerHeight * .82 / extent('y'));
      graph = { ...graph, options: { ...graph.options, fit: false, zoom } };
    }
  }
  if (key.startsWith(shardPrefix)) {
    const root = document.documentElement;
    root.dataset.graphScope = 'shard';
    const focus = parameters.get('focus');
    const path = key.slice(key.indexOf(':', shardPrefix.length) + 1);
    const task = graph.nodes.find(node => node.properties.kind === 'task' && node.properties.name === focus);
    const pair = task && views[`decision:${focus}:${path}`];
    if (pair) {
      const edges = new Set(pair.relationships.map(edge => edge.id));
      const sorted = [...pair.nodes].sort((a, b) => a.x - b.x);
      const xs = graph.nodes.map(node => node.x);
      const left = Math.min(...xs);
      const spacing = (Math.max(...xs) - left) / (sorted.length - 1);
      const y = Math.min(...graph.nodes.map(node => node.y)) - 86;
      const positions = new Map(sorted.map((node, index) => [node.id, { x: left + spacing * index, y }]));
      root.dataset.graphFocus = focus;
      graph = {
        ...graph,
        nodes: graph.nodes.map(node => positions.has(node.id) ? {
          ...node, ...positions.get(node.id), size: node.size + 7, captionSize: 3,
          color: node.properties.kind === 'file' ? '#f5bc4a' : node.properties.kind === 'task' ? '#64cfa4' : '#a2c3d9',
        } : node),
        relationships: graph.relationships.map(edge => edges.has(edge.id) ? {
          ...edge, width: 3.8, color: '#216549',
        } : { ...edge, width: 1.1, color: '#c3d1db' }),
      };
    }
  }
  document.getElementById('__DATA_ID__').textContent = JSON.stringify(graph);
  if (!omissions) return;

  const shard = key.split(':', 2)[1];
  const tasks = new Map(graph.nodes.filter(node => node.properties.kind === 'task' && node.properties.Decision === 'Could omit')
    .map(node => [String(node.id), node.properties.name]));
  window.corelateBindOmissionClicks = model => {
    model.on('change:last_event', () => {
      const event = model.get('last_event');
      if (event?.type !== 'node_click') return;
      const taskId = tasks.get(event.id);
      if (!taskId) return;
      const view = `decision-omissions:${shard}:${taskId}`;
      if (view === key || !Object.hasOwn(views, view)) return;
      if (window.parent === window) {
        parameters.set('view', view);
        window.location.search = parameters.toString();
      } else {
        const origin = window.location.protocol === 'file:' ? '*' : window.location.origin;
        window.parent.postMessage({ type: 'corelate:omission-select', taskId }, origin);
      }
    });
  };
})();
</script>"""


def shorter(name, width=25):
    if len(name) <= width:
        return name
    prefix, dot, extension = name.rpartition(".")
    if dot and len(extension) < 6:
        return f"{prefix[:width - len(extension) - 2]}…{dot}{extension}"
    return name[:width - 1] + "…"


def arrange_grid(nodes, left, top, columns, spacing=(158, 118)):
    for index, node in enumerate(sorted(nodes, key=lambda n: n.properties["name"])):
        row, column = divmod(index, columns)
        node.x = left + column * spacing[0]
        node.y = top + row * spacing[1]


def package_section(node, roots):
    name = node.properties["name"]
    if name == "documentation":
        return "Documentation"
    root = roots.get(name, "")
    return SECTIONS.get(root.split("/", 1)[0], "Test tools")


def style_overview(graph, roots, changed_names):
    by_section = {section: [] for section in ANCHORS}
    important = set()
    for node in graph.nodes:
        name = node.properties["name"]
        section = package_section(node, roots)
        by_section[section].append(node)
        node.properties["Source folder"] = roots.get(name, "docs/")
        node.properties["Layer"] = section
        node.properties["Role"] = "Changed package" if name in changed_names else section
        node.caption = shorter(name.removeprefix("relate-"), 17)
        node.size = 56 if name in changed_names else 44
        node.caption_size = 2 if name in changed_names else 1
        if name in changed_names:
            important.add(node.id)
    for section, (left, top, columns) in ANCHORS.items():
        arrange_grid(by_section[section], left, top, columns, (145, 98))
    for edge in graph.relationships:
        highlighted = edge.source in important or edge.target in important
        edge.caption = ""
        edge.color = "#bd8a39" if highlighted else "#b6c8dd"
        edge.width = 2 if highlighted else 1


def style_diff(graph):
    owners, changes = [], []
    for node in graph.nodes:
        name = node.properties["name"]
        if node.properties["kind"] == "file":
            changes.append(node)
            node.properties["Role"] = "Changed file"
            node.caption = shorter(Path(name).name)
            node.size = 44
        else:
            owners.append(node)
            node.properties["Role"] = "Changed package"
            node.caption = shorter(name.removeprefix("relate-"))
            node.size = 56
        node.caption_size = 1 if node.properties["kind"] == "file" else 2
    if len(changes) == 1:
        arrange_grid(owners, -165, 0, 1)
        arrange_grid(changes, 115, 0, 1)
    else:
        arrange_grid(owners, -420, -80, 1, (140, 180))
        arrange_grid(changes, -145, -245, 4, (177, 152))
    for edge in graph.relationships:
        edge.caption = ""
        edge.color = "#b49a62"
        edge.width = 2


def style_test(graph, task, changed_paths):
    task_node = next(node for node in graph.nodes if node.properties["kind"] == "task")
    by_id = {node.id: node for node in graph.nodes}
    outgoing = {}
    for edge in graph.relationships:
        outgoing.setdefault(edge.source, []).append(edge.target)
    layers = [[task_node.id]]
    visited = {task_node.id}
    while True:
        following = sorted({target for source in layers[-1] for target in outgoing.get(source, [])} - visited)
        if not following:
            break
        layers.append(following)
        visited.update(following)

    for column, ids in enumerate(layers):
        for row, node_id in enumerate(ids):
            node = by_id[node_id]
            node.x = column * 182
            node.y = (row - (len(ids) - 1) / 2) * 112
    for node in graph.nodes:
        name = node.properties["name"]
        if node.id == task_node.id:
            decision = "Run" if task["decision"] == "run" else "Proposed omission"
            role = decision
            node.caption = shorter(task["package"].removeprefix("relate-"), 22)
            node.properties["Decision"] = decision
        elif name in changed_paths:
            role = "Changed file"
            node.caption = shorter(Path(name).name)
        elif name.startswith("test-"):
            role = "Test inputs"
            node.caption = "Test inputs"
        else:
            role = "Dependency"
            node.caption = shorter(name.removeprefix("relate-"), 19)
        node.properties["Role"] = role
        node.size = 58 if role in {"Run", "Proposed omission", "Changed file"} else 44
        node.caption_size = 1 if role in {"Run", "Proposed omission", "Changed file"} else 2
        if node.id not in visited:
            node.x = (max(2, len(layers)) - 1) * 190
            node.y = 90
    for edge in graph.relationships:
        source = by_id[edge.source].properties["Role"]
        target = by_id[edge.target].properties["Role"]
        edge.caption = "" if len(graph.nodes) > 5 else (
            "test inputs" if source in {"Run", "Proposed omission"} else "depends on"
        )
        edge.color = "#2c8263" if target == "Changed file" else "#7d9cb8"
        edge.width = 3 if target == "Changed file" else 2


def style_decision(graph, task, path, rows, connected):
    by_id = {node.id: node for node in graph.nodes}
    task_node = next(node for node in graph.nodes if node.properties["kind"] == "task")
    file_node = next(node for node in graph.nodes if node.properties["name"] == path)
    inputs = {edge.target for edge in graph.relationships if edge.source == task_node.id}
    owners = {edge.source for edge in graph.relationships if edge.target == file_node.id}
    columns = {name: [] for name in ("file", "owner", "dependency", "inputs", "task")}
    decision = "Run" if task["decision"] == "run" else "Proposed omission"

    for node in graph.nodes:
        name = node.properties["name"]
        caption = name.removeprefix("relate-")
        if node.id == task_node.id:
            role, column = decision, "task"
            node.properties["Decision"] = decision
            node.properties["Selected file"] = path
            node.properties["File impact"] = "Dependency path" if connected else "No dependency path"
            caption = task["package"].removeprefix("relate-")
        elif node.id == file_node.id:
            role, column = "Changed file", "file"
            file = Path(path)
            caption = f"{file.parent.name}/{file.name}" if file.name == "mod.rs" else file.name
        elif node.id in inputs:
            role, column = "Test inputs", "inputs"
            caption = "Test inputs"
        elif not connected and node.id in owners:
            role, column = "Documentation" if name == "documentation" else "Changed package", "owner"
        else:
            role, column = "Dependency", "dependency"
        node.caption = shorter(caption, 19)
        node.caption_size = 1
        node.size = 29 if column in {"file", "task"} else 23
        node.properties["Role"] = role
        columns[column].append(node)

    if connected:
        chain = [row["source"].id for row in rows] + [rows[-1]["target"].id]
        step = min(145, 460 / (len(chain) - 1))
        for index, node_id in enumerate(chain):
            by_id[node_id].x = ((len(chain) - 1) / 2 - index) * step
            by_id[node_id].y = 0
    else:
        for column, x in (("file", -230), ("owner", -111), ("dependency", 15), ("inputs", 122), ("task", 230)):
            nodes = columns[column]
            arrange_grid(nodes, x, (1 - len(nodes)) * 29, 1, (0, 58))

    for edge in graph.relationships:
        edge.caption = ""
        edge.color = "#2c8263" if connected else "#ae8339" if edge.target == file_node.id else "#7596b4"
        edge.width = 2.4


def changed_rows_by_path(rows):
    by_path = {}
    for row in rows:
        if row.get("target") is not None:
            by_path.setdefault(row["target"]["name"], []).append(row)
    return by_path


def style_shard_decision(graph, groups, active, path):
    levels = {}
    for rows in active.values():
        for depth, row in enumerate(reversed(rows), 1):
            if row["source"]["kind"] == "component":
                levels[row["source"].id] = depth
    stages, reached = {}, []
    for node in graph.nodes:
        name, kind = node.properties["name"], node.properties["kind"]
        caption = name.removeprefix("relate-")
        node.caption_align = "bottom"
        node.caption_size = 3
        if kind == "file":
            node.properties["Role"] = "Changed file"
            node.x, node.y, node.size = 0, 0, 36
            file = Path(path)
            caption = f"{file.parent.name}/{file.name}" if file.name == "mod.rs" else file.name
        elif kind == "task":
            node.properties["Role"] = node.properties["Decision"] = "Run"
            node.properties["File impact"] = "Dependency path"
            node.size = 36
            caption = groups[name]["package"].removeprefix("relate-")
            reached.append(node)
        else:
            if name.startswith("test-"):
                node.properties["Role"] = "Test inputs"
                package = name.removeprefix("test-").removeprefix("relate-")
                caption = f"{shorter(package, 11)} inputs"
                node.caption_size = 2
            else:
                node.properties["Role"] = "Dependency"
            node.size = 29
            stages.setdefault(levels[node.id], []).append(node)
        node.caption = shorter(caption, 21 if kind == "file" else 18)

    column_width, row_height = 126, 78
    next_column = 1
    for nodes in [*(stages[depth] for depth in sorted(stages)), reached]:
        if nodes:
            columns = (len(nodes) + 4) // 5
            rows = (len(nodes) + columns - 1) // columns
            arrange_grid(nodes, next_column * column_width, -(rows - 1) * row_height / 2,
                         columns, (column_width, row_height))
            next_column += columns
    for node in graph.nodes:
        node.x -= (next_column - 1) * column_width / 2
    for edge in graph.relationships:
        edge.caption = ""
        edge.color = "#42866d"
        edge.width = 2.4


def shard_decision_views(groups, changes, native_impacts):
    shards = {}
    for task in groups:
        shards.setdefault(task["shard"], {})[task["id"]] = task
    for shard, tasks in shards.items():
        for path, (revision, file_rows) in changes.items():
            active = {task_id: native_impacts[(revision, task_id, path)] for task_id in tasks
                      if (revision, task_id, path) in native_impacts}
            rows = [{"file": file_rows[0]["target"]}]
            for witness in active.values():
                rows.extend(witness)
            graph = to_visualization_graph(rows)
            style_shard_decision(graph, tasks, active, path)
            yield f"decision-shard:{shard}:{path}", graph


def full_task_caption(package, *, single_line_width=12):
    # NVL auto-wraps these wide 12-character names inside a word.
    width = min(11, single_line_width) if package in {"relate-arrow", "relate-model", "relate-names"} else single_line_width
    if len(package) <= width:
        return package
    midpoint = (len(package) + 1) // 2
    boundaries = [offset for index, character in enumerate(package) if character == "-"
                  for offset in (index, index + 1) if max(offset, len(package) - offset) <= 11]
    split = min(boundaries, key=lambda offset: abs(offset - midpoint), default=midpoint)
    return f"{package[:split]}\n{package[split:]}"


def style_diff_decision(graph, groups):
    files, components, tasks = [], [], []
    for node in graph.nodes:
        name, kind, revision = (node.properties[key] for key in ("name", "kind", "revision"))
        node.caption_align = "bottom"
        node.caption_size = 1
        node.properties["Revision"] = "Tested merge" if revision == "head" else "Base"
        if kind == "file":
            path = Path(name)
            node.properties["Role"] = "Changed file"
            node.caption = f"{path.parent.name}/{path.name}" if path.name == "mod.rs" else path.name
            if path.parts[:2] == ("docs", "adr"):
                node.caption = f"ADR {path.name.split('-', 1)[0]}"
            node.size = 34
            files.append(node)
        elif kind == "task":
            package = groups[name]["package"]
            node.properties["Role"] = node.properties["Decision"] = "Run"
            node.properties["Package"] = package
            node.caption = full_task_caption(package)
            node.size = 64
            tasks.append(node)
        else:
            is_input = name.startswith("test-")
            node.properties["Role"] = "Test inputs" if is_input else "Dependency"
            package = name.removeprefix("test-").removeprefix("relate-")
            node.caption = f"{package} inputs" if is_input else package
            node.size = 34 if is_input else 39
            components.append(node)
        if revision == "base":
            node.caption += " (base)"

    outgoing = {node.id: set() for node in graph.nodes}
    for edge in graph.relationships:
        outgoing[edge.source].add(edge.target)
    stages, placed = [], {node.id for node in files}
    while components:
        stage = [node for node in components if outgoing[node.id] <= placed]
        if not stage:
            raise ValueError("Full diff witnesses cannot be arranged in dependency order")
        placed.update(node.id for node in stage)
        components = [node for node in components if node.id not in placed]
        stages.append(stage)

    def rail(nodes, left, limit, spacing):
        columns = max(1, (len(nodes) + limit - 1) // limit)
        rows = (len(nodes) + columns - 1) // columns
        arrange_grid(nodes, left, -(rows - 1) * spacing[1] / 2, columns, spacing)
        return left + (columns - 1) * spacing[0]

    right = rail(files, 0, 7, (194, 79))
    file_ids = {node.id for node in files}
    for stage in stages:
        right = rail(stage, right + 141, 5, (134, 101))
    right = rail(tasks, right + 169, 5, (211, 144))
    for node in graph.nodes:
        node.x -= right / 2
    for edge in graph.relationships:
        edge.caption = ""
        if edge.target in file_ids:
            edge.color, edge.width = "#96a9b5", 1.65
        else:
            edge.color, edge.width = "#55977d", 2.15


def style_omission_evidence(graph, evidence, row):
    nodes = {node.properties["name"]: node for node in graph.nodes}
    task = next(node for node in graph.nodes if node.properties["kind"] == "task")
    packages = evidence["packages"]
    inputs = next(node for name, node in nodes.items() if node.properties["kind"] == "component" and name not in packages)
    layers = [[task.properties["name"]], [inputs.properties["name"]],
              *workspace_dependency_layers(packages, evidence["package_edges"])]
    has_example = {sample["package"] for sample in evidence["sample_files"]}
    spacing = min(262, 1200 / (len(layers) - 1))
    radius = min(64, (spacing - 10) / 2)
    for column, layer in enumerate(layers):
        for offset, name in enumerate(sorted(layer, key=lambda value: (value in has_example, value))):
            node = nodes[name]
            node.x = (column - (len(layers) - 1) / 2) * spacing
            node.y, node.size = row + offset * 151, radius
            node.caption_align, node.caption_size = "bottom", 1
    task.properties["Role"], task.properties["Selected omission"] = "Focused omission", True
    inputs.properties["Role"], inputs.caption = "Test inputs", "Test inputs"
    for name in packages:
        package = nodes[name]
        package.properties["Role"] = "Dependency"
        package.caption = full_task_caption(name)

    by_id = {node.id: node for node in graph.nodes}
    for edge in graph.relationships:
        source, target = by_id[edge.source], by_id[edge.target]
        edge.caption = ""
        edge.color, edge.width = "#765ba4", 2.8
        if target.properties["kind"] == "file":
            path = Path(target.properties["name"])
            target.x, target.y, target.size = source.x, source.y + 151, 60
            short_path = f"{path.parent.name}/{path.name}"
            target.caption = short_path if len(short_path) <= 12 else full_task_caption(path.name, single_line_width=11)
            target.caption_align, target.caption_size = "bottom", 1
            target.properties["Role"] = "Unchanged example file"
            edge.color, edge.width = "#8499ad", 2.0


def with_diff_omissions(reached_graph, omitted, evidence, graph_rows):
    focus = evidence["task_id"]
    featured = to_visualization_graph(graph_rows[focus])
    context_rows = [row for name in omitted if name != focus for row in graph_rows[name]
                    if row["source"]["kind"] == "task"]
    context = to_visualization_graph(context_rows) if context_rows else VisualizationGraph([], [])
    omitted_nodes = [*context.nodes, *featured.nodes]
    tasks = sorted((node for node in omitted_nodes if node.properties["kind"] == "task"),
                   key=lambda node: omitted[node.properties["name"]]["package"])
    if {task.properties["name"] for task in tasks} != omitted.keys():
        raise ValueError("The whole-diff graph is missing a proposed omission")
    by_id = {node.id: node for node in context.nodes}
    first_row = max(node.y + node.size for node in reached_graph.nodes) + 121
    regular = [node for node in tasks if node.id in by_id]
    columns = 7
    for offset in range(0, len(regular), columns):
        row = regular[offset:offset + columns]
        for column, node in enumerate(row):
            node.x = (column - (len(row) - 1) / 2) * 150
            node.y = first_row + (offset // columns) * 175

    for node in tasks:
        group = omitted[node.properties["name"]]
        package = group["package"]
        node.size = 64
        node.caption_align = "bottom"
        node.caption_size = 1
        node.caption = full_task_caption(package)
        node.properties.update({
            "Role": "Proposed omission",
            "Decision": "Could omit",
            "Package": package,
            "Reason": "No recorded dependency path to a changed file on either revision.",
            "Changed files reached on base": len(group["base"]["changed_paths"]),
            "Changed files reached on tested merge": len(group["head"]["changed_paths"]),
            "File inputs on base": group["base"]["inputs"],
            "File inputs on tested merge": group["head"]["inputs"],
        })

    for edge in context.relationships:
        source, target = by_id[edge.source], by_id[edge.target]
        target.x, target.y, target.size = source.x, source.y + 92, 12
        target.caption = ""
        target.properties["Role"] = "Test inputs"
        edge.caption = ""
        edge.color, edge.width = "#9aa8b2", 1.35

    style_omission_evidence(featured, evidence, first_row + 175 * ((len(regular) + columns - 1) // columns) + 29)
    # Keep one node per Relate identity if a workspace dependency is also visible in the run paths.
    nodes = {node.id: node for node in [*omitted_nodes, *reached_graph.nodes]}
    edges = {edge.id: edge for edge in [*reached_graph.relationships, *context.relationships, *featured.relationships]}
    center = (min(node.y - node.size for node in nodes.values()) + max(node.y + node.size for node in nodes.values())) / 2
    positioned = [node.model_copy(update={"y": node.y - center}) for node in nodes.values()]
    return VisualizationGraph(positioned, list(edges.values()))


def full_diff_views(database, data, changes, native_impacts, omission_rows):
    shards = {}
    for group in data["groups"]:
        shards.setdefault(group["shard"], {})[group["id"]] = group
    for shard, groups in shards.items():
        rows = [{"file": file_rows[0]["target"]} for _, file_rows in changes.values()]
        for task_id, group in groups.items():
            if group["decision"] != "run":
                continue
            witnesses = data["witnesses"][task_id]
            head = {impact["changed"] for impact in witnesses["head"]["paths"]}
            for revision in ("head", "base"):
                for impact in witnesses[revision]["paths"]:
                    path = impact["changed"]
                    if revision == "base" and path in head:
                        continue
                    key = (revision, task_id, path)
                    if key not in native_impacts:
                        native_impacts[key] = query_impact_path(database, task_id, impact)
                    rows.extend(native_impacts[key])
        graph = to_visualization_graph(rows)
        if {node.properties["name"] for node in graph.nodes if node.properties["kind"] == "task"} != {
            task_id for task_id, group in groups.items() if group["decision"] == "run"
        }:
            raise ValueError(f"Full diff graph does not cover every retained task in {shard}")
        style_diff_decision(graph, groups)
        yield f"decision-diff:{shard}", graph
        omitted = {name: group for name, group in groups.items() if group["decision"] == "would_skip"}
        if omitted:
            preferred = data["omission_example"]["task_id"]
            default = preferred if preferred in omitted else next(iter(omitted))
            for name in omitted:
                full_graph = with_diff_omissions(graph, omitted, data["omission_evidence"][name], omission_rows)
                yield f"decision-omissions:{shard}:{name}", full_graph
                if name == default:
                    yield f"decision-omissions:{shard}", full_graph


def package_views(database, proof, data, omission_rows):
    changed = {change["path"] for change in data["changes"]}
    diff = query_diff(database, proof, "head")
    changed_owners = {row["source"].properties["name"] for row in diff if row.get("source") is not None}
    overview = query_modules(database, proof, "head")
    # Keep isolated packages in the map as well as endpoints of package dependencies.
    overview += list(database.execute("""
        MATCH (package:Fact {kind:'component', revision:'head'})
        WHERE package.name IN $names
        RETURN package ORDER BY package.name
    """, {"names": sorted(proof["package_roots"])}))
    graph = to_visualization_graph(overview)
    if len(graph.nodes) != len(proof["package_roots"]):
        raise ValueError("Package map does not cover the complete workspace")
    style_overview(graph, proof.get("package_roots", {}), changed_owners)
    yield "overview", graph
    graph = to_visualization_graph(diff)
    style_diff(graph)
    yield "diff", graph

    head_diff = changed_rows_by_path(diff)
    base_diff = changed_rows_by_path(query_diff(database, proof, "base")) if changed - head_diff.keys() else {}
    changes = {name: ("head", head_diff[name]) if name in head_diff else ("base", base_diff[name])
               for name in (change["path"] for change in data["changes"])}
    for name, (_, rows) in changes.items():
        graph = to_visualization_graph(rows)
        style_diff(graph)
        yield f"change:{name}", graph

    native_impacts = {}
    for task in data["groups"]:
        for revision, suffix in (("head", ""), ("base", "@base")):
            rows = query_witness(database, proof, task["id"], revision)
            graph = to_visualization_graph(rows)
            style_test(graph, task, changed)
            yield task["id"] + suffix, graph

        if task["decision"] == "run":
            for impact in data["witnesses"][task["id"]]["head"]["paths"]:
                path = impact["changed"]
                rows = query_impact_path(database, task["id"], impact)
                native_impacts[("head", task["id"], path)] = rows
                graph = to_visualization_graph(rows)
                style_test(graph, task, {path})
                yield f"impact:{task['id']}:{path}", graph

    for task in data["groups"]:
        task_id = task["id"]
        witnesses = {revision: {impact["changed"]: impact for impact in result["paths"]}
                     for revision, result in data["witnesses"][task_id].items()}
        contexts = {}
        for path, (revision, file_rows) in changes.items():
            impact = witnesses[revision].get(path)
            if impact:
                key = (revision, task_id, path)
                if key not in native_impacts:
                    native_impacts[key] = query_impact_path(database, task_id, impact)
                rows = native_impacts[key]
            else:
                if revision not in contexts:
                    contexts[revision] = query_task_context(database, task_id, revision)
                rows = [*file_rows, *contexts[revision]]
            graph = to_visualization_graph(rows)
            style_decision(graph, task, path, rows, bool(impact))
            yield f"decision:{task_id}:{path}", graph
    yield from shard_decision_views(data["groups"], changes, native_impacts)
    yield from full_diff_views(database, data, changes, native_impacts, omission_rows)


def write_graphs(rows, target):
    rendered = {}
    template = None
    for view, graph in rows:
        graph.color_nodes(property="Role", colors=PALETTE)
        document = render_html(graph, layout=Layout.COORDINATE, height="100vh", theme="light", fit=len(graph.nodes) > 1,
                               show_layout_button=False).data
        block = DATA_BLOCK.search(document)
        if not block:
            raise ValueError("Missing Relate renderer data block")
        rendered[view] = json.loads(block[2])
        if template is None:
            template = (document[:block.start(2)] + "{}" + document[block.end(2):block.end()]
                        + VIEW_LOADER.replace("__DATA_ID__", block[1]) + document[block.end():])
            # Subscribe to the official standalone widget's click events without replacing its renderer.
            template, bound_models = STANDALONE_RENDER.subn(
                lambda match: f"{match[0]}window.corelateBindOmissionClicks?.({match['model']});", template)
            if bound_models != 1:
                raise ValueError("Missing standalone Relate widget model for graph click events")
    if not template or "overview" not in rendered or "diff" not in rendered:
        raise ValueError("Missing repository graph views")
    (target / "repository-graph.html").write_text(template, encoding="utf-8")
    (target / "repository-graph.data.js").write_text(
        "window.relateRepositoryGraphs = " + json.dumps(rendered, separators=(",", ":")) + ";\n", encoding="utf-8"
    )
    print(f"Rendered {len(rendered)} views from the original Relate store")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    evidence = args.output / "evidence"
    graphs = args.output / "graphs"
    evidence.mkdir(parents=True, exist_ok=True)
    graphs.mkdir(parents=True, exist_ok=True)
    proof = load_proof()
    with open_store(proof) as database:
        data = collect_data(database, proof)
        data["omission_evidence"], omission_rows = query_omission_evidence(database, data)
        data["omission_example"] = next(item for item in data["omission_evidence"].values()
                                        if item["package"] == data["source_example"]["package"])
        write_graphs(package_views(database, proof, data, omission_rows), graphs)
    (evidence / "repository-1151.rl").write_bytes(store_bytes(proof))
    payload = json.dumps(data, ensure_ascii=True, separators=(",", ":"))
    (evidence / "repository-1151.json").write_text(payload + "\n", encoding="utf-8")
    (evidence / "repository-1151.js").write_text("globalThis.repositoryProof = " + payload + ";\n", encoding="utf-8")
    queries = ["// These are the Cypher statements used to create the repository projections.",
               "// Use examples/inspect-relate-repository.js to replay impact with bound parameters.", ""]
    for name, query in data["queries"].items():
        queries.extend((f"// {name}", query.strip() + ";", ""))
    (evidence / "repository-1151.cypher").write_text("\n".join(queries), encoding="utf-8")


if __name__ == "__main__":
    main()
