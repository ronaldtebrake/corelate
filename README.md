# CoRelate

**CoRelate selected 5 of 8 Playwright tests on [PR #2](https://github.com/ronaldtebrake/corelate/pull/2).** Both runs caught the same Drupal regression. Playwright took 36.1 seconds for the selected tests and 40.8 seconds for the full spec on this PR.

Running every test on every pull request costs CI time. In this example, every test touched the edited PHP file. CoRelate queried the traces saved in RelateDB to find just the tests that called the changed method.

[Try the interactive demo](https://ronaldtebrake.github.io/corelate/#notebook) · [See the GitHub Actions comparison](https://github.com/ronaldtebrake/corelate/actions/runs/48879733015) · [Watch the 84-second video](https://ronaldtebrake.github.io/corelate/#judge-video)

## Run the live query

Use Git, Node.js 22 and npm on Ubuntu 24.04 x64 or an Apple silicon Mac.

```sh
git clone --branch main https://github.com/ronaldtebrake/corelate.git
cd corelate
npm ci
npm run demo:drupal
```

Open [127.0.0.1:4185](http://127.0.0.1:4185/) and select **Run RelateDB query**. The local server queries a copy of the [graph saved by GitHub Actions](site/evidence/pr-2/main.rl). Open **Compare all 8 tests** to see which tests ran and what the full run found.

For offline replay, open `site/index.html` in your browser and choose **Replay saved result**. GitHub Pages serves the same saved result. The video shows an earlier local run of this experiment.

## Why these tests?

[The PR](https://github.com/ronaldtebrake/corelate/pull/2/files) deliberately restores unwanted help text in a Drupal Canvas link field. It changes one PHP method and leaves the upstream tests alone.

1. **Capture once on the base.** [Base CI](https://github.com/ronaldtebrake/corelate/actions/runs/48879367847) used the [Canvas workflow](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/.github/workflows/canvas.yml) to record which requests each Playwright test sent and which PHP methods those requests reached. The isolated target branch played the role of `main`.
2. **Reuse on each PR.** For the same base revision, CoRelate checks the graph against its [receipt](site/evidence/pr-2/receipt.json), adds the diff to a copy and runs [Cypher](site/evidence/pr-2/selection.cypher). The query follows the changed method back to the tests that exercised it. Missing or incomplete coverage keeps the full run.
3. **Check the prediction.** GitHub Actions ran the [selected tests](site/evidence/pr-2/plan.json) and then the whole Chromium spec on the same merge. [Both runs](site/evidence/pr-2/comparison.json) caught the unexpected help text, and every omitted test passed. A green check confirms that CoRelate caught the deliberate regression. Keep this PR unmerged.

[Earlier demos](https://ronaldtebrake.github.io/corelate/legacy.html) · [Relate repository pilot](#explore-the-relate-repository) · [Synthetic PR #1](#hosted-proof) · [Adopt in CI](#sdlc) · [AI disclosure](#ai-disclosure)

## Explore the Relate repository

The [repository explorer](https://ronaldtebrake.github.io/corelate/repository.html) opens on the exact CI diff for [Relate PR #1151](https://github.com/relatedb/relate/pull/1151). Start with **Why run executor?** to see a path to the changed `degree_count.rs`. Then turn on **Omissions (15)** and click any purple package. Relate highlights its recorded dependencies in the same graph and shows how many of the 14 changed files it reached on the base and tested merge. For example, `relate-markdown` reaches `relate-core` and `relate-model` and zero changed files. Download the `.rl` store and Cypher queries to replay the same decision.

For the Rust light shard, the shadow plan selects **10 of 25 test packages**. The Rust pilot derives reviewed package relationships from Cargo and test membership from the original CI configuration. Relate found paths through those relationships to the changed executor code. All four modeled CI jobs stayed in the plan. The proposal keeps the original Cargo package flags and separate doctest command. Measuring runner time requires executing the full and narrowed commands under the same CI conditions. [Pilot decisions and evidence](site/evidence/relate-pilot-1151.json) · [Exact CI configuration](https://github.com/relatedb/relate/blob/f40e47c73d457a04549df55226702480e694e254/.sonic/ci.yml#L187-L230)

<details>
<summary>Build the Rust explorer locally</summary>

From the checkout above, install the Python packages for the official graph renderer. Open `repository.html` in the generated directory.

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install 'relate-db==1.4.0' 'neo4j-viz==1.14.0'
preview_dir=$(mktemp -d)
cp -R site/. "$preview_dir/"
.venv/bin/python examples/render-repository-explorer.py "$preview_dir"
node examples/inspect-relate-repository.js "$preview_dir/evidence/repository-1151.rl"
```

The last command uses the Relate JavaScript SDK to recover the 14 changed paths from the stored revisions and query the executor and markdown test decisions. It reports a path for executor on both revisions and no path for markdown on either revision. Pass another task ID after the `.rl` path to inspect it.

</details>

## Inspect the hosted proof locally

For the separate [synthetic PR #1](#hosted-proof), use the same checkout and dependencies as above. The pinned Relate SDK requires glibc 2.39 or newer on Linux x64. On older Linux installations, use Ubuntu 24.04 or open the [no-install graph walkthrough](https://ronaldtebrake.github.io/corelate/legacy.html#hosted-graph).

```sh
node examples/inspect-hosted-proof.js
```

Look for `"query_rows": 1`, the exact test `examples/post-merge-fixture/media.case.mjs` at line 5, and the `media` job. Under `relate_paths`, `MATCHED_COVERAGE` explains what the test exercised and `CO_CHANGED` links the files through Git history. `recorded_ci_outcomes` shows the independent CI results. This command queries the original hosted graph through the Relate JavaScript SDK. The [local control demo](#run-the-demo) builds a fresh graph on a separate fixture.

## How it works

1. **Distill repository evidence before selection.** CoRelate prepares revision-specific file inventories, dependency relationships, and CI task bindings. The hosted control also captures per-test Node V8 coverage and Git history at the exact base and execution variant. CI can prepare and reuse those receipts separately from the PR decision. [Source ingestion](docs/source-ingestion.md) · [Base evidence workflow](.github/workflows/base-evidence.yml)
2. **Query impact in Relate.** For the PR decision, CoRelate supplies the Git change and queries only Relate through its embedded JavaScript SDK. The query follows stored paths from changed files to affected test tasks. When a coverage receipt is available, the graph preserves which base lines a test exercised. [Planner traversal](src/store.js) · [Hosted control query](examples/hosted-proof/proof.cypher)
3. **Review and verify.** Maintainers inspect why a task was retained or proposed for omission. The official `relate.viz` renderer uses the saved Relate graph. Full CI runs alongside the shadow plan so maintainers can compare outcomes and later measure runner time. [Official graph renderer for the hosted control](examples/render-hosted-proof.py)

```mermaid
flowchart LR
    Policy["Pinned Git file inventories<br/>Reviewed dependencies and CI task bindings"] -->|DEPENDS_ON| Store["Relate .rl store"]
    Turbo["Optional Turborepo static analysis<br/>turbo trace affected --json"] --> Import["Validate commit, tree, receipt digest and file paths"]
    Import -->|TURBO_AFFECTED_BY| Store
    Diff["Changed paths in the PR diff"] --> Query["CoRelate queries Relate with the JavaScript SDK"]
    Store --> Query
    Query --> Result["Shadow run and omit plan<br/>Official Relate graph"]
```

**Where Turborepo fits.** A separate capture can run the experimental `turbo trace affected` command against pinned Git trees. Turbo follows static imports and references. CoRelate imports supported test-file-to-changed-file pairs as `TURBO_AFFECTED_BY` edges, then uses Relate to connect those files to tasks with matching reviewed inputs. An imported link can add a reason to run a task. Omissions depend on reviewed dependency boundaries, and full CI is the baseline for reviewing them. The [PR #1151 film](https://ronaldtebrake.github.io/corelate/legacy.html#judge-demo) and explorer use Git, reviewed Cargo dependencies, and CI package bindings. The Turbo import is demonstrated separately in the [two-test fixture](examples/demo-turbo.js). [Capture and import guide](docs/source-ingestion.md#optional-turborepo-evidence) · [Turborepo trace reference](https://turborepo.dev/docs/reference/trace)

## AI disclosure

We used OpenAI Codex to assist with implementation, tests, documentation, the graph walkthrough, and the demo script and edit. The demo uses narration from earlier takes synthesized with Ronald Tebrake’s saved ElevenLabs voice. CoRelate’s recommendations come from pinned Git revisions, reviewed dependencies, and Relate queries. Watching the demo and replaying the proof require no AI account or API key.

## Where the graph lives

**Relate mode is single file.** Each plan persists a `.rl` database so CI can pass the exact graph between jobs and a reviewer can open it without a database service. The repository explorer offers the full Rust pilot store and its queries. For the hosted control, use the [compressed store](examples/hosted-proof/trial-store.gz), its [receipt](examples/hosted-proof/receipt.json), and the [replay query](examples/hosted-proof/proof.cypher). The proof command verifies and unpacks the store to the printed `.corelate/hosted-proof-*/graph.rl` path. The live control also serves the [unpacked `.rl` store](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.rl).

## Hosted proof

[Synthetic PR #1](https://github.com/ronaldtebrake/corelate/pull/1) changes only `examples/post-merge-fixture/access.mjs`. Both test files are unchanged. The plan prioritizes `examples/post-merge-fixture/media.case.mjs` for the `media` job. The test exercised lines 1–3 of the changed file at base, and prior commit `b4fcec8` touched both files. The export case had no matching evidence in this fixture. [Supporting commit](https://github.com/ronaldtebrake/corelate/commit/b4fcec821a8fe202777c9c03be2052d986cedbc3)

| Test in `examples/post-merge-fixture/` | Shadow recommendation | Independent CI at base | Independent CI at merge tree |
| --- | --- | --- | --- |
| `media.case.mjs` | Prioritize | Pass | Fail |
| `export.case.mjs` | Propose omitting | Pass | Pass |

[Inspect the official Relate graph](https://ronaldtebrake.github.io/corelate/graphs/hosted-proof.html) · [Download the Relate store](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.rl) · [Download the Cypher](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.cypher) · [Read the receipt](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.json) · [Open the GitHub Actions run](https://github.com/ronaldtebrake/corelate/actions/runs/46427941743)

<details>
<summary>Rerun the tests on the exact GitHub Actions trees</summary>

Run this from the cloned repository with Git, Node.js, and `tar`. It fetches the CI merge and extracts the fixture from both trees to a temporary directory. Expect base media and both export runs to pass. The merge media run should show the owner-read assertion failure.

```sh
(
  set -eu
  base=fe4d282817d0e9c1923f4514b892f3a8a7051402
  merge=76cc5655f956dacb8fb4cda07af0a90efeb48716
  git fetch --no-tags https://github.com/ronaldtebrake/corelate.git "$merge"
  verify_dir=$(mktemp -d)
  fixture=examples/post-merge-fixture
  for tree in "$base" "$merge"; do
    mkdir "$verify_dir/$tree"
    git archive "$tree" "$fixture" | tar -x -C "$verify_dir/$tree"
  done
  node --test --test-reporter=tap "$verify_dir/$base/$fixture/media.case.mjs" "$verify_dir/$base/$fixture/export.case.mjs"
  node --test --test-reporter=tap "$verify_dir/$merge/$fixture/export.case.mjs"
  node --test --test-reporter=tap "$verify_dir/$merge/$fixture/media.case.mjs"
)
```

The final command exits with status 1 when it reproduces the failure. Compare the assertion in its output with the hosted run.

</details>

## SDLC

Start with the [copyable GitHub Actions starter and policy](docs/shadow-starter.md). In an existing repository, map one test lane and expand from there. In a new repository, declare test and component inputs as you add them. The starter compares the target parent with GitHub’s exact CI merge tree, reads policy from the trusted parent, and attaches `plan.json` and `report.html` beside the normal CI checks. [Explore both adoption paths](https://ronaldtebrake.github.io/corelate/legacy.html#sdlc)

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

## Work with an existing repository

Use the [starter workflow and policy](docs/shadow-starter.md) to review one CI lane. Sample policies describe which files feed each task and which tasks run together. Include shared setup, configuration, CI definitions, lockfiles, and other common inputs. Keep the existing checks required while you review the report.

To inspect the disposable CoRelate plan from [Run the demo](#run-the-demo), use the same `demo_dir`:

```sh
node src/cli.js explain --snapshot "$demo_dir/plan" --task media-behavior
node src/cli.js verify --snapshot "$demo_dir/plan"
node src/cli.js validate --snapshot "$demo_dir/plan" --results "$demo_dir/plan-evidence/results.json"
```

The report lists each decision and its graph path. For example, the reviewed path from `media-behavior` through the media and authorization components reaches the changed file. The export task has no path to that file. The verifier checks the snapshot files against their recorded checksums. The validation command compares the plan with whole-job results from the exact tested tree.

To query the plan's Relate store directly, open it read-only with the [Relate CLI](https://relatedb.ai/docs/get-started/install/):

```sh
relate -d "$demo_dir/plan/graph.rl" --read-only --max-rows 0 --json \
  -c 'MATCH (task:Fact)-[dependency:DEPENDS_ON]->(input:Fact) WHERE task.kind="task" RETURN task.name, input.name, dependency.evidence'
```

Unknown changed inputs, incomplete inventories, and exhausted graph traversal budgets retain work. The validation command estimates potential savings using existing job durations and planning time. An end-to-end rollout needs its own runner time measurement. See the [verified prototype scope](docs/first-version.md).
