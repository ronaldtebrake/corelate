# Source ingestion

CoRelate stores evidence for a specific Git revision before querying a change. In the [Drupal example](../README.md#what-relatedb-does), a Playwright test links to a request and the corresponding PHP method. The general CLI can also import reviewed dependencies and source analysis.

The impact query runs against Relate through its JavaScript SDK. CI can capture expensive evidence separately, retain its revision and provenance, and load it with the Git change. External analyzers supply evidence for the graph. The reviewed policy controls which task boundaries are complete enough to propose omissions.

## Optional Turborepo evidence

If your repository already uses Turborepo, CoRelate can import test-file evidence from its experimental `turbo trace affected` command. Start from a clean checkout of the exact revision your CI tests, choose an ancestor as the base, and use a Turbo binary that supports the command. The capture writes a new receipt outside the checkout. The default workflow uses Git, the reviewed policy, and Relate. [Turborepo trace reference](https://turborepo.dev/docs/reference/trace)

```sh
repo_dir=/path/to/your-repository
base_revision=BASE_COMMIT
tested_revision=$(git -C "$repo_dir" rev-parse HEAD)
policy_file=/path/to/reviewed-policy.json
pilot_dir=$(mktemp -d)

node examples/capture-turbo.js --repo "$repo_dir" --base "$base_revision" \
  --head "$tested_revision" --turbo /path/to/turbo --output "$pilot_dir/turbo-trace.json"
node src/cli.js plan --repo "$repo_dir" --base "$base_revision" --head "$tested_revision" \
  --config "$policy_file" --turbo-trace "$pilot_dir/turbo-trace.json" --output "$pilot_dir/plan"
```

For a supported `FileChanged` result, the import records the source witness. Relate traces the reported test file to the changed input on that Git tree and back to each task whose `inputs` match the test path. List those test files or patterns in the task’s `inputs` in your reviewed policy. The snapshot keeps the captured receipt and checksum. The report shows the Turbo version and counts for ignored entries and tasks Turbo could not cover.

This evidence can retain a task or add an explanation to a task already in scope. Omission decisions still use the same reviewed inventory and dependency boundaries. To compare, run `plan` again on the same revisions and policy, leaving out `--turbo-trace` and writing to a new output directory.
