"""Read and verify the complete recorded public Relate #1151 planning graph."""

from collections import defaultdict, deque
from contextlib import contextmanager
import gzip
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import relate


DEFAULT_PROOF = Path(__file__).with_name("relate-repository-proof")
REVISIONS = ("base", "head")

FACTS = """
MATCH (fact:Fact) WHERE fact.revision = $revision
RETURN fact.key AS key, fact.kind AS kind, fact.name AS name,
       fact.blob AS blob, fact.mode AS mode
ORDER BY kind, name
"""

DEPENDENCIES = """
MATCH (source:Fact)-[edge:DEPENDS_ON]->(target:Fact)
WHERE source.revision = $revision AND target.revision = $revision
RETURN source, edge, target
ORDER BY source.key, target.key
"""

REVERSE_DEPENDENCIES = """
MATCH (source:Fact)-[edge:DEPENDS_ON]->(target:Fact {key: $key})
RETURN source, edge, target ORDER BY source.key
"""

OUTGOING_DEPENDENCIES = """
MATCH (source:Fact {key: $key})-[edge:DEPENDS_ON]->(target:Fact)
RETURN source, edge, target ORDER BY target.kind, target.name
"""

MODULES = """
MATCH (source:Fact {kind: 'component'})-[edge:DEPENDS_ON]->(target:Fact {kind: 'component'})
WHERE source.revision = $revision AND target.revision = $revision
  AND source.name IN $packages AND target.name IN $packages
RETURN source, edge, target ORDER BY source.name, target.name
"""

OVERVIEW = """
MATCH (source:Fact)-[edge:DEPENDS_ON]->(target:Fact)
WHERE source.revision = $revision AND target.revision = $revision
  AND source.name IN $nodes AND target.name IN $nodes AND target.kind = 'component'
RETURN source, edge, target ORDER BY source.name, target.name
"""

DIFF = """
MATCH (source:Fact {kind: 'component'})-[edge:DEPENDS_ON]->(target:Fact {kind: 'file'})
WHERE source.revision = $revision AND target.revision = $revision
  AND source.name IN $owners AND target.name IN $paths
RETURN source, edge, target ORDER BY target.name, source.name
"""

WITNESS = """
UNWIND $witness AS step
MATCH (source:Fact {key: step.source})-[edge:DEPENDS_ON]->(target:Fact {key: step.target})
WHERE edge.evidence = step.evidence
RETURN source, edge, target ORDER BY step.position
"""

TASK_CONTEXT = """
MATCH (source:Fact {key: $task})-[edge:DEPENDS_ON]->(target:Fact {kind: 'component'})
RETURN source, edge, target
UNION ALL
MATCH (:Fact {key: $task})-[:DEPENDS_ON]->(source:Fact {kind: 'component'})
      -[edge:DEPENDS_ON]->(target:Fact {kind: 'component'})
RETURN source, edge, target
"""

TASK_FACTS = """
MATCH (task:Fact {kind: 'task', revision: $revision})
RETURN task ORDER BY task.name
"""

COUNTS = """
MATCH (fact:Fact)
RETURN fact.revision AS revision, fact.kind AS kind, count(fact) AS count
ORDER BY revision, kind
"""

EDGE_COUNTS = """
MATCH (source:Fact)-[edge]->(target:Fact)
RETURN source.revision AS revision, target.revision AS target_revision,
       source.kind AS source_kind, target.kind AS target_kind, type(edge) AS type,
       count(edge) AS count
ORDER BY revision, target_revision, source_kind, target_kind, type
"""

OVERVIEW_NODES = (
    "rust-engine--relate", "rust-light--relate-executor", "rust-light--relate-markdown",
    "rust-storage--relate-cli", "rust-storage--relate-storage", "test-relate", "test-relate-cli",
    "test-relate-executor", "test-relate-markdown", "test-relate-storage", "relate",
    "relate-catalog", "relate-cli", "relate-core", "relate-executor", "relate-markdown",
    "relate-parser", "relate-storage", "relate-test-support",
)

