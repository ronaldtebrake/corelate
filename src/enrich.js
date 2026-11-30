import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { git, resolveRevision } from './inventory.js';
import { publish, readJSON, writeJSON } from './planner.js';

// Use Relate's first-party importer unchanged. Correlation never grants omission authority.
export function enrich({ repo, output, relate = 'relate', maxCommits = 100, revision = 'HEAD', env = process.env }) {
  if (!Number.isSafeInteger(maxCommits) || maxCommits < 1) throw new Error('max-commits must be a positive integer');
  if (fs.existsSync(output)) throw new Error('output exists; enrichment requires a fresh store');
  const start = performance.now();
  const commit = resolveRevision(repo, revision);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(output), '.enrich-'));
  const checkout = path.resolve(staging, 'history.git');
  try {
    // A private bare clone pins HEAD without changing the user's checkout.
    execFileSync('git', ['clone', '--quiet', '--bare', '--shared', '--', path.resolve(repo), checkout]);
    git(checkout, 'update-ref', '--no-deref', 'HEAD', commit);
    const run = args => execFileSync(relate, args, { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024, env });
    const version = run(['--version']).trim();
    const extensions = run(['extension', 'list']).trim();
    const args = ['run', 'git-to-graph', checkout, '--max-commits', String(maxCommits), '--max-changeset', '50', '-d', path.resolve(staging, 'history.rl')];
    const log = run(args);
    execFileSync(process.execPath, [fileURLToPath(new URL('./enrich-worker.js', import.meta.url)), path.resolve(staging, 'history.rl'), path.resolve(staging, 'evidence.json')], { timeout: 300000 });
    const evidence = readJSON(path.join(staging, 'evidence.json'));
    const relative = value => value.startsWith(checkout + '/') ? value.slice(checkout.length + 1) : value;
    evidence.co_changes = evidence.co_changes.map(e => ({ ...e, source: relative(e.source), target: relative(e.target) }));
    evidence.touched = evidence.touched.map(e => ({ ...e, path: relative(e.path) }));
    const receipt = { producer: 'Relate first-party git-to-graph', version, extensions, commit, max_commits: maxCommits,
      max_changeset: 50, command: [relate, ...args], importer_log: log,
      commits: evidence.commits.length, co_change_pairs: evidence.co_changes.length,
      analysis_seconds: (performance.now() - start) / 1000, selection_authority: false,
      limitations: ['Merge commits omitted by native importer.', 'Large changesets do not produce co-change pairs.',
        'Co-change is a suggestion, not proof of dependency or Behat coverage.', 'Native path keys refer to the temporary pinned bare clone; evidence.json uses repository-relative paths.'] };
    writeJSON(path.join(staging, 'evidence.json'), evidence);
    writeJSON(path.join(staging, 'receipt.json'), receipt);
    const payload = JSON.stringify({ receipt, evidence }).replaceAll('<', '\\u003c');
    fs.writeFileSync(path.join(staging, 'report.html'), `<!doctype html><meta charset="utf-8"><title>Relate Git evidence</title>
<style>body{font:16px system-ui;background:#101d29;color:#e0ecee;margin:3rem}input{padding:1rem;width:80%}pre{white-space:pre-wrap;overflow-wrap:anywhere}h1{color:#5ddac6}</style>
<h1>Relate · Git evidence</h1><p>Native git-to-graph enrichment. Suggestions only; no test omission authority.</p>
<pre id="receipt"></pre><input id="search" placeholder="Search file paths to inspect co-change evidence"><pre id="pairs"></pre>
<script id="data" type="application/json">${payload}</script><script>
const d=JSON.parse(document.getElementById('data').textContent);document.getElementById('receipt').textContent=JSON.stringify(d.receipt,null,2);
function render(){let q=document.getElementById('search').value.toLowerCase();let pairs=d.evidence.co_changes.filter(e=>(e.source+' '+e.target).toLowerCase().includes(q));document.getElementById('pairs').textContent=pairs.length+' matching pairs (first 200 shown)\\n'+JSON.stringify(pairs.slice(0,200).map(e=>({...e,commits:d.evidence.commits.filter(c=>d.evidence.touched.some(t=>t.commit===c.sha&&t.path===e.source)&&d.evidence.touched.some(t=>t.commit===c.sha&&t.path===e.target))})),null,2)}document.getElementById('search').oninput=render;render();</script>`);
    fs.rmSync(checkout, { recursive: true, force: true });
    publish(staging, output, 'git-enrichment');
    return receipt;
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
