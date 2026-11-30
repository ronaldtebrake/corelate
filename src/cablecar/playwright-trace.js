import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checksum } from '../config.js';

const maxTraceBytes = 32 * 1024 * 1024;
const localSite = /^https?:\/\/test-[a-z0-9-]+\.cablecar\.localhost(?::\d+)?$/;

export function readPlaywrightTrace({ archive, receiptFile, pr }) {
  if (!archive && !receiptFile) return null;
  if (!archive || !receiptFile) throw new Error('provide both --playwright-trace and --trace-receipt');
  const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  if (receipt.pull_request !== pr.number || receipt.head !== pr.head) {
    throw new Error('Playwright trace receipt must match the PR number and exact head');
  }
  const test = receipt.test;
  if (!test || typeof test.file !== 'string' || !/^[\w.-]+\.spec\.[cm]?[jt]sx?$/.test(test.file) ||
      typeof test.title !== 'string' || !test.title.trim() || typeof test.project !== 'string' || !test.project.trim() ||
      !Number.isSafeInteger(test.line) || test.line < 1 || !/^[a-f0-9]{64}$/.test(test.sha256) ||
      typeof test.temporary !== 'boolean') {
    throw new Error('invalid Playwright test identity in trace receipt');
  }
  const sourcePath = path.resolve(path.dirname(receiptFile), test.file);
  if (fs.statSync(sourcePath).size > 1024 * 1024) throw new Error('Playwright spec exceeds 1 MiB');
  const source = fs.readFileSync(sourcePath);
  if (checksum(source) !== test.sha256) throw new Error('Playwright spec SHA-256 does not match the trace receipt');

  archive = path.resolve(archive);
  if (fs.statSync(archive).size > maxTraceBytes) throw new Error('Playwright trace exceeds 32 MiB');
  const unzip = args => execFileSync('unzip', args, { encoding: 'utf8', maxBuffer: maxTraceBytes, timeout: 30000 });
  const entries = unzip(['-Z1', archive]).split('\n');
  const events = name => unzip(['-p', archive, name]).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const browserParts = entries.filter(name => /^(?:\d+-)?trace(?:-\d+)?\.trace$/.test(name));
  const requests = new Map();
  let verifiedBrowser = false;
  for (const part of browserParts) {
    const context = events(part).find(event => event.type === 'context-options' && event.options?.baseURL);
    if (!context) continue;
    const location = test.file + ':' + test.line;
    const [traceLocation] = typeof context.title === 'string' ? context.title.split(' › ') : [];
    if ((traceLocation !== location && !traceLocation?.endsWith('/' + location)) ||
        !context.title.endsWith(' › ' + test.title)) {
      throw new Error('Playwright trace browser context does not identify the test in the receipt');
    }
    const origin = new URL(context.options.baseURL).origin;
    if (!localSite.test(origin)) throw new Error('Playwright trace must identify a CableCar replay site');
    verifiedBrowser = true;
    const network = part.replace(/\.trace$/, '.network');
    if (!entries.includes(network)) continue;
    for (const event of events(network)) {
      if (event.type !== 'resource-snapshot') continue;
      const { request, response } = event.snapshot;
      const url = new URL(request.url);
      if (url.origin !== origin || !/^[A-Z]+$/.test(request.method) || !Number.isInteger(response.status) ||
          response.status < 200 || response.status >= 300) continue;
      const observed = { method: request.method, path: url.pathname, status: response.status };
      requests.set(JSON.stringify(observed), observed);
    }
  }
  if (!verifiedBrowser) throw new Error('no browser context for the Playwright test was found in the trace');
  return {
    source,
    evidence: {
      test: { file: test.file, title: test.title, line: test.line, project: test.project, sha256: test.sha256, temporary: test.temporary },
      archive_sha256: checksum(fs.readFileSync(archive)),
      requests: [...requests.values()],
    },
  };
}
