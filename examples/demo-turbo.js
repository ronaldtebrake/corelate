import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './demo.js';
import { git } from '../src/inventory.js';
import { plan, readJSON, verify, writeJSON } from '../src/planner.js';

const binary = process.argv[2];
if (!binary) throw new Error('usage: node examples/demo-turbo.js PATH_TO_TURBO [NEW_DIRECTORY]');
const output = path.resolve(process.argv[3] ?? '.corelate/demo-turbo');
assert.ok(!fs.existsSync(output), 'choose a new output directory');
fs.mkdirSync(path.dirname(output), { recursive: true });
const staging = fs.mkdtempSync(path.join(path.dirname(output), '.turbo-demo-'));
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'corelate-turbo-fixture-'));

const checkoutTest = 'test/checkout.test.js';
const labelTest = 'test/label.test.js';
const source = 'src/tax.js';
const labelSource = 'src/label.js';
const testSource = (name, module, fn, expectation) => [
  "import { expect, test } from 'vitest';",
  `import { ${fn} } from '../${module}';`,
  `test('${name}', () => ${expectation});`,
  '',
].join('\n');

try {
  const packageName = 'corelate-turbo-fixture';
  const packageVersion = '1.0.0';
  const base = fixture(repo, {
    'package.json': JSON.stringify({ name: packageName, version: packageVersion, private: true, type: 'module',
      packageManager: 'npm@11.6.2', scripts: { test: 'vitest run' }, devDependencies: { vitest: '5.0.0' } }),
    'package-lock.json': JSON.stringify({ name: packageName, version: packageVersion, lockfileVersion: 3,
      packages: { '': { name: packageName, version: packageVersion } } }),
    'turbo.json': '{"tasks":{"test":{}}}\n',
    'vitest.config.js': "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { include: ['test/**/*.test.js'] } });\n",
    [source]: 'export const total = cents => cents + 20;\n',
    [labelSource]: 'export const label = id => `Order ${id}`;\n',
    [checkoutTest]: testSource('adds tax', source, 'total', 'expect(total(100)).toBe(120)'),
    [labelTest]: testSource('formats label', labelSource, 'label', "expect(label(2)).toBe('Order 2')"),
  });
  fs.writeFileSync(path.join(repo, source), 'export const total = cents => cents + 10;\n');
  git(repo, 'add', '--', source);
  git(repo, 'commit', '-qm', 'change the tax calculation');
  const head = git(repo, 'rev-parse', 'HEAD').toString().trim();
  const receipt = path.join(staging, 'capture.json');
  execFileSync(process.execPath, [fileURLToPath(new URL('./capture-turbo.js', import.meta.url)),
    '--repo', repo, '--base', base, '--head', head, '--turbo', binary, '--output', receipt], { timeout: 180000 });

  const reviewed = { version: 1, inventory_complete: true, components: { source: { inputs: ['src/*'] } }, tasks: {
    checkout: { command: `vitest run ${checkoutTest}`, inputs: [checkoutTest, source], complete: true },
    label: { command: `vitest run ${labelTest}`, inputs: [labelTest, labelSource], complete: true },
  } };
  // Withhold one real input while keeping the other variables fixed to test the added evidence.
  const control = structuredClone(reviewed);
  control.tasks.checkout.inputs = [checkoutTest];
  const turboTrace = readJSON(receipt);
  const snapshots = [
    ['withheld-input', control, undefined],
    ['withheld-input-with-turbo', control, turboTrace],
    ['reviewed', reviewed, undefined],
    ['reviewed-with-turbo', reviewed, turboTrace],
  ];
  const comparison = Object.fromEntries(snapshots.map(([name, config, trace]) => {
    const snapshot = path.join(staging, name);
    const result = plan({ repo, base, head, config, output: snapshot, turboTrace: trace });
    verify(snapshot);
    assert.equal(result.tasks.label.decision, 'would_skip');
    assert.equal(result.full_ci_required, true);
    return [name, result.tasks.checkout];
  }));
  assert.equal(comparison['withheld-input'].decision, 'would_skip');
  assert.equal(comparison['withheld-input-with-turbo'].decision, 'run');
  assert.equal(comparison.reviewed.decision, comparison['reviewed-with-turbo'].decision);
  assert.ok(comparison['reviewed-with-turbo'].reasons.some(reason => reason.kind === 'turbo_trace'));
  git(repo, 'bundle', 'create', path.join(staging, 'fixture.bundle'), '--all');
  writeJSON(path.join(staging, 'comparison.json'), { base, head, changed: source, test: checkoutTest, comparison });
  fs.renameSync(staging, output);
  console.log(JSON.stringify({ output, comparison: path.join(output, 'comparison.json'),
    report: path.join(output, 'withheld-input-with-turbo', 'report.html') }, null, 2));
} finally {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(staging, { recursive: true, force: true });
}