QUERIES = {
    "facts": FACTS.strip(),
    "counts": COUNTS.strip(),
    "edge_counts": EDGE_COUNTS.strip(),
    "modules": MODULES.strip(),
    "overview": OVERVIEW.strip(),
    "diff": DIFF.strip(),
    "reverse_dependencies": REVERSE_DEPENDENCIES.strip(),
    "outgoing_dependencies": OUTGOING_DEPENDENCIES.strip(),
    "dependencies": DEPENDENCIES.strip(),
    "witness": WITNESS.strip(),
    "task_context": TASK_CONTEXT.strip(),
    "task_facts": TASK_FACTS.strip(),
}


def load_proof(proof_dir=DEFAULT_PROOF):
    proof = json.loads((Path(proof_dir) / "receipt.json").read_bytes())
    if proof["schema_version"] != 1 or proof["repository"] != "relatedb/relate" or proof["pull_request"] != 1151:
        raise ValueError("unexpected public repository proof")
    return proof


def store_bytes(proof=None, proof_dir=DEFAULT_PROOF):
    """Return the unmodified byte stream, verified against the recorded plan receipt."""
    if proof is None:
        proof = load_proof(proof_dir)
    compressed = (Path(proof_dir) / "graph.rl.gz").read_bytes()
    provenance = proof["provenance"]
    if hashlib.sha256(compressed).hexdigest() != provenance["gzip_sha256"]:
        raise ValueError("compressed graph checksum does not match the receipt")
    contents = gzip.decompress(compressed)
    if hashlib.sha256(contents).hexdigest() != provenance["store_sha256"]:
        raise ValueError("Relate store checksum does not match the recorded plan")
    return contents


@contextmanager
def open_store(proof=None, proof_dir=DEFAULT_PROOF):
    with TemporaryDirectory(prefix="corelate-repository-proof-") as temporary:
        store = Path(temporary) / "graph.rl"
        store.write_bytes(store_bytes(proof, proof_dir))
        with relate.connect(str(store), read_only=True) as database:
            yield database


def fact_key(revision, kind, name):
    return json.dumps([revision, kind, name], separators=(",", ":"), ensure_ascii=False)


def query_modules(database, proof, revision):
    return list(database.execute(MODULES, {"revision": revision, "packages": sorted(proof["package_roots"])}))


def query_overview(database, proof, revision):
    return list(database.execute(OVERVIEW, {"revision": revision, "nodes": list(OVERVIEW_NODES)}))


def query_diff(database, proof, revision):
    params = {"revision": revision, "paths": proof["changed_paths"],
              "owners": ["documentation", *sorted(proof["package_roots"])]}
    return list(database.execute(DIFF, params))


def query_witness(database, proof, task_id, revision):
    """Read the exact frozen witness, or the real direct context for a zero-path task."""
    task = proof["groups"][task_id]
    frozen = task["frozen_paths"].get(revision)
    if not frozen:
        return query_task_context(database, task_id, revision)
    return query_witness_edges(database, reversed(frozen), f"{task_id} at {revision}")


def query_task_context(database, task_id, revision):
    return list(database.execute(TASK_CONTEXT, {"task": fact_key(revision, "task", task_id)}))


def workspace_dependency_layers(packages, edges):
    parents = {name: set() for name in packages}
    for edge in edges:
        parents[edge["to"]].add(edge["from"])
    layers, placed = [], set()
    while len(placed) < len(parents):
        layer = sorted(name for name, sources in parents.items() if name not in placed and sources <= placed)
        if not layer:
            raise ValueError("The recorded workspace dependency graph is cyclic")
        layers.append(layer)
        placed.update(layer)
    return layers


