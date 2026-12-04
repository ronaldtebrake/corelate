'use strict';

function createRepositoryImpact(proof) {
  const files = byId('impact-files');
  const groups = byId('impact-groups');
  const shard = byId('impact-shard');
  const board = byId('impact-board');
  const status = byId('impact-status');
  const graph = byId('impact-graph');
  const caption = byId('impact-graph-caption');
  const omissionsToggle = byId('impact-omissions-toggle');
  const omissionSelect = byId('impact-omission-select');
  const omissionEvidence = proof.omission_evidence ?? {};
  const defaultFile = proof.changes.find(change => change.path.endsWith('/degree_count.rs')) ?? proof.changes[0];
  const defaultTask = proof.groups.find(task => task.id === 'rust-light--relate-executor') ?? proof.groups[0];
  let file = defaultFile;
  let task = defaultTask;
  let filter = task.decision;
  let graphScope = 'diff';
  let showOmissions = false;
  let omissionId = '';

  function button(label, value, attribute) {
    const option = node('button');
    option.type = 'button';
    option.setAttribute(attribute, value);
    option.setAttribute('aria-pressed', 'false');
    option.append(node('code', label));
    return option;
  }

  function basename(path) { return path.split('/').at(-1); }

  for (const change of proof.changes) {
    const label = String(change.status).toUpperCase().slice(0, 1);
    const option = button(basename(change.path), change.path, 'data-impact-file');
    const mark = node('span', label, 'status-mark');
    mark.dataset.status = label;
    mark.title = statusNames[label] ?? change.status;
    mark.setAttribute('aria-hidden', 'true');
    option.prepend(mark);
    option.title = change.path;
    option.setAttribute('aria-label', `${statusNames[label] ?? change.status} ${basename(change.path)}`);
    const item = node('li');
    item.append(option);
    files.append(item);
  }
  for (const id of new Set(proof.groups.map(group => group.shard))) {
    shard.add(new Option(shardTitles[id] ?? id, id));
  }
  byId('impact-change-count').textContent = shown(proof.changes.length, 'changed file');
  byId('impact-query-text').textContent = proof.queries.reverse_dependencies;

  function selectionInThisShard() {
    return proof.groups.filter(group => group.shard === task.shard);
  }

  function reached(group, revision) {
    return group[revision].changed_paths.includes(file.path);
  }

  function fileMatchCount() {
    return selectionInThisShard().filter(group => reached(group, 'base') || reached(group, 'head')).length;
  }

  function showPathLabels(witness, wholeShard) {
    const labels = byId('impact-readable-path');
    labels.replaceChildren();
    labels.hidden = !witness;
    if (!witness) return;
    const steps = witness.edges.toReversed();
    const facts = [steps[0].target, ...steps.map(step => step.source)];
    labels.append(node('strong', wholeShard ? 'Highlighted path' : 'Dependency path'));
    for (const [index, fact] of facts.entries()) {
      if (index) {
        const arrow = node('span', '←');
        arrow.setAttribute('aria-hidden', 'true');
        labels.append(arrow);
      }
      const readable = fact.kind === 'file' ? basename(fact.name) : fact.kind === 'task' ? task.package : fact.name;
      const name = node('code', readable);
      name.title = fact.name;
      name.dataset.kind = fact.kind;
      labels.append(name);
    }
  }

  function drawPackageNames(list, packages) {
    list.replaceChildren(...packages.map(group => {
      const item = node('li');
      item.append(node('code', group.package));
      return item;
    }));
  }

  function drawOmissionExample(example, group) {
    const baseChanged = group.base.changed_paths.length;
    const mergeChanged = group.head.changed_paths.length;
    byId('impact-omission-overlap').replaceChildren(node('strong', group.package),
      ` reached ${baseChanged} of ${proof.changes.length} changed files on the base and ${mergeChanged} of ${proof.changes.length} on the tested merge. Relate checked ${group.base.inputs} and ${group.head.inputs} recorded file inputs, respectively.`);
    const packages = example.direct_packages.flatMap((name, index) => index ? [', ', node('code', name)] : [node('code', name)]);
    byId('impact-omission-path').replaceChildren(...(packages.length
      ? ['Direct workspace dependencies for the tested merge include ', ...packages, '. Follow the highlighted arrows below to see where they lead.']
      : ['This package has no recorded direct workspace dependencies at the tested merge. The highlighted branch shows its own file inputs.']));
    const files = example.files.flatMap((path, index) => {
      const file = link(path, source(path, 'head'));
      return index ? [', ', file] : [file];
    });
    const fileLine = byId('impact-omission-files');
    fileLine.hidden = !files.length;
    fileLine.replaceChildren('Unchanged file examples shown below include ', ...files, '.');
  }

  function chooseOmission(id) {
    if (graphScope !== 'diff' || !showOmissions || id === omissionId || !Object.hasOwn(omissionEvidence, id)) return;
    if (!selectionInThisShard().some(group => group.id === id && group.decision === 'would_skip')) return;
    omissionId = id;
    showGraph();
    rememberSelection();
  }

  function showGraph() {
    const atMerge = reached(task, 'head');
    const atBase = reached(task, 'base');
    const wholeDiff = graphScope === 'diff';
    const wholeShard = graphScope === 'shard';
    const roster = selectionInThisShard();
    const omissions = roster.filter(group => group.decision === 'would_skip');
    if (!omissions.length) showOmissions = false;
    const showingOmissions = wholeDiff && showOmissions;
    const examples = showingOmissions ? omissions.filter(group => Object.hasOwn(omissionEvidence, group.id)) : [];
    const featuredOmission = examples.find(group => group.id === omissionId)
      ?? examples.find(group => group.id === proof.omission_example?.task_id)
      ?? examples[0];
    if (featuredOmission) omissionId = featuredOmission.id;
    const view = wholeDiff ? `${showingOmissions ? 'decision-omissions' : 'decision-diff'}:${task.shard}${featuredOmission ? `:${featuredOmission.id}` : ''}`
      : wholeShard ? `decision-shard:${task.shard}:${file.path}` : `decision:${task.id}:${file.path}`;
    const params = new URLSearchParams({ view });
    if (wholeShard && atMerge) params.set('focus', task.id);
    const url = `graphs/repository-graph.html?${params}`;
    if (graph.getAttribute('src') !== url) graph.src = url;
    board.dataset.graphScope = graphScope;
    board.dataset.showOmissions = String(showingOmissions);
    board.dataset.showOmissionExample = String(Boolean(featuredOmission));
    graph.dataset.scope = graphScope;
    omissionsToggle.textContent = `Omissions (${omissions.length})`;
    omissionsToggle.hidden = !wholeDiff || !omissions.length;
    omissionsToggle.setAttribute('aria-pressed', String(showingOmissions));
    byId('impact-omission-key').hidden = !showingOmissions;
    byId('impact-unchanged-key').hidden = !featuredOmission;
    byId('impact-omission-reason').hidden = !showingOmissions;
    byId('impact-omission-list').hidden = !showingOmissions;
    byId('impact-omission-example').hidden = !featuredOmission;
    byId('impact-omission-overlap').hidden = !featuredOmission;
    byId('impact-omission-picker').hidden = !featuredOmission;
    if (featuredOmission) {
      if (omissionSelect.dataset.shard !== task.shard) {
        omissionSelect.replaceChildren(...examples.map(group => new Option(group.package, group.id)));
        omissionSelect.dataset.shard = task.shard;
      }
      omissionSelect.value = featuredOmission.id;
    }
    byId('impact-graph-link').href = url;
    const detail = byId('impact-detail');
    const inspected = showingOmissions ? featuredOmission || omissions[0] : task;
    detail.href = '#' + encodeURIComponent(inspected.id);
    detail.textContent = showingOmissions ? `Inspect ${inspected.package} on both revisions ↗` : 'Inspect both revisions ↗';
    for (const control of document.querySelectorAll('[data-impact-scope]')) {
      control.setAttribute('aria-pressed', String(control.dataset.impactScope === graphScope));
    }
    const subject = wholeDiff || wholeShard ? shardTitles[task.shard] ?? task.shard : task.package;
    if (wholeDiff) {
      const selected = roster.filter(group => group.decision === 'run');
      graph.title = showingOmissions ? `Official Relate graph for the whole PR diff and ${subject} run and omission decisions`
        : `Official Relate graph for the whole PR diff and ${subject} test packages`;
      showPathLabels(null, false);
      status.dataset.state = 'whole-diff';
      status.textContent = `${shown(proof.changes.length, 'changed file')} · Run ${selected.length} · Could omit ${omissions.length}`;
      drawPackageNames(byId('impact-package-names'), selected);
      if (showingOmissions) drawPackageNames(byId('impact-omission-names'), omissions);
      if (featuredOmission) drawOmissionExample(omissionEvidence[featuredOmission.id], featuredOmission);
      caption.textContent = featuredOmission
        ? 'Click a purple package to change the highlighted branch. Relate checks the full recorded input set. The canvas labels a few unchanged files from the tested merge.'
        : showingOmissions
          ? 'Select a purple package, then open Graph details at the top right to see its input and changed-file counts on both revisions.'
          : 'Follow arrows from a test package toward its inputs. Switch to Selected test or Paths by file to inspect an individual decision.';
      return;
    }
    graph.title = `Official Relate graph for ${basename(file.path)} and ${subject}`;
    const revision = atMerge ? 'head' : atBase && !wholeShard ? 'base' : null;
    const witness = revision && proof.witnesses[task.id][revision].paths.find(path => path.changed === file.path);
    showPathLabels(witness, wholeShard);

    if (wholeShard) {
      const count = selectionInThisShard().filter(group => reached(group, 'head')).length;
      status.dataset.state = count ? 'reachable' : 'no-path';
      status.textContent = `${basename(file.path)} reaches ${shown(count, 'test group')} · ${subject}`;
      caption.textContent = count
        ? 'Select a reached test on the right to highlight its path. All run and omit decisions are in the test plan.'
        : 'No test group in this shard reaches this file on the tested merge. The test plan still reflects the whole PR.';
      return;
    }
    status.dataset.state = atMerge || atBase ? 'reachable' : 'no-path';
    if (atMerge || atBase) {
      const state = atMerge && atBase ? 'Path on both revisions' : atMerge ? 'Path on tested merge' : 'Path on base';
      status.textContent = `${state} · ${task.package}`;
      caption.textContent = `Showing the ${atMerge ? 'tested merge' : 'base'}. Follow incoming arrows from the changed file to the test group.`;
    } else {
      status.textContent = `No path from ${basename(file.path)} to ${task.package}`;
      const others = new Set([...task.base.changed_paths, ...task.head.changed_paths]).size;
      const verb = others === 1 ? 'reaches' : 'reach';
      caption.textContent = task.decision === 'would_skip'
        ? 'The group reaches zero changed files on either revision. The whole-PR plan proposes omitting it.'
        : others ? `${shown(others, 'other changed file')} ${verb} this group, so it stays in the whole-PR plan.`
          : 'The reviewed policy retains this group for this pull request.';
    }
  }

  function updateSelection() {
    shard.value = task.shard;
    for (const option of files.querySelectorAll('button')) {
      option.setAttribute('aria-pressed', String(option.dataset.impactFile === file.path));
    }
    for (const option of groups.querySelectorAll('button')) {
      const group = proof.groups.find(candidate => candidate.id === option.dataset.impactGroup);
      const badge = option.querySelector('.impact-hit');
      badge.hidden = !(reached(group, 'head') || reached(group, 'base'));
      option.setAttribute('aria-pressed', String(group.id === task.id));
    }
    byId('impact-file-matches').textContent = `Selected file reaches ${shown(fileMatchCount(), 'package in this shard', 'packages in this shard')}.`;
    const fileScope = file.status === 'added' ? 'Added at merge' : file.status === 'deleted' ? 'Removed at merge' : 'Modified';
    byId('impact-file-note').replaceChildren(`${fileScope} · `,
      link('View source ↗', source(file.path, file.status === 'deleted' ? 'base' : 'head')));
    const command = byId('impact-command');
    command.hidden = proof.stage.name !== task.shard || !proof.stage.proposed_nextest;
    byId('impact-command-text').textContent = proof.stage.proposed_nextest ?? '';
    showGraph();
  }

  function drawGroups() {
    const roster = selectionInThisShard();
    for (const [decision, label, id] of [['run', 'Run', 'impact-run'], ['would_skip', 'Could omit', 'impact-omit']]) {
      const count = roster.filter(group => group.decision === decision).length;
      const control = byId(id);
      control.textContent = `${label} ${count}`;
      control.disabled = !count;
      control.setAttribute('aria-pressed', String(filter === decision));
    }
    const options = roster.filter(group => group.decision === filter).map(group => {
      const option = button(group.package, group.id, 'data-impact-group');
      option.append(node('span', 'Reached by file', 'impact-hit'));
      const item = node('li');
      item.append(option);
      return item;
    });
    groups.replaceChildren(...options);
    groups.scrollTop = 0;
  }

  function rememberSelection() {
    const params = new URLSearchParams({ file: file.path, group: task.id });
    if (graphScope !== 'diff') params.set('scope', graphScope);
    if (graphScope === 'diff' && showOmissions) {
      params.set('omissions', '1');
      if (omissionId) params.set('omission', omissionId);
    }
    history.replaceState(null, '', '#impact?' + params);
  }

  files.addEventListener('click', event => {
    const selected = event.target.closest('[data-impact-file]');
    if (!selected) return;
    file = proof.changes.find(change => change.path === selected.dataset.impactFile);
    updateSelection();
    rememberSelection();
  });
  groups.addEventListener('click', event => {
    const selected = event.target.closest('[data-impact-group]');
    if (!selected) return;
    task = proof.groups.find(group => group.id === selected.dataset.impactGroup);
    if (!reached(task, 'head')) graphScope = 'test';
    updateSelection();
    rememberSelection();
  });
  shard.addEventListener('change', () => {
    const candidates = proof.groups.filter(group => group.shard === shard.value);
    task = candidates.find(group => group.decision === 'run') ?? candidates[0];
    filter = task.decision;
    drawGroups();
    updateSelection();
    rememberSelection();
  });
  for (const control of document.querySelectorAll('[data-impact-scope]')) {
    control.addEventListener('click', () => {
      graphScope = control.dataset.impactScope;
      showGraph();
      rememberSelection();
    });
  }
  omissionsToggle.addEventListener('click', () => {
    showOmissions = !showOmissions;
    showGraph();
    rememberSelection();
  });
  omissionSelect.addEventListener('change', () => chooseOmission(omissionSelect.value));
  window.addEventListener('message', event => {
    const graphOrigin = location.protocol === 'file:' ? 'null' : location.origin;
    if (event.source !== graph.contentWindow || event.origin !== graphOrigin) return;
    if (event.data?.type === 'corelate:omission-select' && typeof event.data.taskId === 'string') chooseOmission(event.data.taskId);
  });
  for (const control of document.querySelectorAll('[data-impact-filter]')) {
    control.addEventListener('click', () => {
      filter = control.dataset.impactFilter;
      const candidates = selectionInThisShard().filter(group => group.decision === filter);
      if (task.decision !== filter) task = candidates.find(group => group.package === 'relate-markdown') ?? candidates[0];
      graphScope = 'test';
      drawGroups();
      updateSelection();
      rememberSelection();
    });
  }

  return {
    show(params) {
      file = proof.changes.find(change => change.path === params.get('file')) ?? defaultFile;
      task = proof.groups.find(group => group.id === params.get('group')) ?? defaultTask;
      filter = task.decision;
      const scope = params.get('scope');
      graphScope = scope === 'shard' || scope === 'test' ? scope : 'diff';
      showOmissions = graphScope === 'diff' && params.get('omissions') === '1';
      omissionId = params.get('omission') ?? '';
      drawGroups();
      updateSelection();
    },
  };
}
