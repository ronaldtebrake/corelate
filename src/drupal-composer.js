import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readBlobs } from './inventory.js';

const isFile = entry => entry?.kind === 'blob' && ['100644', '100755'].includes(entry.mode);

function keyLine(text, key, value) {
  const quotedKey = JSON.stringify(key);
  const quotedValue = value === undefined ? null : JSON.stringify(value);
  const index = text.split('\n').findIndex(line => {
    const [prefix, ...rest] = line.split(':');
    return prefix.trim() === quotedKey && (quotedValue === null || rest.join(':').trim().replace(/,$/, '') === quotedValue);
  });
  return index < 0 ? null : index + 1;
}

function lockedPackages(text) {
  if (text === null) return new Map();
  const document = JSON.parse(text);
  return new Map(['packages', 'packages-dev'].flatMap(section => (document[section] ?? [])
    .map(record => [record.name, { record, section }])));
}

export function drupalComposerFacts(repo, before, after, changedPaths) {
  const lock = 'composer.lock';
  if (!changedPaths.includes(lock)) return null;
  const lockFiles = [before.files[lock], after.files[lock]];
  if (lockFiles.some(entry => entry && !isFile(entry))) return { lock, packages: [], requirements: [] };
  const blobs = readBlobs(repo, lockFiles.filter(isFile).map(entry => entry.blob));
  const [baseText, headText] = lockFiles.map(entry => isFile(entry) ? blobs.shift().toString('utf8') : null);
  const oldPackages = lockedPackages(baseText);
  const newPackages = lockedPackages(headText);
  const packages = [...new Set([...oldPackages.keys(), ...newPackages.keys()])].sort().flatMap(name => {
    const previous = oldPackages.get(name);
    const next = newPackages.get(name);
    if (isDeepStrictEqual(previous, next)) return [];
    return [{ name, before: previous?.record.version ?? null, after: next?.record.version ?? null,
      beforeReference: previous?.record.source?.reference ?? previous?.record.dist?.reference ?? null,
      afterReference: next?.record.source?.reference ?? next?.record.dist?.reference ?? null,
      revision: next ? after.commit : before.commit,
      line: keyLine(next ? headText : baseText, 'name', name) }];
  });
  if (!packages.length) return { lock, packages, requirements: [] };

  const manifests = Object.keys(after.files).sort().filter(file =>
    file.startsWith('web/modules/custom/') && file.endsWith('/composer.json') && isFile(after.files[file]));
  const modules = manifests.flatMap(manifest => {
    const dir = path.posix.dirname(manifest);
    const name = path.posix.basename(dir);
    const descriptor = `${dir}/${name}.info.yml`;
    return /^[a-z][a-z0-9_]*$/.test(name) && isFile(after.files[descriptor]) ? [{ name, manifest, descriptor }] : [];
  });
  const manifestBlobs = readBlobs(repo, modules.map(({ manifest }) => after.files[manifest].blob));
  const changed = new Set(packages.map(pkg => pkg.name));
  const requirements = modules.flatMap((module, index) => {
    const text = manifestBlobs[index].toString('utf8');
    let document;
    try { document = JSON.parse(text); } catch { return []; }
    return Object.entries(document.require ?? {}).flatMap(([dependency, constraint]) =>
      changed.has(dependency) && typeof constraint === 'string' ? [{ ...module, dependency, constraint, line: keyLine(text, dependency, constraint) }] : []);
  });
  return { lock, packages, requirements };
}
