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
2. Publish an immutable bundle for that repository, base commit, and execution variant. Put the runner, project or shard, toolchain, OS and image, relevant lockfiles, fixtures, service versions, flags, and collector schema version into the variant identity. Record which shards completed collection and keep earlier bundles available for PRs that still use those bases.
3. In PR CI, resolve the comparison base and look up that exact key in the trusted producer's artifacts. If the bundle is late, partial, expired, or incompatible, show the missing scope and continue full CI. A workflow can still run source and history analysis separately. Publish the shadow recommendation before using PR CI results to evaluate it.

## Provider-neutral bundle contract

The [bundle module](../src/base-evidence.js) exposes `publishBaseEvidence` for the producer and `verifyBaseEvidence` for the PR consumer. Publication records the repository, exact base commit and tree, variant, and SHA-256 of each file in the bundle. It packages the verified Relate history snapshot and the normalized trace receipt with the artifacts it references. Verification checks those identities and files and returns the verified paths for `--history` and `--base-traces`. The provider supplies the trusted producer identity and artifact transport. Choose variant identifiers that reflect the actual execution environment.

The [GitHub Actions prototype](../.github/workflows/base-evidence.yml) runs its producer on pushes to `main` and the dedicated proof branch. It captures native V8 coverage per synthetic Node test, packages it with Relate history, and retains each artifact for 14 days. Application CI supplies its own runner-specific receipts and variant identity. [GitHub workflow artifacts](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflow-artifacts)

The PR job checks the parents of GitHub's actual CI merge commit. It uses the target-side parent as the comparison base for that tested tree. It loads the exact artifact from a successful push run of the same workflow on that branch and runs the planner from trusted base code. The transport receipt records the producer run and artifact IDs. The proof branch's test job observes the native outcomes after the advisory recommendation has been written.

### Buildkite

Add a producer step such as `corelate-base-evidence` to a trusted pipeline for protected `main`. Confirm the actual checkout matches the expected main revision. After the runners collect their receipts, call `publishBaseEvidence`, archive the bundle, and upload it as `corelate-base-v1-<commit>-<variant>.tar.gz`. The PR job finds the trusted producer build for the full base SHA on `main`, using the approved pipeline and step. Use the Buildkite build ID for the download. [Buildkite builds API](https://buildkite.com/docs/apis/rest-api/builds#list-builds-for-a-pipeline)

```sh
buildkite-agent artifact download "corelate-base-v1-${base_commit}-${variant}.tar.gz" downloads/ \
  --build "$trusted_main_build_id" --step corelate-base-evidence
```

Unpack to a temporary directory and call `verifyBaseEvidence` with the repository, comparison-base revision, and expected variant. Pass the verified paths to `trial`. Use only approved producers when resolving a build. The artifact hash checks establish consistency with the manifest, and access to publish trusted bundles belongs to the main pipeline. [Buildkite artifact commands](https://buildkite.com/docs/agent/cli/reference/artifact)

## Artifact retention and cache use

Package and build caches remain useful for speeding up installs and build steps. Keep their keys and retention independent of base evidence. Set a retention period for the evidence bundles under the repository's data policy and expected PR lifetime. The publisher copies referenced artifact bytes, so give it only approved artifacts such as filtered coverage or sanitized request observations. Keep any raw traces that policy permits in restricted diagnostic storage with a separate, short expiry. [GitHub dependency caching](https://docs.github.com/en/actions/concepts/workflows-and-actions/dependency-caching)

An unchanged test file can execute a different path after a helper, fixture, or configuration change. Preserve the original capture revision and refresh traces for a new base using its normal CI runs.

## What we checked

In a disposable Git fixture, a documentation-only merge moved the base while the test file stayed byte-identical. CoRelate rejected the previous history snapshot and previous trace receipt independently. With refreshed history alone, the provisional shortlist proposed omitting the test for the next service-file change. Adding fresh native Node coverage at that same base made it prioritize the test. Full CI remained required in both shadow plans.
