# CoRelate

**See why an unchanged test should run.** CoRelate uses Relate to turn a Git diff into a reviewable CI test plan with exact test files and the relationships that connect them to the change.

[Follow the hosted PR proof](https://ronaldtebrake.github.io/corelate/#hosted-proof) · [Reproduce the demo locally](#run-the-demo) · [Try it in your CI](docs/shadow-starter.md)

## One PR, from merge to test failure

[Synthetic PR #1](https://github.com/ronaldtebrake/corelate/pull/1) changes `examples/post-merge-fixture/access.mjs` and leaves both tests unchanged. Relate prioritized `examples/post-merge-fixture/media.case.mjs`. The trusted base gave it two reasons. Relate’s Git importer found a prior commit that touched both files, and Cypher joined coverage on the exact base to the changed source, the test file, and its job. Full CI then confirmed that media passed at base and failed on GitHub’s tested merge tree. The export test passed on both trees. [Official Relate graph](https://ronaldtebrake.github.io/corelate/graphs/hosted-proof.html) · [Verified receipt](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.json) · [GitHub Actions run](https://github.com/ronaldtebrake/corelate/actions/runs/46427941743)

The Pages graph is rendered with `relate.viz` from the original hosted `.rl` snapshot. Download that store and the Cypher used to render it to inspect the same relationships locally. [Relate store](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.rl) · [Cypher](https://ronaldtebrake.github.io/corelate/evidence/hosted-proof.cypher)

## Local walkthrough with the edge-removal control

The fixture changes only `authorization/access.js`. Both test files stay identical across the two Git trees.

| Exact test | Base | PR tree | Shadow plan |
| --- | --- | --- | --- |
| `media/unchanged.test.js` | [Pass](https://ronaldtebrake.github.io/corelate/evidence/base-media.tap.txt) | [Fail](https://ronaldtebrake.github.io/corelate/evidence/head-media.tap.txt) | Run |
| `export/unchanged.test.js` | Pass | Pass | Propose omitting |

Relate finds both branches under the `media` component. One reaches the changed authorization file through a reviewed dependency. The other reaches the exact test file. The task runs `node --test media/unchanged.test.js`. [Review the dependency declaration](examples/demo.js#L14-L24) · [Inspect the verified query result](https://ronaldtebrake.github.io/corelate/evidence/selection.json)

Remove the media-to-authorization edge and the query returns zero rows while the same test still fails. Relate’s first-party Git importer independently surfaces it through a prior commit that changed both files.

## How it uses Relate

The embedded `@relate/relate` JavaScript SDK queries the relationships among changed files, reviewed component dependencies, and executable test tasks. In the demo, the `media-behavior` task reaches the changed file through the `media` and `authorization` components.

Each plan persists its graph in a single `graph.rl` file. A single file makes the graph portable and lets a reviewer reopen the exact analysis snapshot after the planner exits. The snapshot also contains `report.html`, an offline graph inspector, and `graph.json`, the exported facts and relationships.

## Run the demo

Use Node.js 22 or newer, npm, and Git. On Linux x64, the pinned Relate JavaScript SDK requires glibc 2.39 or newer. Ubuntu 24.04 meets that requirement.

The `npm test` suite also uses `zip` and `unzip` for its synthetic Playwright trace fixture.

The demo creates a disposable synthetic repository, makes an authorization change, and runs two unchanged Node tests at both revisions. You can run it without CableCar access, API keys, or a database server.

```sh
npm ci
demo_dir=$(mktemp -d)
npm run demo -- "$demo_dir/plan"
node src/cli.js check --snapshot "$demo_dir/plan" --expect "$demo_dir/demo-expectations.json"
node src/cli.js explain --snapshot "$demo_dir/plan" --task media-behavior
node examples/verify-demo.js "$demo_dir/plan"
```

Open `$demo_dir/plan/report.html` for the dependency path. The demo runs both jobs on both Git trees to check the recommendations. It prints the location of the original TAP logs and exact-tree test results.

The demo also generates `plan-without-authorization-edge`, a deliberate control with one dependency removed. Both plans use the same Git trees. The control would omit the failing media test, and the validator flags that omission. The verifier reopens both Relate stores read-only, checks the graph difference and snapshot hashes, and reruns both tests at both revisions from the Git bundle under `plan-evidence`.

The Relate SDK query below returns one row containing the exact test file. The verifier runs it against the control store as well and checks that it returns zero rows.

```sh
node --input-type=module - "$demo_dir/plan/graph.rl" <<'JS'
import { Database } from '@relate/relate';
const conn = Database.open(process.argv[2], { readOnly: true }).connect();
const { rows } = conn.query(`
  MATCH (task:Fact {kind:'task', name:'media-behavior', revision:'head'})
        -[:DEPENDS_ON]->(media:Fact {kind:'component', name:'media', revision:'head'})
        -[:DEPENDS_ON]->(test:Fact {kind:'file', name:'media/unchanged.test.js', revision:'head'})
  MATCH (media)-[reason:DEPENDS_ON]->(authorization:Fact {kind:'component', name:'authorization', revision:'head'})
        -[:DEPENDS_ON]->(source:Fact {kind:'file', name:'authorization/access.js', revision:'head'})
  RETURN task.name AS task, test.name AS testFile, source.name AS changedFile,
         reason.evidence AS provenance
`);
console.table(rows);
JS
```

### See what native Git history finds

With the [Relate CLI](https://relatedb.ai/docs/get-started/install/) installed, run the optional comparison on the same demo fixture. The Linux x64 build of `git-to-graph` 0.14.0 requires an x86-64-v3 CPU, including AVX2. On an ARM host, use the native arm64 build for this demo.

```sh
relate extension install git-to-graph --version 0.14.0
node examples/demo-history.js "$demo_dir/plan"
```

Relate’s `git-to-graph` imports the fixture’s base history. The trial queries a `CO_CHANGED` relationship from the changed authorization file to the unchanged media test, backed by the exact commit that touched both. It recommends the media job without a configured component dependency. Co-change is an advisory signal and the fixture demonstrates one deliberately constructed example. The command prints the supporting commit, Cypher query, and path to its persistent `trial.rl` store. Inspect the individual decisions in `$demo_dir/plan-native-history/trial/report.html`.

### Open the demo in Relate’s official visualization

The JavaScript demo produces the stores. The optional [Relate visualization API](https://relatedb.ai/docs/reference/api/python/#relateviz) reads them and writes standalone HTML:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install 'relate-db==1.4.0' 'neo4j-viz==1.14.0'
.venv/bin/python examples/render-demo-graph.py \
  "$demo_dir/plan/graph.rl" "$demo_dir/relate-plan.html"
.venv/bin/python examples/render-demo-graph.py \
  "$demo_dir/plan-without-authorization-edge/graph.rl" "$demo_dir/relate-control.html"
# After running the optional native Git history demo above:
.venv/bin/python examples/render-demo-graph.py --history \
  "$demo_dir/plan-native-history/trial/trial.rl" "$demo_dir/relate-history.html"
```

Open the generated HTML in a browser. The plan shows `media-behavior` reaching `authorization/access.js` through the `media` and `authorization` components. The control removes the link between those components. The history view shows `CO_CHANGED`, the supporting base commit, and the path to `media/unchanged.test.js` and its job.

## Apply the planner to your repository

Start with the [copyable GitHub Actions workflow and reviewed policy](docs/shadow-starter.md). Bind one existing test job to its inputs and run CoRelate in shadow mode alongside full CI. Only mark an inventory or task complete when its scope has been reviewed. Group together tasks that share a CI job. Unknown changed inputs and incomplete boundaries retain work. Keep build setup, toolchains, fixtures, workflow files and lockfiles in the input boundaries that use them.

```sh
node src/cli.js plan --repo /path/to/checkout --base BASE_SHA --head HEAD_SHA \
  --config /path/to/policy.json --output .corelate/my-plan
node src/cli.js verify --snapshot .corelate/my-plan
```

The output directory must be new. Use `plan.json` for machine-readable decisions and `report.html` to inspect their graph paths. The plan records both Git trees. CI still runs its full matrix while the team validates recommendations. The synthetic fixture demonstrates exact-tree verification, and each production repository needs its own evidence before any jobs are skipped.

The [post-merge evidence workflow](docs/base-refresh.md) publishes Relate history and synthetic runtime traces on a trusted push and loads them for PRs with the exact same comparison base.

## Project tools

CoRelate uses Node.js, Git and the embedded Relate JavaScript SDK. The optional history feature uses the first-party Relate Git importer. The optional official graph export uses Relate’s visualization API with `neo4j-viz`. OpenAI Codex assisted planning, implementation, testing and documentation. The runnable demo requires no API keys or hosted services.

Run `npm test` to check the project. The GitHub Actions test workflow also runs the synthetic demo and its independent verifier on Node.js 22.
