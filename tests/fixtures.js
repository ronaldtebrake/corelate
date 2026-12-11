import fs from 'node:fs';
import path from 'node:path';
import { git } from '../src/inventory.js';

const caseFiles = { media: 'media/unchanged.test.js', export: 'export/unchanged.test.js' };
const accessFile = 'authorization/access.js';
const testCommand = file => `node --test ${file}`;

export const demoConfig = {
  version: 1, inventory_complete: true,
  components: {
    authorization: { inputs: ['authorization/*'] },
    media: { inputs: ['media/*'], depends_on: ['authorization'] },
    export: { inputs: ['export/*'] }
  },
  tasks: {
    'media-behavior': { command: testCommand(caseFiles.media), components: ['media'], complete: true, job: 'media' },
    'report-export': { command: testCommand(caseFiles.export), components: ['export'], complete: true, job: 'export' }
  }
};
export function fixture(directory, files = Object.fromEntries([accessFile, ...Object.values(caseFiles)]
  .map(file => [file, '// synthetic fixture\n']))) {
  fs.mkdirSync(directory, { recursive: true });
  git(directory, 'init', '-q');
  git(directory, 'config', 'user.email', 'fixture@example.invalid');
  git(directory, 'config', 'user.name', 'CoRelate fixture');
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), contents);
  }
  git(directory, 'add', '.'); git(directory, 'commit', '-qm', 'base');
  return git(directory, 'rev-parse', 'HEAD').toString().trim();
}