def query_omission_evidence(database, data):
    """Requery all recorded inputs, then keep the native rows used to explain each omission."""
    workspace = data["package_roots"]
    changed = {change["path"] for change in data["changes"]}
    reviewed = {}
    for revision in REVISIONS:
        reviewed[revision] = defaultdict(list)
        for row in database.execute(DEPENDENCIES, {"revision": revision}):
            reviewed[revision][row["source"]["key"]].append(row)

    explanations, graph_rows = {}, {}
    for group in data["groups"]:
        if group["decision"] != "would_skip":
            continue
        task, root = group["id"], group["package"]
        revisions = {}
        for revision, adjacency in reviewed.items():
            start = fact_key(revision, "task", task)
            scope = inspect_task(start, adjacency, changed)
            if scope["changed_paths"] or scope["inputs"] != group[revision]["inputs"]:
                raise ValueError(f"Omission evidence disagrees with the verified receipt for {task} at {revision}")
            root_key = fact_key(revision, "component", root)
            test_inputs, package_owner = next((first, second) for first in adjacency[start]
                                              for second in adjacency[first["target"]["key"]]
                                              if second["target"]["key"] == root_key)
            packages, pending, file_rows, package_rows = {root: root_key}, deque([root_key]), {}, []
            while pending:
                current = pending.popleft()
                for row in adjacency[current]:
                    target = row["target"]
                    name = target["name"]
                    if target["kind"] == "file":
                        file_rows[name] = row
                    elif name in workspace:
                        package_rows.append(row)
                        if name not in packages:
                            packages[name] = target["key"]
                            pending.append(target["key"])

            links = [{"from": row["source"]["name"], "to": row["target"]["name"]} for row in package_rows]
            revisions[revision] = {
                "inputs": scope["inputs"], "changed": len(scope["changed_paths"]), "packages": list(packages),
                "package_edges": links, "files": file_rows, "rows": [test_inputs, package_owner, *package_rows],
            }

        base, head = (revisions[revision] for revision in REVISIONS)
        if base["package_edges"] != head["package_edges"]:
            raise ValueError(f"Expected the same recorded workspace dependency graph on both revisions for {task}")
        unchanged = defaultdict(list)
        for name, row in head["files"].items():
            earlier = base["files"].get(name)
            if name in changed or earlier is None:
                continue
            same_file = all(earlier["target"][key] == row["target"][key] for key in ("blob", "mode"))
            if same_file:
                unchanged[row["source"]["name"]].append(name)

        # Use a recorded test example where available. Other nodes show a small sample of real unchanged files.
        test_examples = {source["path"] for source in group["source_examples"] if source.get("unchanged")}
        samples = []
        for layer in workspace_dependency_layers(head["packages"], head["package_edges"]):
            candidates = [path for package in layer for path in unchanged[package]]
            if not candidates or len(samples) >= 3:
                continue
            samples.append(min(candidates, key=lambda path: (path not in test_examples, not path.endswith("/src/lib.rs"),
                                                             not path.endswith(".rs"), len(path), path)))
        if not samples:
            raise ValueError(f"No unchanged representative inputs found for {task}")

        explanations[task] = {
            "task_id": task, "package": root, "packages": head["packages"],
            "direct_packages": [edge["to"] for edge in head["package_edges"] if edge["from"] == root],
            "package_edges": head["package_edges"], "files": samples,
            "sample_files": [{"package": head["files"][path]["source"]["name"], "path": path} for path in samples],
            **{revision: {key: revisions[revision][key] for key in ("inputs", "changed")} for revision in REVISIONS},
        }
        graph_rows[task] = [*head["rows"], *(head["files"][path] for path in samples)]
    return explanations, graph_rows


def query_task_facts(database, revision):
    return list(database.execute(TASK_FACTS, {"revision": revision}))


def query_witness_edges(database, edges, description):
    witness = [{**edge, "position": position} for position, edge in enumerate(edges)]
    rows = list(database.execute(WITNESS, {"witness": witness}))
    if len(rows) != len(witness):
        raise ValueError(f"recorded path is incomplete for {description}")
    return rows


