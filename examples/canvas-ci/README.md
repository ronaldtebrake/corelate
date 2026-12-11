# Which tests catch a Drupal link-field regression?

This is a controlled fault injection for the [Canvas 1.0.0 Chromium spec](https://git.drupalcode.org/project/canvas/-/blob/1.0.0/tests/src/Playwright/componentOperations.spec.ts). A PR removes the code that hides Drupal’s default link help. No test changes. The workflow tests the actual merge tree on an ephemeral Drupal installation.

**Prediction recorded before opening the PR.** All eight cases reach the PHP file. The five starting at lines 94, 166, 196, 322 and 347 should reach the edited method. Only the test at 166 should fail, at line 193, with one instance of help text instead of zero. The query gets no expected line numbers or test outcomes.

1. The target branch `codex/canvas-ci-base` plays the role of main. On push, CI runs all eight tests. Each test tags its local requests. PCOV reports executed lines in the target class. PHP reflection maps those lines to methods. CoRelate writes the test, request and method relationships into one RelateDB file.
2. On PRs to that branch, CI downloads the successful push artifact for the exact first parent. It verifies the checksums and test inventory. On a working copy, the Git diff adds a `CHANGES_METHOD` edge. [Cypher](selection.cypher) follows that edge back to tests. The PR collects no new coverage.
3. CI runs the selected cases and checks them against an independent run of the whole spec. A green comparison means both runs detected the same deliberate failure, all remaining cases passed, and no failure was missed. It does **not** mean the change is safe to merge. Unverified evidence requires a full run and cannot pass this proof.

The Actions summary shows Playwright durations, not total CI savings. This verification job deliberately pays for both runs. The base artifact contains the original store and receipt. The PR artifact includes the queryable copy, request witnesses, selectors and measured outcomes. Rerun the base workflow before replaying a PR if the 90-day artifact expires.

The [fixture](canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php) is the upstream Drupal Canvas class from release 1.0.0 under [GPL-2.0-or-later](canvas/LICENSE.txt). CI checks it against the release before overlaying the PR version. These historical dependencies are for loopback-only disposable tests, never deployment. Coverage and selection are scoped to this class and one existing method body in this experiment.
