# CoRelate

**See why an unchanged test should run.** A pull request can break a test without changing its file. CoRelate reads the Git diff and uses Relate to show the evidence connecting a changed file to an exact test and its CI job. It produces an advisory plan while full CI runs independently.

[How it works](#how-it-works) · [Hosted proof](#hosted-proof) · [SDLC](#sdlc) · [Explore the graph](https://ronaldtebrake.github.io/corelate/#hosted-proof)

## Inspect the hosted proof locally

Use Node.js 22 or newer, npm, and Git. The pinned Relate SDK requires glibc 2.39 or newer on Linux x64. Ubuntu 24.04 meets that requirement.

```sh
git clone https://github.com/ronaldtebrake/corelate.git
cd corelate
npm ci
node examples/inspect-hosted-proof.js
```

The inspector verifies the original CI store against the checked-in receipt, then opens it read-only with the Relate JavaScript SDK. It prints the exact PR base and CI merge tree, the selected test and job, the prior co-change commit, the observed base coverage, and the independent CI outcomes. The unpacked graph is saved to a new `.corelate/hosted-proof-*/graph.rl` path, printed by the command. [Checked-in receipt](examples/hosted-proof/receipt.json)

## How it works

1. **Collect evidence at the base.** The synthetic fixture records per-test Node V8 coverage in a normalized receipt. Relate’s first-party `git-to-graph` importer adds `CO_CHANGED` file relationships and `TOUCHED` edges from the supporting commits. The hosted PR uses a verified artifact from its exact base and execution variant. [Base evidence workflow](.github/workflows/base-evidence.yml)
2. **Query the change in Relate.** CoRelate binds the runner’s test paths to CI jobs and uses the embedded `@relate/relate` JavaScript SDK to join changed files, observed base coverage, exact test files, and their jobs with parameterized Cypher. The file-level match retains the source lines observed at base. The CLI saves each graph in a single Relate `.rl` file so reviewers can reopen the same snapshot locally or in another runner. [Graph queries](src/trial-worker.js)
3. **Review and verify.** The plan gives reasons to prioritize tests and records where evidence is missing. Relate’s official `relate.viz` renders the public proof directly from the original CI store. A separate CI job ran both synthetic tests at base and at the exact tested merge tree to check the recommendation. [Official graph renderer](examples/render-hosted-proof.py)

## Hosted proof

[Synthetic PR #1](https://github.com/ronaldtebrake/corelate/pull/1) changes only `examples/post-merge-fixture/access.mjs`. Both test files are unchanged. The plan prioritizes `examples/post-merge-fixture/media.case.mjs` for the `media` job. The test exercised lines 1–3 of the changed file at base, and prior commit `b4fcec8` touched both files. The export case had no matching evidence in this fixture. [Supporting commit](https://github.com/ronaldtebrake/corelate/commit/b4fcec821a8fe202777c9c03be2052d986cedbc3)

| Test in `examples/post-merge-fixture/` | Shadow recommendation | Independent CI at base | Independent CI at merge tree |
| --- | --- | --- | --- |
| `media.case.mjs` | Prioritize | Pass | Fail |
| `export.case.mjs` | Propose omitting | Pass | Pass |

[Inspect the official Relate graph](https://ronaldtebrake.github.io/corelate/graphs/hosted-proof.html) · [Download the Relate store](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.rl) · [Download the Cypher](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.cypher) · [Read the receipt](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.json) · [Open the GitHub Actions run](https://github.com/ronaldtebrake/corelate/actions/runs/46427941743)

## SDLC

Start with the [copyable GitHub Actions starter and policy](docs/shadow-starter.md). In an existing repository, map one test lane and expand from there. In a new repository, declare test and component inputs as you add them. The starter compares the target parent with GitHub’s exact CI merge tree, reads policy from the trusted parent, and attaches `plan.json` and `report.html` beside the normal CI checks. [Explore both adoption paths](https://ronaldtebrake.github.io/corelate/#sdlc)

After a merge, the [base evidence workflow](docs/base-refresh.md) can package fresh history and observations for the actual trusted base. Later PRs reuse that bundle only when the exact base and execution variant match. Missing observations leave impact unknown and full CI remains required. The guide also covers artifact transport for Buildkite.

## Run the demo

<details>
<summary>Optional local demo with the edge-removal control</summary>

The demo creates a disposable Git repository and runs two unchanged tests against two trees. With a reviewed dependency edge, the planner retains the failing media test. Remove that edge and the Relate query returns zero rows on the same change. The independent verifier flags the control plan for proposing to omit the failing test.

```sh
demo_dir=$(mktemp -d)
npm run demo -- "$demo_dir/plan"
node examples/verify-demo.js "$demo_dir/plan"
```

Open `$demo_dir/plan/report.html` for the graph. The output also includes `plan.json` and `graph.rl`. The sibling directory `plan-without-authorization-edge` contains the control. Original TAP logs and exact-tree results are in `plan-evidence/`.

</details>

<details>
<summary>Optional local history and graph rendering</summary>

After running the local demo above, use the same `demo_dir` to rerun its native history comparison. Install Relate CLI 1.4.0 and its `git-to-graph` 0.14.0 extension. The Linux x64 extension requires x86-64-v3, including AVX2. [Relate CLI installation](https://relatedb.ai/docs/get-started/agent-quickstart/#install-a-pinned-relate)

```sh
relate extension install git-to-graph --version 0.14.0
node examples/demo-history.js "$demo_dir/plan"
```

The history trial writes `$demo_dir/plan-native-history/trial/trial.rl` and `report.html`.

To render the hosted proof offline, use Python with Relate’s official visualization API and `neo4j-viz`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install 'relate-db==1.4.0' 'neo4j-viz==1.14.0'
render_dir=$(mktemp -d)
.venv/bin/python examples/render-hosted-proof.py examples/hosted-proof "$render_dir"
```

Open `$render_dir/graphs/hosted-proof.html`. The original store, Cypher, and receipt are under `$render_dir/evidence/`.

</details>

## Project tools

The planner uses Node.js, Git, and Relate’s embedded JavaScript SDK. The hosted proof uses GitHub Actions, Node’s test runner and V8 coverage, and Relate’s first-party Git importer. GitHub Pages serves the evidence generated with Relate’s official Python visualization API and `neo4j-viz`. OpenAI Codex assisted planning, implementation, testing, and documentation. Planning and proof inspection run locally without a model call or API key.

Run `npm test` to verify the project. The suite uses `zip` and `unzip` for its synthetic Playwright trace fixture.
