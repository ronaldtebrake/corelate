# Refreshing base evidence after a merge

CoRelate can reuse a verified history snapshot and optional test traces across PRs with the same exact comparison base. A merge creates a new candidate base. An open PR may still share an older Git merge base with `main`, so look up evidence by the resolved base commit.

## What CoRelate checks today

| Input | Required by the current CLI |
| --- | --- |
| `--history` | A verified snapshot with an `enrich` receipt for the exact comparison-base commit. `trial` rejects a snapshot from any other commit. |
| `--base-traces` | An optional version 1 receipt for that same commit, distinct from the PR head. Artifact hashes must match, and each traced test file must have the same Git blob and mode at base and head. The receipt records the collector and environment. |
| `--dependencies` | Optional reviewed source evidence pinned to the exact PR head. CoRelate verifies the cited source lines and checks any base route or artifact used in a runtime match. |

Each PR analysis recomputes the base-to-head diff, binds tests to jobs, and publishes its own recommendation and graph. Base evidence adds reasons to prioritize tests. Missing observations leave impact unknown. The recommendation is advisory and full CI continues.

## A post-merge workflow for teams

1. Run collection in trusted CI on `main` using the actual checked-out commit and tree. Use `enrich --revision <commit>` to build history once for that base. Have existing runners emit per-test HTTP or coverage receipts during their normal runs. Collect route catalogs where generated routes require one.
2. Publish verified artifacts under immutable keys. Key history by repository, base commit, importer version and history settings. Key traces by repository, base commit, execution variant and collector schema version. Include the runner, project or shard, OS and image, lockfiles, fixtures, service versions, and flags in the execution variant. Record which shards completed collection and keep earlier artifacts available for PRs that still use those bases.
3. In PR CI, resolve the comparison base and load the matching history and compatible trace variant. Rebuild history if it is missing. If traces are late, partial, expired, or incompatible, use the source and history evidence that is available and show the missing scope. Publish the shadow recommendation before using PR CI results to evaluate it.

Artifact discovery, trusted publication, structured variant checks, and cross-commit trace reuse still need CI integration. An unchanged test file can execute a different path after a helper, fixture, or configuration change. Preserve the original capture revision and refresh traces for a new base using its normal CI runs.

## What we checked

In a disposable Git fixture, a documentation-only merge moved the base while the test file stayed byte-identical. CoRelate rejected the previous history snapshot and previous trace receipt independently. With refreshed history alone, the provisional shortlist proposed omitting the test for the next service-file change. Adding fresh native Node coverage at that same base made it prioritize the test. Full CI remained required in both shadow plans.
