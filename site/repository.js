'use strict';

const proof = globalThis.repositoryProof;
const byId = id => document.getElementById(id);
const project = 'https://github.com/relatedb/relate';
const shardTitles = { 'rust-light': 'Rust light', 'rust-storage': 'Rust storage', 'rust-engine': 'Rust engine', python: 'Python' };
const statusNames = { A: 'Added', M: 'Modified', D: 'Deleted' };
const labels = { base: 'Base', head: 'Tested merge' };
const formatNumber = new Intl.NumberFormat('en');

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== null && text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function link(text, href, className) {
  const anchor = node('a', text, className);
  anchor.href = href;
  return anchor;
}

function viewLink(text, view, className) {
  const anchor = link(text, '#' + encodeURIComponent(view), className);
  anchor.dataset.view = view;
  return anchor;
}

function shown(n, singular, plural = singular + 's') {
  return `${formatNumber.format(n)} ${n === 1 ? singular : plural}`;
}

function commit(revision) {
  return revision === 'base' ? proof.base : proof.tested_merge;
}

function source(path, revision) {
  return `${project}/blob/${commit(revision).commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

function shortId(value) {
  return value.slice(0, 9);
}

function metrics(entries) {
  const list = node('dl', null, 'key-metrics');
  for (const [label, value] of entries) {
    const cell = node('div');
    cell.append(node('dt', label), node('dd', formatNumber.format(value)));
    list.append(cell);
  }
  return list;
}

function revisions() {
  const list = node('dl', null, 'repository-revisions');
  for (const revision of ['base', 'head']) {
    const git = commit(revision);
    const cell = node('div');
    const value = node('dd');
    const anchor = link(null, `${project}/commit/${git.commit}`);
    anchor.title = `Commit ${git.commit}, tree ${git.tree}`;
    anchor.append(node('code', shortId(git.commit)), ' ↗');
    value.append(anchor);
    cell.append(node('dt', labels[revision]), value);
    list.append(cell);
  }
  return list;
}

const steps = { impact: 'Diff → test plan', overview: 'Repository', diff: 'Pull request diff', plan: 'Test plan' };

function activateStep(step) {
  for (const name of Object.keys(steps)) {
    const link = byId(`step-${name}`);
    if (name === step) link.setAttribute('aria-current', 'step');
    else link.removeAttribute('aria-current');
  }
}

function prepareView(id, step, title, caption) {
  byId('view-kicker').textContent = steps[step];
  byId('view-title').textContent = title;
  const frame = byId('repository-graph');
  const src = `graphs/repository-graph.html?${new URLSearchParams({ view: id })}`;
  if (frame.getAttribute('src') !== src) frame.src = src;
  frame.title = `Interactive Relate graph. ${title}`;
  byId('open-graph').href = src;
  byId('graph-caption').textContent = caption;
  activateStep(step);
  byId('view-summary').replaceChildren();
  byId('view-details').replaceChildren();
  byId('detail-content').replaceChildren();
}

function summary(title, text) {
  const heading = node('h3', title);
  heading.id = 'inspector-title';
  byId('view-summary').append(heading, node('p', text));
}

function detail(title, text) {
  byId('detail-title').textContent = title;
  byId('detail-description').textContent = text;
  return byId('detail-content');
}

function showQuery(name, explanation) {
  const query = proof.queries?.[name];
  if (!query) return;
  const details = node('details', null, 'sidebar-query');
  const text = node('pre');
  text.append(node('code', query));
  details.append(node('summary', 'View the Cypher query'), node('p', explanation), text);
  byId('view-details').append(details);
}

function card(title) {
  const wrapper = node('section', null, 'repository-box');
  wrapper.append(node('h3', title));
  return wrapper;
}

function labelFor(group) {
  return group.decision === 'run' ? 'Run' : group.decision === 'would_skip' ? 'Could omit' : 'Review';
}

function decisionChip(group) {
  const label = node('span', labelFor(group), 'status-chip');
  label.dataset.decision = group.decision;
  return label;
}

function groupLink(group, current) {
  const item = node('li');
  const anchor = viewLink(null, group.id);
  anchor.append(node('code', group.package), decisionChip(group));
  anchor.dataset.focusWorkspace = 'true';
  if (current === group.id) anchor.setAttribute('aria-current', 'true');
  item.append(anchor);
  return item;
}

function picker(label, input) {
  const wrapper = node('div');
  const caption = node('label', label);
  input.id = `repository-picker-${label.toLowerCase()}`;
  caption.htmlFor = input.id;
  wrapper.append(caption, input);
  return wrapper;
}

function groupRoster(current) {
  const roster = card('Test groups by shard');
  const shards = [...new Set(proof.groups.map(group => group.shard))];
  const select = node('select');
  const filter = node('select');
  const options = { all: 'All decisions', run: 'Run', would_skip: 'Could omit' };
  for (const shard of shards) {
    const groups = proof.groups.filter(group => group.shard === shard);
    const run = groups.filter(group => group.decision === 'run').length;
    const title = shardTitles[shard] ?? shard;
    select.add(new Option(`${title} · ${run} of ${groups.length} to run`, shard));
  }
  select.value = current?.shard ?? (shards.includes('rust-light') ? 'rust-light' : shards[0]);
  for (const [value, label] of Object.entries(options)) filter.add(new Option(label, value));
  const controls = node('div', null, 'repository-picker');
  controls.append(picker('Shard', select), picker('Decision', filter));
  const list = node('ul', null, 'package-grid');
  const empty = node('p', 'No groups match this filter.');
  const update = () => {
    const groups = proof.groups.filter(group => group.shard === select.value &&
      (filter.value === 'all' || group.decision === filter.value));
    list.replaceChildren(...groups.map(group => groupLink(group, current?.id)));
    empty.hidden = groups.length > 0;
  };
  select.addEventListener('change', update);
  filter.addEventListener('change', update);
  update();
  roster.append(controls, list, empty);
  return roster;
}

function inventoryBrowser(files, components) {
  const browser = card('Repository inputs at the tested merge');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Filter by path';
  const type = node('select');
  type.add(new Option('Tracked files', 'files'));
  type.add(new Option('Declared components', 'components'));
  const controls = node('div', null, 'repository-picker');
  controls.append(picker('Browse', type), picker('Search', search));
  const list = node('ul', null, 'repository-list');
  const outcome = node('p', null, 'repository-hint');
  outcome.setAttribute('aria-live', 'polite');
  const update = () => {
    const isFile = type.value === 'files';
    const candidates = isFile ? files : components;
    const matches = candidates.filter(path => path.toLowerCase().includes(search.value.trim().toLowerCase()));
    outcome.textContent = matches.length > 12 ? `Showing the first 12 of ${shown(matches.length, 'match', 'matches')}.` : shown(matches.length, 'match', 'matches') + '.';
    list.replaceChildren(...matches.slice(0, 12).map(path => {
      const item = node('li');
      item.append(isFile ? link(path, source(path, 'head')) : node('code', path));
      return item;
    }));
  };
  search.addEventListener('input', update);
  type.addEventListener('change', update);
  update();
  browser.append(controls, outcome, list);
  return browser;
}

function overview() {
  const head = proof.counts.revisions.head;
  prepareView('overview', 'overview', 'The graph behind the plan',
    `Relate’s official viewer shows all ${shown(head.packages ?? Object.keys(proof.package_roots).length, 'workspace package')} and their direct dependencies. Browse tracked files and test groups below.`);
  summary('Repository inventory', 'CoRelate stores the tracked files, reviewed dependency components, and CI test groups for the base and tested merge. Relate queries those relationships for each decision.');
  byId('view-summary').append(metrics([
    ['Tracked files at merge', head.files], ['Components at merge', head.components], ['Test groups', head.tasks], ['Relationships across revisions', proof.counts.edges],
  ]));
  byId('view-details').append(revisions(), viewLink('Follow the PR diff →', 'diff'));
  showQuery('modules', 'This query reads declared workspace dependencies at the tested merge. The Relate graph also stores the base revision.');
  const content = detail('Explore the repository', 'Browse the modeled test groups or use the saved Relate store to query the full inventory.');
  const inventory = proof.inventory?.head;
  if (Array.isArray(inventory?.files) && Array.isArray(inventory?.components)) {
    content.append(inventoryBrowser(inventory.files, inventory.components));
  }
  content.append(groupRoster());
}

function changeList(active) {
  const box = card('Files changed in the tested merge');
  const list = node('ul', null, 'repository-list');
  for (const change of proof.changes) {
    const row = node('li');
    const status = String(change.status).toUpperCase().slice(0, 1);
    const knownStatus = statusNames[status] ?? change.status;
    const badge = node('span', status, 'status-mark');
    badge.dataset.status = status;
    badge.title = knownStatus;
    badge.setAttribute('aria-label', knownStatus);
    const view = viewLink(change.path, `change:${change.path}`);
    view.dataset.focusWorkspace = 'true';
    if (active?.path === change.path) view.setAttribute('aria-current', 'true');
    row.append(badge, view, link('Source ↗', source(change.path, status === 'D' ? 'base' : 'head')));
    list.append(row);
  }
  box.append(list);
  return box;
}

function diff(change) {
  const id = change ? `change:${change.path}` : 'diff';
  prepareView(id, 'diff', change ? change.path.split('/').at(-1) : 'The exact pull request diff',
    'Changed files are Git-backed inputs. Connected components give Relate a starting point for the test-impact query.');
  const count = proof.changes.length;
  summary(change ? 'Changed input' : shown(count, 'changed file'), change ? change.path :
    'CoRelate compares GitHub’s tested merge tree with its first parent, then follows dependency edges from changed files to test groups.');
  if (change) {
    const baseMatches = proof.groups.filter(group => group.base.changed_paths.includes(change.path));
    const mergeMatches = proof.groups.filter(group => group.head.changed_paths.includes(change.path));
    byId('view-summary').append(metrics([['Groups reached at base', baseMatches.length], ['Groups reached at merge', mergeMatches.length]]));
    const first = mergeMatches[0] ?? baseMatches[0];
    if (first) byId('view-details').append(viewLink('Follow a matching test group →', first.id));
    byId('view-details').append(node('p'), viewLink('Show all changed files', 'changes'));
  } else {
    byId('view-details').append(revisions(), viewLink('Inspect the light shard selection →', defaultGroup().id));
  }
  showQuery('diff', 'The pinned Git diff supplies the changed paths. This query finds their owning components in Relate.');
  detail('Inspect the diff', 'Choose a changed file to see its immediate graph relationships.').append(changeList(change));
}

function revisionVerdicts(group, showing) {
  const list = node('ul', null, 'revision-verdicts');
  for (const revision of ['head', 'base']) {
    const { changed_paths: changed, inputs } = group[revision];
    const row = node('li');
    const link = viewLink(labels[revision], group.id + (revision === 'base' ? '@base' : ''));
    if (showing === revision) link.setAttribute('aria-current', 'true');
    const title = node('strong');
    title.append(link);
    row.append(title, node('span', `${shown(changed.length, 'changed file')} reached across ${shown(inputs, 'input file')}`));
    list.append(row);
  }
  return list;
}

function witnessCard(group, revision) {
  const title = `${labels[revision]} evidence`;
  const box = card(title);
  const paths = proof.witnesses?.[group.id]?.[revision]?.paths ?? [];
  if (!paths.length) {
    box.append(node('p', `The group’s ${shown(group[revision].inputs, 'reachable input file')} contain no changed file from this PR.`));
    return box;
  }
  box.append(node('p', `Select a changed file to expand its dependency path.`));
  paths.forEach(({ changed, edges }, index) => {
    const details = node('details');
    details.open = index === 0;
    details.append(node('summary', changed));
    const list = node('ol', null, 'repository-paths');
    for (const { source: from, target } of edges) {
      const item = node('li');
      const to = target.kind === 'file' ? link(target.name, source(target.name, revision)) : node('code', target.name);
      const step = node('span');
      step.append(node('code', from.name), ' depends on ', to);
      item.append(step);
      list.append(item);
    }
    details.append(list);
    box.append(details);
  });
  return box;
}

function testTargetCard(group) {
  const targets = group.cargo_targets;
  const box = card('CI execution');
  box.append(node('p', group.shard === 'python' ? 'The plan treats Python as a single execution group.' :
    'The pilot proposes a Nextest filter where a shard can narrow. The original Cargo package flags and separate doctest command stay in the plan.'));
  if (targets?.length) {
    const details = node('details');
    details.append(node('summary', shown(targets.length, 'declared Cargo test target')));
    const list = node('ul', null, 'repository-list');
    for (const target of targets) {
      const item = node('li');
      const kind = Array.isArray(target.kind) ? ` · ${target.kind.join(', ')}` : '';
      item.append(node('code', target.name + kind), link(target.path, source(target.path, 'head')));
      list.append(item);
    }
    details.append(list);
    box.append(details);
  }
  const examples = group.source_examples ?? (proof.source_example?.package === group.package ? [proof.source_example] : []);
  if (examples.length) {
    const details = node('details');
    details.open = examples.length < 4;
    details.append(node('summary', shown(examples.length, 'test example') + ' verified in source'));
    const list = node('ul', null, 'repository-list');
    for (const example of examples) {
      const item = node('li');
      item.append(link(example.test, source(example.path, 'head') + '#L' + example.line));
      list.append(item);
    }
    details.append(list);
    box.append(details);
  }
  if (group.command) {
    const details = node('details');
    details.append(node('summary', 'Recorded CI job command'));
    const command = node('pre');
    command.append(node('code', group.command));
    details.append(command);
    box.append(details);
  }
  if (group.shard === proof.stage?.name && proof.stage.proposed_nextest) {
    const details = node('details');
    details.append(node('summary', 'Proposed Nextest command for this shard'));
    const command = node('pre');
    command.append(node('code', proof.stage.proposed_nextest));
    details.append(command);
    box.append(details);
  }
  return box;
}

function planView(group, revision) {
  const id = group.id + (revision === 'base' ? '@base' : '');
  prepareView(id, 'plan', group.package, `${labels[revision]} graph excerpt. The decision uses the dependency checks on both Git revisions.`);
  const heading = node('h3', `${shardTitles[group.shard] ?? group.shard} test group`);
  heading.id = 'inspector-title';
  const line = node('div', null, 'decision-headline');
  line.append(heading, decisionChip(group));
  const reachesChange = group.base.changed_paths.length > 0 || group.head.changed_paths.length > 0;
  const reason = group.decision === 'would_skip' ? 'Relate found zero changed files reachable from this group on either revision.' : reachesChange ?
    'Relate found a declared input path from this test group to the PR diff.' : 'The reviewed policy retains this group.';
  byId('view-summary').append(line, node('p', reason));
  const impactView = '#impact?' + new URLSearchParams({ group: group.id });
  byId('view-details').append(revisionVerdicts(group, revision), link('See this group beside the diff', impactView));
  showQuery('reverse_dependencies', 'CoRelate starts with each changed file and repeats this lookup for its reachable dependents on both revisions.');
  const content = detail('Check the decision', 'Compare both revisions, then select another test group to see its evidence.');
  const evidence = node('div', null, 'repository-split');
  evidence.append(witnessCard(group, 'head'), witnessCard(group, 'base'));
  content.append(evidence, testTargetCard(group), groupRoster(group));
}

function defaultGroup() {
  return proof.groups.find(group => group.id === 'rust-light--relate-executor') ?? proof.groups[0];
}

function currentView() {
  try { return decodeURIComponent(location.hash.slice(1)); }
  catch { return ''; }
}

const impact = proof ? createRepositoryImpact(proof) : null;

function route() {
  const id = currentView();
  const impactView = !id || id === 'diff' || id === 'impact' || id.startsWith('impact?');
  byId('impact-board').hidden = !impactView;
  byId('workspace').hidden = impactView;
  byId('explore-detail').hidden = impactView;
  if (impactView) {
    activateStep('impact');
    const hash = location.hash.slice(1);
    const parameters = hash.startsWith('impact?') ? hash.slice(7) : id.slice(7);
    return impact.show(new URLSearchParams(parameters));
  }
  if (id === 'changes') return diff();
  if (id.startsWith('change:')) {
    const changed = proof.changes.find(change => change.path === id.slice('change:'.length));
    return diff(changed);
  }
  const group = proof.groups.find(candidate => candidate.id === id.replace(/@base$/, ''));
  if (group) return planView(group, id.endsWith('@base') ? 'base' : 'head');
  overview();
}

if (proof) {
  const light = proof.groups.filter(group => group.shard === 'rust-light');
  if (light.length) {
    byId('light-selected').textContent = light.filter(group => group.decision === 'run').length;
    byId('light-total').textContent = light.length;
  }
  const artifacts = byId('repository-artifacts');
  artifacts.append(link('Cypher queries', 'evidence/repository-1151.cypher'),
    link('Download Relate store', 'evidence/repository-1151.rl'));
  window.addEventListener('hashchange', route);
  document.addEventListener('click', event => {
    const anchor = event.target.closest('a[data-focus-workspace]');
    if (anchor && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      byId('workspace').scrollIntoView();
    }
  });
  route();
} else {
  const error = byId('repository-error');
  error.textContent = 'The repository evidence is unavailable in this copy of the demo.';
  error.hidden = false;
  byId('explore-detail').hidden = true;
}
