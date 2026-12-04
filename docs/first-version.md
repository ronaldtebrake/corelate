# First JavaScript version — 28 November 2026

CoRelate produces an inspectable test plan while the existing CI suite continues to run.

## What runs

- Plain JavaScript ES modules, Node 22+, pinned `@relate/relate` 1.4.0, built-in Node test runner.
- Exact Git base/head inventory including mode changes, deletions, dotfiles and gitlinks. No checkout changes or application execution.
- Relate-backed dependency lookup with cycle-safe traversal, provenance, bounded queries, and conservative fallback.
- Atomic snapshot publication after a separate Node worker exits. The SDK has no explicit close method; worker exit releases its native lock before publication.
- JSON plan/graph/config, Markdown summary, offline HTML graph inspector, checksum verification, task expectations, and whole-job CI result comparison.
- Native first-party `git-to-graph` 0.14.0 enrichment in a separate store, with pinned HEAD, receipt, co-change pairs and supporting commits. This evidence cannot grant test omission authority.

## Demo evidence

The synthetic CoRelate fixture selects an unchanged media test through an authorization dependency and proposes omitting an unrelated export test. The public proof also shows exact-base runtime coverage and a supporting commit from Relate’s first-party Git enrichment. [Run and inspect the proof](../README.md#inspect-the-hosted-proof-locally)

The local shadow pilot on Relate’s own repository demonstrates package-level selection inside a CI shard. Its receipt records the exact merge tree, source paths, and proposed Nextest filter. The measured unit is the package test group. Runner time savings for the automated plan remain unmeasured. [Public pilot evidence](../site/evidence/relate-pilot-1151.json)

Relate supplies the embedded persistent graph, Cypher queries, read-only inspection, and native Git enrichment. CoRelate supplies the dependency inventory and the rules that turn graph evidence into a shadow decision.

## Tests and remaining work

Run `npm test` to check base and head paths, deletions, renames, missing inputs, traversal budgets, prerequisites, whole-job retention, snapshot verification, and renderer escaping.

Open work includes expanding reviewed test inventories, measuring the end-to-end runner cost, and validating the planner before enabling selective execution in CI. Keep the same policy across each before-and-after comparison and freeze a new snapshot when the policy changes.

## Native capability boundaries

[Relate's Node SDK](https://relatedb.ai/docs/guides/embed/node/) supplies graph queries and transactions. [git-to-graph](https://relatedb.ai/docs/guides/extensions/git-to-graph/) supplies history/co-change evidence; merge commits are omitted and large changesets do not contribute pairs. Its native path keys refer to the temporary bare clone; the exported evidence JSON normalizes paths for inspection.

[fs-to-graph](https://relatedb.ai/docs/guides/extensions/fs-to-graph/) can add filesystem context. CoRelate uses Git objects to pin the inventory to the tested tree and account for deleted paths.

The first-party Git extension is optional for the main test suite. The native-importer smoke test checks the commit cutoff, the reported co-change pair, relative paths, and snapshot checksums.
