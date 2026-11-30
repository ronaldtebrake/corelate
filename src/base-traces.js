import fs from 'node:fs';
import path from 'node:path';
import { checksum } from './config.js';
import { readBlobs } from './inventory.js';
import { readJSON } from './planner.js';

function relativePath(value) {
  return typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\\]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}

function httpPath(value) {
  return typeof value === 'string' && /^\/(?:[A-Za-z0-9_.~/-]|%[0-9A-Fa-f]{2})*$/.test(value) && !value.startsWith('//');
}

export function readBaseTraces(repo, base, head, receiptFile) {
  const receipt = readJSON(receiptFile);
  // Bundle validation has no PR head. A trial always supplies its actual head.
  const baseOnly = head === null;
  if (receipt?.version !== 1 || receipt.revision !== base.commit || (!baseOnly && base.commit === head.commit)) {
    throw new Error('base traces must use version 1 and match the exact comparison base, distinct from the head');
  }
  if (typeof receipt.collector !== 'string' || !receipt.collector.trim() ||
      typeof receipt.environment !== 'string' || !receipt.environment.trim() || !Array.isArray(receipt.tests)) {
    throw new Error('base traces require a collector, environment and test list');
  }
  const artifactRoot = fs.realpathSync(path.dirname(receiptFile));
  const artifacts = new Map();
  function verifyArtifact(artifact, digest) {
    if (!relativePath(artifact) || !/^[a-f0-9]{64}$/.test(digest ?? '')) throw new Error('invalid base trace artifact');
    if (!artifacts.has(artifact)) {
      const file = fs.realpathSync(path.join(artifactRoot, artifact));
      if (!file.startsWith(artifactRoot + path.sep) || !fs.statSync(file).isFile()) {
        throw new Error('base trace artifact must be a file inside the receipt directory');
      }
      artifacts.set(artifact, { file, digest: checksum(fs.readFileSync(file)) });
    }
    const verified = artifacts.get(artifact);
    if (verified.digest !== digest) throw new Error('base trace artifact digest mismatch: ' + artifact);
    return verified.file;
  }
  let catalog;
  if (receipt.route_catalog !== undefined) {
    const { artifact, artifact_sha256 } = receipt.route_catalog ?? {};
    const openapi = readJSON(verifyArtifact(artifact, artifact_sha256));
    if (typeof openapi?.openapi !== 'string' || !openapi.paths || typeof openapi.paths !== 'object') {
      throw new Error('base route catalog must be an OpenAPI document');
    }
    catalog = { artifact, artifact_sha256, paths: openapi.paths };
  }
  const identities = new Set();
  const blobs = new Map();
  for (const test of receipt.tests) {
    if (!test || !/^[a-z][a-z0-9_-]*$/.test(test.runner ?? '') || !relativePath(test.file) ||
        !Number.isSafeInteger(test.line) || test.line < 1 || !Array.isArray(test.observations) ||
        (test.coverage !== undefined && !Array.isArray(test.coverage)) ||
        (test.title !== undefined && (typeof test.title !== 'string' || !test.title.trim() || /[\x00-\x1f]/.test(test.title)))) {
      throw new Error('invalid base trace test identity or artifact');
    }
    const source = base.files[test.file];
    const candidate = baseOnly ? source : head.files[test.file];
    if (source?.kind !== 'blob' || !['100644', '100755'].includes(source.mode) || source.blob !== test.blob ||
        candidate?.blob !== source.blob || candidate?.mode !== source.mode) {
      throw new Error('base trace source must be tracked and unchanged at both revisions: ' + test.file);
    }
    blobs.set(test.file, source.blob);
    const coveredFiles = new Set();
    for (const covered of test.coverage ?? []) {
      const file = covered?.file;
      const source = base.files[file];
      if (!relativePath(file) || coveredFiles.has(file) || source?.kind !== 'blob' ||
          !['100644', '100755'].includes(source.mode) || !Array.isArray(covered.lines) || !covered.lines.length ||
          covered.lines.some(line => !Number.isSafeInteger(line) || line < 1)) {
        throw new Error('base coverage needs unique tracked source paths and executed line numbers');
      }
      coveredFiles.add(file);
      blobs.set(file, source.blob);
    }
    const key = JSON.stringify([test.runner, test.file, test.line]);
    if (identities.has(key)) throw new Error('duplicate traced test: ' + test.file + ':' + test.line);
    identities.add(key);
    verifyArtifact(test.artifact, test.artifact_sha256);
  }
  const sources = readBlobs(repo, [...blobs.values()]);
  const lines = new Map([...blobs.keys()].map((file, index) => [file, sources[index].toString('utf8').split(/\r?\n/)]));
  const tests = receipt.tests.map((test, index) => {
    const sourceLine = lines.get(test.file)[test.line - 1]?.trim();
    if (!sourceLine) throw new Error('invalid base trace source line: ' + test.file + ':' + test.line);
    const requests = new Map();
    for (const observation of test.observations) {
      const { method, path, status, followed_by } = observation ?? {};
      if (!/^[A-Z]{3,12}$/.test(method ?? '') || !httpPath(path) ||
          !Number.isInteger(status) || status < 100 || status > 599) {
        throw new Error('base trace observation requires a method, normalized pathname and HTTP status');
      }
      if (followed_by !== undefined) {
        if (method !== 'POST' || ![302, 303].includes(status) || followed_by?.method !== 'GET' ||
            !httpPath(followed_by.path) || !Number.isInteger(followed_by.status) || followed_by.status < 200 || followed_by.status >= 300) {
          throw new Error('base trace redirect requires a submitted POST and successful same-origin GET follow-up');
        }
        const { path: next, status: nextStatus } = followed_by;
        requests.set(JSON.stringify([method, path, status, next, nextStatus]), { method, path, status,
          followed_by: { method: 'GET', path: next, status: nextStatus } });
      }
      if (status >= 200 && status < 300) requests.set(JSON.stringify([method, path, status]), { method, path, status });
    }
    const { runner, file, line, blob, artifact, artifact_sha256 } = test;
    const coverage = (test.coverage ?? []).map(row => {
      if (row.lines.some(line => lines.get(row.file)[line - 1] === undefined)) {
        throw new Error('invalid executed line in base coverage: ' + row.file);
      }
      return { file: row.file, lines: [...new Set(row.lines)].sort((a, b) => a - b) };
    });
    return { key: 'base-test-' + index, runner, file, line, title: test.title ?? sourceLine, blob, artifact, artifact_sha256,
      observations: [...requests.values()], ...(coverage.length ? { coverage } : {}) };
  });
  return { revision: base.commit, collector: receipt.collector, environment: receipt.environment, tests, catalog,
    sourceArtifact: ({ path, sha256 }) => fs.readFileSync(verifyArtifact(path, sha256), 'utf8') };
}
