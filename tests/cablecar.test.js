import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../src/inventory.js';
import { addedLines, cableCarInputs, readWorkflowContract } from '../src/cablecar/inputs.js';

const cms = 'applications/community_management_system/';
const cmsRoot = 'tests/behat/features/capabilities';
const profileRoot = 'html/profiles/contrib/social/tests/behat/features/capabilities';
const escape = text => text.replaceAll('/', '\\/');
const discover = '        find {' + cmsRoot + ',' + profileRoot + '} -type d -exec sh -c "ls {}" \';\' -print' +
  " | sed 's/" + escape(profileRoot) + "/install-profile/g' | sed 's/" + escape(cmsRoot) + "/cms/g'";
const workflow = ['jobs:', '  behat_feature_discovery:', '    run: |', discover,
  ...[['behat', 'Behat Tests', ''], ['behat-update', 'Behat Tests (Update)', 'update']].flatMap(([id, name, update]) => [
    '  ' + id + ':', '    name: "' + name + '"', '    strategy:', '      matrix:',
    '        feature: ${{ fromJson(needs.behat_feature_discovery.outputs.features) }}', '        update:', '          - "' + update + '"',
    '    steps:', '      - run: |',
    '          TEST_PATH="$(echo "${{ matrix.feature }}"' + " | sed 's/install-profile/" + escape(profileRoot) + "/g' | sed 's/cms/" + escape(cmsRoot) + "/g'" + ')"',
    '          for test in ' + cms + '$TEST_PATH/*.feature; do',
    '            if head -n1 $test | grep -q "@disabled"; then',
    '              continue', '            fi', '          done'
  ])
].join('\n');

test('derive anchors only from added lines and retain their exact line positions', () => {
  const rows = addedLines('+++ b/config.yml\n@@ -3 +3,2 @@\n-old_term_here\n+views_bulk_operations: on\n+file: https://example.test/do_not_index\n');
  assert.deepEqual(rows.map(row => [row.line, row.terms]), [[3, ['views-bulk-operations', 'views_bulk_operations']], [4, []]]);
});

test('reject a matrix change and an extra file filter', () => {
  assert.equal(readWorkflowContract(workflow).variants.length, 2);
  assert.throws(() => readWorkflowContract(workflow.replace('        update:', '        shard: [1, 2]\n        update:')), /matrix dimensions/);
  assert.throws(() => readWorkflowContract(workflow.replace('          done', '            continue\n          done')), /file filters/);
});

test('rebuild the matrix from Git and exclude disabled files with the workflow rule', t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-cablecar-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const write = (file, text) => {
    const target = path.join(repo, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  git(repo, 'config', 'user.name', 'Fixture');
  write('.github/workflows/qualitychecks.yml', workflow);
  const alive = cms + cmsRoot + '/demo/active.feature';
  const disabled = cms + cmsRoot + '/demo/disabled.feature';
  const disabledOnly = cms + profileRoot + '/none/disabled.feature';
  write(alive, 'Feature: before\n');
  write(disabled, '@disabled\nFeature: skipped\n');
  write(disabledOnly, '@disabled\nFeature: skipped\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  write(alive, 'Feature: after\n');
  git(repo, 'commit', '-qam', 'head');
  const inputs = cableCarInputs(repo, 'HEAD^', 'HEAD');
  assert.deepEqual(inputs.anchors, []);
  assert.deepEqual(inputs.jobs.map(job => job.inputs), [[alive], [alive]]);
  assert.deepEqual(inputs.jobs.map(job => job.id), ['Behat Tests (cms/demo)', 'Behat Tests (Update) (cms/demo, update)']);
  assert.deepEqual(new Set(inputs.disabled), new Set([disabled, disabledOnly]));
  assert.deepEqual(inputs.emptyDirectories, ['install-profile/none']);
});
