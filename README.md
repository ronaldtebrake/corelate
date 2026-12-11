# CoRelate

**Which tests should a pull request run?** Developers wait for CI to run tests that never reach their change. CoRelate saves test traces in [Relate by Neo4j](https://relatedb.ai/) on the base branch. For each pull request, CoRelate queries the graph to show which tests reached the edited method and why they belong in the plan.

[Try the interactive demo](https://ronaldtebrake.github.io/corelate/) · [Watch the 84-second walkthrough](https://ronaldtebrake.github.io/corelate/#judge-video) · [Inspect PR #2](https://github.com/ronaldtebrake/corelate/pull/2)

**Try it in this checkout.** [Run the live query](#run-the-live-query) against the graph from a real Drupal pull request. Then [test the CLI in a second repository](#try-the-package-without-drupal) that CoRelate creates and removes for you.

## PR #2 caught the same bug with three fewer tests

[PR #2](https://github.com/ronaldtebrake/corelate/pull/2/files) deliberately brought back unwanted help text in the Drupal Canvas editor. **All eight Playwright tests touched the PHP file. Only five called the edited method.** RelateDB returned those five, including the test that checks the link field.

| [GitHub Actions run](https://github.com/ronaldtebrake/corelate/actions/runs/48879733015) | Tests | Playwright time | Failure |
| --- | ---: | ---: | --- |
| CoRelate selection | 5 | 36.1 s | Link field help |
| Full Chromium spec | 8 | 40.8 s | Link field help |

The three omitted tests all passed. CI ran both sets on the same merge to check the [prediction](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/examples/canvas-ci/README.md). These times measure one Playwright comparison and exclude setup and planning. The green check means both runs caught the deliberate regression.

## Run the live query

Use Git, Node.js 22 and npm on a Mac with Apple silicon or on Ubuntu 24.04 x64. The checkout includes the [original CI graph](site/evidence/pr-2/main.rl). The database runs inside Node.js. You only need this repository and its npm dependencies.

```sh
git clone https://github.com/ronaldtebrake/corelate
cd corelate
npm ci
npm run demo
```

Open [localhost on port 4185](http://127.0.0.1:4185/). If the port is busy, run `npm run demo -- 0` and open the URL it prints. The graph labels refer to lines in `componentOperations.spec.ts`.

1. Open **Trace details**. Playwright test `:166` sent a form request that executed PHP line 158.
2. Select **Run RelateDB query**. Look for `:94`, `:166`, `:196`, `:322` and `:347`. Click `:166` to see the failing test.
3. Open **Compare all 8 tests** to check every decision against the full run.

The local server runs Cypher against a fresh copy of the graph. The browser test outcomes come from CI. The hosted demo and `site/index.html` opened offline use **Replay saved result**.

### Verify the demo

In a second terminal in the checkout, run `node --test tests/drupal-editor-replay.test.js`. It checks that the live query matches the saved result and missing or altered evidence triggers the full run.

Run `npm test` for the planner, evidence checks and replay tests.

## Try the package without Drupal

Run `npm run test:package` from this checkout. It packs CoRelate, installs it in a temporary Git repository and starts the installed demo. In a small JavaScript project, it checks that the one selected test catches the same deliberate failure as both tests together. A change with no known owner keeps both tests. You can run this check without an application of your own.

To use the CLI elsewhere, [install the local package and inspect a Git diff](docs/planner.md). The CLI reads committed files, lists npm and Composer scripts, and uses a reviewed map of tasks and their inputs to query RelateDB. It leaves existing CI checks running. The Drupal example gets its method-level evidence from a separate Playwright and PHP capture step. Installing the CLI alone does not collect coverage.

## What RelateDB does

[Base CI](https://github.com/ronaldtebrake/corelate/actions/runs/48879367847) ran Playwright against a temporary Drupal site. CoRelate used PHP reflection to map executed lines to methods. It stored each test, its requests and the methods they reached in one RelateDB file, `main.rl`. An isolated target branch played the role of `main`.

A PR against the same commit can reuse the graph without tracing again. The [PR workflow](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/.github/workflows/canvas.yml) verifies the commit and graph checksum against the [receipt](site/evidence/pr-2/receipt.json). It links the [diff](site/evidence/pr-2/rollback.patch) to the edited method in a copy of the graph.

![CoRelate links the request from Playwright test 166 and the PR diff to the same PHP method. Cypher returns five tests, including the failing link-field test.](site/media/corelate-architecture.png)

The diagram follows one of the five matches. Test `:166` sent a form update that reached PHP line 158. The [Cypher query](site/evidence/pr-2/selection.cypher) finds every test that reached the edited method on that same commit (`$base`).

```cypher
MATCH (test:RuntimeTest {base:$base})-[:OBSERVED_METHOD]->(:RuntimeMethod {base:$base})
  <-[:CHANGES_METHOD]-(change:ChangedMethod {base:$base})
RETURN DISTINCT test.id AS id, test.path AS spec, change.path AS file, change.name AS method
ORDER BY id, file, method
```

The [plan](site/evidence/pr-2/plan.json) includes the matching requests. The [comparison](site/evidence/pr-2/comparison.json) records the independent outcomes. This experiment covers one Chromium spec and a single method edit. Missing or unverifiable evidence keeps the full run.

## Tools and credits

CoRelate uses the embedded `@relate/relate` JavaScript SDK, Node.js, Git and GitHub Actions. The [capture and comparison code](https://github.com/ronaldtebrake/corelate/tree/72f42f899d27132b6f3e8d102366ca66cddefcee/examples/canvas-ci) uses PHP, PCOV, Composer, Drush, SQLite and Playwright with Chromium. The editor, PHP hook and unchanged test spec come from [Drupal Canvas 1.0.0](https://www.drupal.org/project/canvas/releases/1.0.0) ([GPL-2.0-or-later](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/examples/canvas-ci/canvas/LICENSE.txt)).

The video combines a local Playwright recording with PR #2’s GitHub Actions results using FFmpeg.

### AI disclosure

OpenAI Codex assisted with implementation, tests, documentation, visuals, scripting and video editing. ElevenLabs synthesized the narration using Ronald Tebrake’s saved voice. Selection uses Cypher and recorded coverage. No AI service runs during the demo.

[Use the CLI in your repository](docs/planner.md) · [Reuse base evidence](docs/base-refresh.md) · [Import Turbo evidence](docs/source-ingestion.md)
