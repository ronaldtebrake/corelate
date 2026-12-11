import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Git objects only: no checkout changes, hooks, or application commands.
export function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { maxBuffer: 128 * 1024 * 1024 });
}
export function resolveRevision(repo, revision) {
  return git(repo, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`).toString().trim();
}
export function inventory(repo, revision) {
  const commit = resolveRevision(repo, revision);
  const files = Object.create(null);
  const raw = git(repo, 'ls-tree', '-rz', '--full-tree', commit);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  for (const entry of text.split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\t');
    const [mode, kind, blob] = entry.slice(0, separator).split(' ');
    files[entry.slice(separator + 1)] = { mode, kind, blob };
  }
  return { commit, tree: git(repo, 'rev-parse', `${commit}^{tree}`).toString().trim(), files };
}
export function readBlobs(repo, blobs) {
  if (!blobs.length) return [];
  if (blobs.some(blob => !/^[a-f0-9]{40,64}$/.test(blob))) throw new Error('invalid Git blob ID');
  const data = execFileSync('git', ['-C', repo, 'cat-file', '--batch'], {
    input: blobs.join('\n') + '\n', maxBuffer: 256 * 1024 * 1024
  });
  let offset = 0;
  return blobs.map(blob => {
    const newline = data.indexOf(10, offset);
    if (newline < 0) throw new Error('truncated Git blob batch');
    const [id, kind, sizeText] = data.subarray(offset, newline).toString().split(' ');
    const size = Number(sizeText);
    const end = newline + 1 + size;
    if (id !== blob || kind !== 'blob' || !Number.isSafeInteger(size) || size < 0 || data[end] !== 10) {
      throw new Error('invalid Git blob batch response');
    }
    const bytes = data.subarray(newline + 1, end);
    offset = end + 1;
    return bytes;
  });
}
export function inspect(repo, revision = 'HEAD') {
  const inv = inventory(repo, revision);
  const candidates = [];
  for (const [file, fact] of Object.entries(inv.files)) {
    const manifest = path.posix.basename(file);
    if (!['package.json', 'composer.json'].includes(manifest) || !['100644', '100755'].includes(fact.mode)) continue;
    try {
      const data = JSON.parse(git(repo, 'cat-file', 'blob', fact.blob));
      if (!data.scripts || typeof data.scripts !== 'object' || Array.isArray(data.scripts)) continue;
      for (const [name, command] of Object.entries(data.scripts)) {
        const commands = manifest === 'composer.json' && Array.isArray(command) ? command : [command];
        if (!commands.length || !commands.every(step => typeof step === 'string' && step.trim())) continue;
        candidates.push({ id: `${file}:${name}`, command, cwd: path.posix.dirname(file), evidence: file, status: 'candidate; requires review' });
      }
    } catch { /* Malformed metadata cannot establish a task boundary. */ }
  }
  return { commit: inv.commit, tree: inv.tree, files: Object.keys(inv.files).length, task_candidates: candidates,
    ci_files: Object.keys(inv.files).filter(p => p.startsWith('.github/workflows/') || p.startsWith('.buildkite/')),
    limitations: ['Script candidates are not a complete CI inventory.', 'No application commands or framework adapters execute.'] };
}
