# Use CoRelate in a Git repository

The [Drupal demo](../README.md#run-the-live-query) queries recorded method coverage. The general planner works with committed Git trees and a reviewed set of dependencies. It builds a RelateDB graph and explains which CI tasks a change reaches. It never runs project scripts. Keep full CI enabled while you compare the proposed selection with actual outcomes.

## Check the package in isolation

After `npm ci` in the CoRelate checkout, run `npm run test:package`. This installs the actual tarball in a temporary project. A change to an access check breaks an unchanged media test. CoRelate proposes running just that test. The harness runs the selected and full sets, compares failures, then checks that an unknown file keeps both tests. It also opens the bundled Drupal graph through the installed CLI.

## Install the local build

From the CoRelate checkout, create an npm tarball. Pass the resulting absolute path to the other project's package manager. These instructions use a local build and require no registry release of CoRelate.

```sh
npm pack
```

In a project with an existing `package.json`, run the following with the path to your tarball. This adds a development dependency and updates the project's lockfile.

```sh
npm install --save-dev /absolute/path/to/corelate-0.1.0.tgz
./node_modules/.bin/corelate inspect
```

For a read-only evaluation of any Git repository, including a PHP project with no npm setup, run the CLI directly from the CoRelate checkout after `npm ci`.

```sh
node src/cli.js inspect --repo /absolute/path/to/project
```

`inspect` reads tracked npm and Composer scripts and lists CI files at `HEAD`. These are candidates for review. The planner needs an explicit map of which files each task depends on. Uncommitted edits are outside the comparison.

## Plan a diff

The package check uses the following policy. For a real project, adapt the paths, dependencies and jobs. Save the reviewed policy as `corelate.json` in the target project. Only mark an inventory or task complete after checking all inputs, including shared setup, configuration, fixtures and lockfiles. Start with `false` when unsure.

```json
{
  "version": 1,
  "inventory_complete": true,
  "components": {
    "authorization": { "inputs": ["authorization/*"] },
    "media": { "inputs": ["media/*"], "depends_on": ["authorization"] },
    "export": { "inputs": ["export/*"] }
  },
  "tasks": {
    "media-behavior": {
      "command": "node --test media/unchanged.test.js",
      "components": ["media"], "complete": true, "job": "media"
    },
    "report-export": {
      "command": "node --test export/unchanged.test.js",
      "components": ["export"], "complete": true, "job": "export"
    }
  }
}
```

Run these commands from the target repository after installing the package. This example compares the last two commits. For a PR, use the actual base and tested revisions available in your clone. Pick a fresh output directory for each plan.

```sh
cli=./node_modules/.bin/corelate
out=$(mktemp -d)
"$cli" plan --base HEAD~1 --head HEAD --config corelate.json --output "$out/plan"
"$cli" explain --snapshot "$out/plan" --task media-behavior
"$cli" verify --snapshot "$out/plan"
```

Open `$out/plan/report.html` to see the paths behind each choice. With this policy, editing `authorization/access.js` reaches `media-behavior` through the media component. The separate export task gets `would_skip`. Editing an unowned file keeps both tasks.

- Patterns are relative to the repository root. `*` spans directories and `?` matches one character. Use `global_inputs` for changes that require every task.
- CoRelate queries both Git trees through the embedded Relate SDK. It retains prerequisites and tasks that share a job. Incomplete inventories, unresolved changes and exhausted graph searches keep the full run.
- The snapshot includes `graph.rl`, `plan.json`, the policy and checksums. `would_skip` is a recommendation. The output keeps `full_ci_required: true`. If planning or verification fails, run the full suite.
- `validate --snapshot DIR --results FILE` checks observed jobs against the tested commit and tree. The [validation code](../src/validation.js) reports omitted failures and missing outcomes.

The installed `corelate demo` command always opens the included PR #2 graph. To extend your own CI analysis, see [optional base traces](base-refresh.md) and [Turbo evidence](source-ingestion.md).
