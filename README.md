# CoRelate

**Which tests should a pull request run?** Developers wait for CI to run tests that never reach their change. CoRelate saves test traces in [Relate by Neo4j](https://relatedb.ai/) on the base branch. For each pull request, CoRelate queries the graph to show which tests reached the edited method and why they belong in the plan.

[Try the interactive demo](https://ronaldtebrake.github.io/corelate/) · [Watch the 84-second walkthrough](https://ronaldtebrake.github.io/corelate/#judge-video) · [Inspect PR #2](https://github.com/ronaldtebrake/corelate/pull/2)

## PR #2 caught the same bug with three fewer tests

[PR #2](https://github.com/ronaldtebrake/corelate/pull/2/files) deliberately brought back unwanted help text in the Drupal Canvas editor. **All eight Playwright tests touched the PHP file. Only five called the edited method.** RelateDB returned those five, including the test that checks the link field.

| [GitHub Actions run](https://github.com/ronaldtebrake/corelate/actions/runs/48879733015) | Tests | Playwright time | Failure |
| --- | ---: | ---: | --- |
| CoRelate selection | 5 | 36.1 s | Link field help |
| Full Chromium spec | 8 | 40.8 s | Link field help |

The three omitted tests all passed. CI ran both sets on the same merge to check the [prediction](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/examples/canvas-ci/README.md). These times measure one Playwright comparison and exclude setup and planning. The green check means both runs caught the deliberate regression.

## Run the live query

Use Git, Node.js 22 and npm on a Mac with Apple silicon or on Ubuntu 24.04 x64. The checkout includes the [original CI graph](site/evidence/pr-2/main.rl). No keys, accounts, Drupal installation or database server are required.

```sh
git clone https://github.com/ronaldtebrake/corelate
cd corelate
npm ci
npm run demo
```

Open [localhost on port 4185](http://127.0.0.1:4185/). The numbers on the graph are test line numbers in `componentOperations.spec.ts`.

1. Open **Trace details**. Playwright test `:166` sent a form request that executed PHP line 158.
2. Select **Run RelateDB query**. Look for `:94`, `:166`, `:196`, `:322` and `:347`. Click `:166` to see the failing test.
3. Open **Compare all 8 tests** to check every decision against the full run.

The local server runs Cypher against a fresh copy of the graph. The browser test outcomes come from CI. The hosted demo and `site/index.html` opened offline use **Replay saved result**. Run `npm test` to verify the replay and fallback.

## What RelateDB does

[Base CI](https://github.com/ronaldtebrake/corelate/actions/runs/48879367847) recorded the PHP lines each Playwright request executed. CoRelate used PHP reflection to map lines to methods and stored the relationships in one embedded RelateDB file. For this experiment, an isolated target branch played the role of `main`.

Each PR against that exact revision can reuse the file without tracing again. The [PR workflow](https://github.com/ronaldtebrake/corelate/blob/72f42f899d27132b6f3e8d102366ca66cddefcee/.github/workflows/canvas.yml) checks the commit and the graph’s SHA-256 against the [receipt](site/evidence/pr-2/receipt.json) and adds the [diff](site/evidence/pr-2/rollback.patch) to a copy. [Cypher](site/evidence/pr-2/selection.cypher) matches both the test and the diff to the same method. The `$base` parameter keeps the search within one commit.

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

[Adopt CoRelate in CI](docs/shadow-starter.md) · [Refresh base evidence](docs/base-refresh.md) · [Planner CLI](docs/planner.md)