def query_impact_path(database, task_id, impact):
    """Requery an exact task-to-change path and retain the original graph entities."""
    changed = impact["changed"]
    edges = [{"source": row["source"]["key"], "target": row["target"]["key"], "evidence": row["edge"]["evidence"]}
             for row in impact["edges"]]
    rows = query_witness_edges(database, edges, f"{task_id} and {changed}")
    if export_rows(rows) != impact["edges"]:
        raise ValueError(f"recorded impact path disagrees for {task_id} and {changed}")
    return rows


def export_rows(rows):
    return [{"source": row["source"].properties, "target": row["target"].properties,
             "edge": {"type": row["edge"].type, **row["edge"].properties}} for row in rows]


def changed_files(inventory):
    base, head = (inventory[revision]["file"] for revision in REVISIONS)
    changes = []
    for path in sorted(base.keys() | head.keys()):
        before, after = base.get(path), head.get(path)
        if before and after and (before["blob"], before["mode"]) == (after["blob"], after["mode"]):
            continue
        changes.append({"path": path, "status": "added" if before is None else "deleted" if after is None else "modified",
                        "base_blob": before["blob"] if before else None,
                        "head_blob": after["blob"] if after else None,
                        "base_mode": before["mode"] if before else None,
                        "head_mode": after["mode"] if after else None})
    return changes


def inspect_task(start, adjacency, changed):
    """Walk returned dependency rows from the task. Recover one shortest path per change."""
    queue, seen = deque([start]), {start: None}
    files, paths, input_edge_count = 0, [], 0
    while queue:
        source = queue.popleft()
        for row in adjacency[source]:
            input_edge_count += 1
            target = row["target"]
            key = target["key"]
            if key in seen:
                continue
            seen[key] = row
            queue.append(key)
            if target["kind"] != "file":
                continue
            files += 1
            if target["name"] in changed:
                steps, step = [], row
                while step is not None:
                    steps.append(step)
                    step = seen[step["source"]["key"]]
                paths.append({"changed": target["name"], "edges": list(reversed(steps))})
    paths.sort(key=lambda result: result["changed"])
    context = adjacency[start].copy()
    for row in adjacency[start]:
        context.extend(edge for edge in adjacency[row["target"]["key"]] if edge["target"]["kind"] == "component")
    return {"inputs": files, "input_edge_count": input_edge_count,
            "changed_paths": [result["changed"] for result in paths], "paths": paths, "context": context}


def frozen_witness(witness, edges, task_key, changed):
    if not witness:
        return False
    return (
        witness[-1]["source"] == task_key
        and json.loads(witness[0]["target"])[2] in changed
        and all(left["source"] == right["target"] for left, right in zip(witness, witness[1:]))
        and all((edge["source"], edge["target"], edge["evidence"]) in edges for edge in witness)
    )


def verify_source_examples(groups, inventory):
    base, head = (inventory[revision]["file"] for revision in REVISIONS)
    for group in groups.values():
        for target in group["cargo_targets"] or []:
            if target["path"] not in head:
                raise ValueError(f"Cargo target missing from tested tree: {target['path']}")
        for example in group["source_examples"]:
            path, blob = example["path"], example["source_blob"]
            if head.get(path, {}).get("blob") != blob:
                raise ValueError(f"source example is not from the tested tree: {path}")
            if example.get("unchanged") and base.get(path, {}).get("blob") != blob:
                raise ValueError(f"unchanged example does not match the base tree: {path}")


