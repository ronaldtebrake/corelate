# Post-merge evidence fixture

The media case executes `access.mjs`. The export case exercises separate code. Running the cases individually lets Node attribute coverage to each exact test file.

```sh
node --test examples/post-merge-fixture/media.case.mjs
node --test examples/post-merge-fixture/export.case.mjs
```

The proof changes the authorization comparison in `access.mjs` from `===` to `!==` after a synthetic merge. Both cases pass on the merge commit. The unchanged media case fails after the comparison flips, and the export case continues to pass.

The post-merge proof uses a documentation-only integration change.
