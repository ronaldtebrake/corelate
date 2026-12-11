# CoRelate planner CLI

The [Drupal walkthrough](../README.md) shows method-level selection for Playwright. CoRelate also has a general CLI for evaluating which tasks CI could omit. Start with one test lane. Run the existing suite while you compare the plan with independent results.

## Verify the planner locally

From the checkout after `npm ci`, run the self-contained control.

```sh
demo_dir=$(mktemp -d)
npm run demo:control -- "$demo_dir/plan"
node examples/verify-demo.js "$demo_dir/plan"
node src/cli.js explain --snapshot "$demo_dir/plan" --task media-behavior
node src/cli.js verify --snapshot "$demo_dir/plan"
node src/cli.js validate --snapshot "$demo_dir/plan" --results "$demo_dir/plan-evidence/results.json"
```

Open `$demo_dir/plan/report.html` to follow the dependency path. The fixture runs two unchanged tests against two Git trees. With a reviewed dependency edge, the planner retains the failing media test. Removing that edge makes the query miss it. The independent verifier catches this mistake. That is why a complete inventory and comparison against full CI matter.

## What the planner checks

- The Git inventories identify changes on both trees, including deletions, renames and file modes.
- The [embedded Relate SDK](https://relatedb.ai/docs/guides/embed/node/) stores the evidence in `graph.rl`. Cypher resolves dependency paths and the planner applies prerequisites and whole-job constraints.
- Unknown inputs, missing inventory entries and exhausted traversal budgets retain work. Git history can add a reason to run a task. It cannot authorize skipping one.
- The snapshot includes the plan, checksums and a report. Validation uses results for the tested revision. Its duration estimates still need confirmation in CI.

## Use your repository

Start with the [shadow workflow and policy](shadow-starter.md). Include shared helpers, configuration, CI definitions, lockfiles, fixtures and environment-specific inputs. Keep the existing checks required while reviewing proposed omissions. See [refreshing base evidence](base-refresh.md) and [optional source analysis](source-ingestion.md).

For an optional local history check, install [Relate CLI 1.4.0](https://relatedb.ai/docs/get-started/agent-quickstart/#install-a-pinned-relate) and its Git extension, then use the same directory as above.

```sh
relate extension install git-to-graph --version 0.14.0
node examples/demo-history.js "$demo_dir/plan"
```

Inspect `$demo_dir/plan-native-history/trial/report.html`. The history check uses a separate store so its co-change evidence stays distinct from the policy used for omissions.