def collect_data(database, proof):
    """Requery both exact revisions and verify the complete shadow decision receipt."""
    inventory = {revision: defaultdict(dict) for revision in REVISIONS}
    for revision in REVISIONS:
        for row in database.execute(FACTS, {"revision": revision}):
            inventory[revision][row["kind"]][row["name"]] = row
    changes = changed_files(inventory)
    changed = {row["path"] for row in changes}
    if sorted(changed) != proof["changed_paths"]:
        raise ValueError("the store diff does not match the exact frozen plan")

    groups = {name: {key: value for key, value in group.items() if key != "frozen_paths"}
              for name, group in proof["groups"].items()}
    verify_source_examples(groups, inventory)
    witnesses, revisions, overview, diff, modules = defaultdict(dict), {}, {}, {}, {}
    count_rows = list(database.execute(COUNTS))
    edge_count_rows = list(database.execute(EDGE_COUNTS))
    if any(row["revision"] != row["target_revision"] or row["type"] != "DEPENDS_ON" for row in edge_count_rows):
        raise ValueError("unexpected cross-revision or non-dependency edge in the recorded store")

    for revision in REVISIONS:
        facts = inventory[revision]
        if set(facts["task"]) != groups.keys() or not proof["package_roots"].keys() <= facts["component"].keys():
            raise ValueError(f"unexpected task or package roster at {revision}")
        kind_counts = {row["kind"]: row["count"] for row in count_rows if row["revision"] == revision}
        if kind_counts != {kind: len(rows) for kind, rows in facts.items()}:
            raise ValueError(f"fact counts disagree at {revision}")
        rows = export_rows(database.execute(DEPENDENCIES, {"revision": revision}))
        edge_counts = {f"{row['source_kind']}_{row['target_kind']}": row["count"]
                       for row in edge_count_rows if row["revision"] == revision}
        if len(rows) != sum(edge_counts.values()):
            raise ValueError(f"edge counts disagree at {revision}")
        revisions[revision] = {"files": len(facts["file"]), "components": len(facts["component"]),
                               "tasks": len(facts["task"]), "packages": len(proof["package_roots"]),
                               "edges": len(rows), "edge_kinds": edge_counts}

        adjacency, edges = defaultdict(list), set()
        for row in rows:
            source, target = row["source"]["key"], row["target"]["key"]
            adjacency[source].append(row)
            edges.add((source, target, row["edge"]["evidence"]))
        for name, task in groups.items():
            start = facts["task"][name]["key"]
            result = inspect_task(start, adjacency, changed)
            if bool(result["changed_paths"]) != (task["decision"] == "run"):
                raise ValueError(f"shadow decision disagrees for {name} at {revision}")
            frozen = proof["groups"][name]["frozen_paths"].get(revision, [])
            if bool(result["changed_paths"]) != frozen_witness(frozen, edges, start, changed):
                raise ValueError(f"frozen path disagrees for {name} at {revision}")
            task[revision] = {"changed_paths": result["changed_paths"], "inputs": result["inputs"]}
            witnesses[name][revision] = result

        overview[revision] = export_rows(query_overview(database, proof, revision))
        diff[revision] = export_rows(query_diff(database, proof, revision))
        if {row["target"]["name"] for row in diff[revision]} != changed & facts["file"].keys():
            raise ValueError(f"diff projection does not cover every changed file at {revision}")
        modules[revision] = export_rows(query_modules(database, proof, revision))

    totals = {"nodes": sum(row["count"] for row in count_rows), "edges": sum(row["count"] for row in edge_count_rows)}
    recorded = proof["recorded_counts"]
    if totals != {key: recorded[key] for key in totals} or recorded["files"] != {
        revision: revisions[revision]["files"] for revision in REVISIONS
    } or not recorded["traversal_complete"]:
        raise ValueError("the complete Relate store does not match the recorded counts")
    return {**{key: proof[key] for key in ("schema_version", "repository", "repository_url", "pull_request",
                                          "pull_request_url", "base", "tested_merge", "package_roots", "stage",
                                          "source_example", "existing_ci_job", "full_ci_required", "provenance")},
            "counts": {**totals, "revisions": revisions}, "changes": changes, "groups": list(groups.values()),
            "overview": overview, "diff": diff, "modules": modules, "witnesses": dict(witnesses), "queries": QUERIES,
            "inventory": {revision: {"files": sorted(inventory[revision]["file"]),
                                     "components": sorted(inventory[revision]["component"])} for revision in REVISIONS}}
