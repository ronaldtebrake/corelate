import fs from 'node:fs';
import path from 'node:path';
import { readBaseTraces } from './base-traces.js';
import { checksum } from './config.js';
import { inventory } from './inventory.js';
import { readJSON, verify, writeJSON } from './planner.js';

const kind = 'base-evidence';
const receiptName = 'traces/receipt.json';
const variantPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function context(repo, revision, repository, variant) {
  if (typeof repository !== 'string' || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repository) ||
      repository.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('base evidence requires an owner/repository identity');
  }
  if (typeof variant !== 'string' || !variantPattern.test(variant)) {
    throw new Error('base evidence requires an execution variant slug');
  }
  return { repo, base: inventory(repo, revision), repository: repository.toLowerCase(), variant };
}

function relativeFile(name) {
  return typeof name === 'string' && name.length > 0 && !/[\x00-\x1f\x7f\\:]/.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..');
}

function regularFile(root, relative) {
  if (!fs.lstatSync(root).isDirectory()) throw new Error('base evidence requires a regular directory');
  const parts = relative.split('/');
  let entry = root;
  for (const [index, part] of parts.entries()) {
    entry = path.join(entry, part);
    const stat = fs.lstatSync(entry);
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error('base evidence requires regular files and directories, without symlinks');
    }
  }
  return entry;
}

function listFiles(root, prefix = '') {
  if (!fs.lstatSync(root).isDirectory()) throw new Error('base evidence requires a regular directory');
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!relativeFile(entry.name)) throw new Error('invalid base evidence filename');
    const relative = prefix + entry.name;
    if (entry.isDirectory()) {
      const children = listFiles(path.join(root, entry.name), relative + '/');
      if (!children.length) throw new Error('unexpected empty directory in base evidence');
      files.push(...children);
    } else if (entry.isFile()) {
      files.push(relative);
    } else {
      throw new Error('base evidence requires regular files and directories, without symlinks');
    }
  }
  return files.sort();
}

function sameFiles(actual, expected) {
  return actual.length === expected.length &&
    [...actual].sort().every((file, index) => file === expected[index]);
}

function manifestFiles(value) {
  if (!value?.files || Array.isArray(value.files) || typeof value.files !== 'object') {
    throw new Error('base evidence requires a checksum manifest');
  }
  return Object.keys(value.files).sort();
}

function historyFiles(history) {
  const files = listFiles(history);
  if (!files.includes('manifest.json')) throw new Error('base evidence is missing the Relate history manifest');
  const manifest = readJSON(path.join(history, 'manifest.json'));
  if (manifest.kind !== 'git-enrichment' || manifest.schema_version !== 1 ||
      !sameFiles(files, ['manifest.json', ...manifestFiles(manifest)].sort()) ||
      files.some(file => file.includes('/'))) {
    throw new Error('base evidence requires an exact Relate Git history snapshot');
  }
  return files;
}

function traceFiles(receipt) {
  if (!Array.isArray(receipt?.tests)) throw new Error('base evidence requires a trace receipt');
  const files = receipt.tests.map(test => test?.artifact);
  if (receipt.route_catalog !== undefined) files.push(receipt.route_catalog?.artifact);
  if (files.some(file => !relativeFile(file) || file === 'receipt.json')) {
    throw new Error('invalid base evidence trace artifact path');
  }
  return [...new Set(files)].sort();
}

function verifyBundle(bundle, expected) {
  const files = listFiles(bundle);
  if (!files.includes('manifest.json')) throw new Error('base evidence is missing its manifest');
  const manifest = readJSON(path.join(bundle, 'manifest.json'));
  if (manifest?.schema_version !== 1 || manifest.kind !== kind || manifest.status !== 'ready') {
    throw new Error('invalid base evidence manifest');
  }
  if (manifest.repository !== expected.repository || manifest.variant !== expected.variant ||
      manifest.base?.commit !== expected.base.commit || manifest.base.tree !== expected.base.tree) {
    throw new Error('base evidence repository, exact comparison base or execution variant does not match');
  }

  const declared = manifestFiles(manifest);
  if (!sameFiles(files, ['manifest.json', ...declared].sort()) || !files.includes(receiptName)) {
    throw new Error('base evidence does not contain exactly its declared files');
  }
  for (const file of declared) {
    const absolute = path.join(bundle, file);
    if (checksum(fs.readFileSync(absolute)) !== manifest.files[file]) {
      throw new Error('base evidence checksum mismatch: ' + file);
    }
  }

  const history = path.join(bundle, 'history');
  const baseTraces = path.join(bundle, receiptName);
  const receipt = readJSON(baseTraces);
  const recognized = [
    receiptName,
    ...historyFiles(history).map(file => 'history/' + file),
    ...traceFiles(receipt).map(file => 'traces/' + file),
  ].sort();
  if (!sameFiles(declared, recognized)) throw new Error('base evidence contains undeclared history or trace artifacts');
  verify(history);
  if (readJSON(path.join(history, 'receipt.json')).commit !== expected.base.commit) {
    throw new Error('Relate history does not match the exact comparison base');
  }
  if (receipt.environment !== expected.variant) {
    throw new Error('base trace receipt does not match the execution variant');
  }
  readBaseTraces(expected.repo, expected.base, null, baseTraces);
  return { manifest, history, baseTraces };
}

export function verifyBaseEvidence({ repo, revision, repository, variant, bundle }) {
  return verifyBundle(path.resolve(bundle), context(repo, revision, repository, variant));
}

function assertNewOutput(output) {
  if (fs.lstatSync(output, { throwIfNoEntry: false })) {
    throw new Error('base evidence output already exists');
  }
}

export function publishBaseEvidence({ repo, revision, repository, variant, history, traceReceipt, output }) {
  const expected = context(repo, revision, repository, variant);
  output = path.resolve(output);
  const traceRoot = path.dirname(traceReceipt);
  const sourceReceipt = regularFile(traceRoot, path.basename(traceReceipt));
  const traces = traceFiles(readJSON(sourceReceipt));
  const sources = [
    [receiptName, sourceReceipt],
    ...historyFiles(history).map(file => ['history/' + file, regularFile(history, file)]),
    ...traces.map(file => ['traces/' + file, regularFile(traceRoot, file)]),
  ];

  assertNewOutput(output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.base-evidence-'));
  try {
    const files = Object.create(null);
    for (const [file, source] of sources) {
      const target = path.join(staging, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      files[file] = checksum(fs.readFileSync(target));
    }
    const { base, repository, variant } = expected;
    writeJSON(path.join(staging, 'manifest.json'), {
      schema_version: 1, kind, status: 'ready', repository, base: { commit: base.commit, tree: base.tree }, variant, files,
    });
    const { manifest } = verifyBundle(path.resolve(staging), expected);
    assertNewOutput(output);
    fs.renameSync(staging, output);
    return { manifest, history: path.join(output, 'history'), baseTraces: path.join(output, receiptName) };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
