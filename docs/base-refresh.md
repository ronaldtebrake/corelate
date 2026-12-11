# Refreshing base evidence after a merge

The optional `trial` command can reuse a verified history snapshot and optional test traces across PRs with the same exact comparison base. A merge creates a new candidate base. An open PR may still share an older Git merge base with `main`, so look up evidence by the resolved base commit.

The [bundled demo](../README.md#run-the-live-query) already includes its own graph and receipt. The [general planner](planner.md) uses the embedded SDK. Only the optional history importer below needs a separate Relate CLI with the Git extension.

## What the optional trial checks

| Input | Required by the current CLI |
| --- | --- |
| `--history` | A verified snapshot with an `enrich` receipt for the exact comparison-base commit. `trial` rejects a snapshot from any other commit. |
| `--base-traces` | An optional version 1 receipt for that same commit, distinct from the PR head. Artifact hashes must match, and each traced test file must have the same Git blob and mode at base and head. The receipt records the collector and environment. |
| `--dependencies` | Optional reviewed source evidence pinned to the exact PR head. CoRelate verifies the cited source lines and checks any base route or artifact used in a runtime match. |

Each PR analysis recomputes the base-to-head diff, binds tests to jobs, and publishes its own recommendation and graph. Base evidence adds reasons to prioritize tests. Missing observations leave impact unknown. The recommendation is advisory and full CI continues.

## A post-merge workflow for teams

1. Run collection in trusted CI on `main` using the actual checked-out commit and tree. Use `enrich --revision <commit>` to build history once for that base. Have existing runners emit per-test HTTP or coverage receipts during their normal runs. Collect route catalogs where generated routes require one.
2. Publish an immutable bundle for that repository, base commit, and execution variant. Put the runner, project or shard, toolchain, OS and image, relevant lockfiles, fixtures, service versions, flags, and collector schema version into the variant identity. Record which shards completed collection and keep earlier bundles available for PRs that still use those bases.
3. In PR CI, resolve the comparison base and look up that exact key in the trusted producer's artifacts. If the bundle is late, partial, expired, or incompatible, show the missing scope and continue full CI. A workflow can still run source and history analysis separately. Publish the shadow recommendation before using PR CI results to evaluate it.

## Provider-neutral bundle contract

The [bundle module](../src/base-evidence.js) exposes `publishBaseEvidence` for the producer and `verifyBaseEvidence` for the PR consumer. Publication records the repository, exact base commit and tree, variant, and SHA-256 of each file in the bundle. It packages the verified Relate history snapshot and the normalized trace receipt with the artifacts it references. Verification checks those identities and files and returns the verified paths for `--history` and `--base-traces`. The provider supplies the trusted producer identity and artifact transport. Choose variant identifiers that reflect the actual execution environment.
