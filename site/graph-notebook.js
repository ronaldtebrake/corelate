(() => {
  const byId = id => document.getElementById(id);
  const saved = window.drupalEditorReplay;
  const captions = document.querySelector('#judge-video track');
  captions.src = location.protocol === 'file:' && window.drupalEditorCaptions
    ? URL.createObjectURL(new Blob([window.drupalEditorCaptions], { type: 'text/vtt' }))
    : captions.dataset.src;
  const run = byId('run-query');
  const status = byId('query-status');
  const path = byId('graph-path');
  const stages = [...document.querySelectorAll('[data-stage]')];
  let proof = saved;
  let live = false;
  let busy = false;

  function element(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function expand(button, open) {
    byId(button.getAttribute('aria-controls')).hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (button.id === 'view-plan') {
      button.textContent = open ? 'Hide comparison' : 'Compare all 8 tests';
    }
  }

  for (const button of document.querySelectorAll('button[aria-controls]')) {
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') === 'false';
      expand(button, open);
      if (open) byId(button.getAttribute('aria-controls')).scrollIntoView({ block: 'nearest' });
    });
  }

  const copy = byId('copy-run-commands');
  if (navigator.clipboard) {
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(byId('run-commands').textContent);
        byId('copy-status').textContent = 'Commands copied.';
      } catch {
        byId('copy-status').textContent = 'Select the commands to copy them manually.';
      }
    });
  }

  if (!saved) {
    status.textContent = 'The saved replay is missing. Restore the demo files and reload.';
    byId('selection-count').textContent = 'Run the full suite';
    byId('comparison').textContent = 'CoRelate needs a complete baseline to select tests.';
    for (const control of document.querySelectorAll('#notebook button')) control.disabled = true;
    return;
  }

  function showQuery(data) {
    byId('filename').textContent = data.diff.path.split('/').pop();
    byId('line-number').textContent = data.diff.line;
    const removal = data.diff.patch.split('\n').find(line => line.startsWith('-') && line.includes('unset('));
    byId('removed').textContent = '− ' + removal.slice(1).trim();

    // Wrap at pattern boundaries without changing the query that ran.
    const formatted = data.query.trim().replace(')-[:OBSERVED_METHOD]', ')\n  -[:OBSERVED_METHOD]')
      .replace('-(change:', '-\n    (change:').replace('spec, change.', 'spec,\n  change.');
    const tokens = formatted.split(/\b(MATCH|RETURN DISTINCT|ORDER BY|AS)\b/);
    const code = byId('selection-query');
    code.replaceChildren();
    let target = code;
    for (const token of tokens) {
      if (token === 'RETURN DISTINCT') {
        target = element('span', undefined, 'projection');
        code.append(target);
      }
      const keyword = /^(MATCH|RETURN DISTINCT|ORDER BY|AS)$/.test(token);
      target.append(keyword ? element('span', token, 'keyword') : document.createTextNode(token));
    }
    byId('full-query').textContent = data.query.trim();
    byId('selection-parameters').textContent = JSON.stringify(data.parameters, null, 2);
    byId('selection-rows').textContent = JSON.stringify(data.rows, null, 2);
    byId('results-heading').textContent = 'Returned rows (' + data.rows.length + ')';
  }

  function showTrace(data) {
    const test = data.cases.find(item => item.id === data.graph.parameters.case).selector;
    const { request, diff, baseline } = data;
    const facts = [
      ['Playwright', test.file + ':' + test.line + ' · ' + test.titlePath.at(-1)],
      ['Request', request.httpMethod + ' ' + request.path + ' · HTTP ' + request.status],
      ['PHP method', diff.method + '()'],
      ['Observed lines in file', [...request.lines].sort((a,b) => a - b).join(', ')],
      ['Base archive', baseline.artifact + ' · ' + baseline.commit.slice(0, 8)],
    ];
    byId('trace-facts').replaceChildren(...facts.flatMap(([label, value]) => [
      element('dt', label), element('dd', value),
    ]));
    byId('trace-query').textContent = data.graph.query + '\n\n' + JSON.stringify(data.graph.parameters, null, 2);
  }

  function drawEdges() {
    if (!path.clientWidth) return;
    const centers = new Map([...path.querySelectorAll('button')].map(node => [
      node.dataset.id, { x: node.offsetLeft, y: node.offsetTop, radius: node.offsetWidth / 2 },
    ]));
    for (const edge of path.querySelectorAll('.edge')) {
      const from = centers.get(edge.dataset.from);
      const to = centers.get(edge.dataset.to);
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const length = Math.hypot(to.x - from.x, to.y - from.y) - from.radius - to.radius;
      edge.style.left = from.x + Math.cos(angle) * from.radius + 'px';
      edge.style.top = from.y + Math.sin(angle) * from.radius + 'px';
      edge.style.width = length + 'px';
      edge.style.transform = 'rotate(' + angle + 'rad)';
      edge.firstChild.style.transform = 'translate(-50%, -50%) rotate(' + -angle + 'rad)';
    }
  }

  // The graph uses short captions. The test inspector preserves the full Playwright titles.
  const testCaptions = {
    94: 'Hover and click', 166: 'Link field help', 196: 'Empty heading',
    322: 'Iframe styles', 347: 'Autocomplete',
  };

  function graphNode(node, data) {
    const { label } = node;
    const test = node.selector || data.cases.find(item => item.id === data.graph.parameters.case).selector;
    const meta = {
      RuntimeTest: ['Link test', test.file + ':' + test.line],
      SelectedTest: [':' + test.line, test.titlePath.at(-1) + ' · ' + test.file + ':' + test.line],
      CoverageRequest: ['Form ' + data.request.httpMethod, data.request.httpMethod + ' ' + data.request.path],
      RuntimeMethod: ['Link widget method', data.diff.method.split('::').pop() + '()'],
      ChangedMethod: ['PR diff', data.diff.path.split('/').pop() + ':' + data.diff.line],
    };
    const [name, detail] = meta[label];
    const button = element('button', name, 'node ' + label);
    button.type = 'button';
    button.dataset.id = node.id;
    if (node.selector) {
      button.style.top = node.top;
      button.title = detail;
      button.append(element('span', testCaptions[test.line] || test.titlePath.at(-1), 'test-caption'));
      if (data.failedIds.includes(node.id)) button.classList.add('caught');
    }
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', name + ' · ' + detail);
    button.addEventListener('click', () => {
      for (const other of path.querySelectorAll('button')) {
        other.setAttribute('aria-pressed', String(other === button));
      }
      byId('node-info').textContent = detail;
    });
    return button;
  }

  // The trace query returns a path for one test. Each selection row gives
  // a direct OBSERVED_METHOD relationship to that same method.
  function selectionGraph(data) {
    const { nodes, edges } = data.graph;
    const change = edges.find(edge => edge.type === 'CHANGES_METHOD');
    const matches = data.rows.map(row => data.cases.find(test => test.id === row.id))
      .sort((a, b) => a.selector.line - b.selector.line);
    const tests = matches.map(({ id, selector }, index) => ({
      id, selector, label: 'SelectedTest', top: (index + .5) * 100 / matches.length + '%',
    }));
    return {
      nodes: [...nodes.filter(node => [change.from, change.to].includes(node.id)), ...tests],
      edges: [change, ...tests.map(test => ({ from: test.id, to: change.to, type: 'OBSERVED_METHOD' }))],
    };
  }

  function showGraph(stage) {
    const baseline = stage === 'baseline';
    const tests = stage === 'tests';
    const { graph, diff, baseline: archive } = proof;
    const view = tests ? selectionGraph(proof) : graph;
    const nodes = view.nodes.filter(node => !baseline || node.label !== 'ChangedMethod');
    const edges = view.edges.filter(edge => !baseline || edge.type !== 'CHANGES_METHOD');
    const terms = { PRODUCED_COVERAGE: 'sent', OBSERVED_LINES: 'reached', CHANGES_METHOD: 'edits', OBSERVED_METHOD: '' };
    path.dataset.stage = stage;
    path.setAttribute('aria-label', tests ? 'Playwright tests that reached the changed method' : 'Link-field test trace');
    path.replaceChildren();
    for (const { from, to, type } of edges) {
      const line = element('span', undefined, 'edge');
      line.dataset.from = from;
      line.dataset.to = to;
      line.title = type;
      line.append(element('span', terms[type]));
      path.append(line);
    }
    path.append(...nodes.map(node => graphNode(node, proof)));
    for (const button of stages) button.setAttribute('aria-pressed', String(button.dataset.stage === stage));
    const focus = proof.cases.find(test => test.id === graph.parameters.case).selector;
    const note = byId('graph-note');
    const info = byId('node-info');
    byId('inspect-trace').hidden = tests;
    if (baseline) {
      info.textContent = archive.artifact + ' · ' + archive.commit.slice(0, 8);
      note.textContent = 'Playwright opened the link field. CoRelate stored the request and the PHP method it reached in the base revision’s RelateDB graph.';
    } else if (tests) {
      info.textContent = focus.file + ':' + focus.line + ' · failed in both runs';
      note.textContent = 'Five Playwright tests reached this method, including the failing link-field test. Three others reached only the file.';
    } else {
      info.textContent = focus.file + ':' + focus.line;
      note.textContent = 'PR #2 queries a copy of the saved graph. It selects this test because its request reached the method at line ' + diff.line + '.';
    }
    drawEdges();
  }

  function showPlan(data, full = false) {
    const selected = new Set(full ? [] : data.selectedIds);
    const { runs } = data.comparison;
    const resultLabel = { passed: 'Passed', failed: 'Failed' };
    const rows = [...data.cases].sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)));
    byId('test-results').replaceChildren(...rows.map(test => {
      const row = element('li', undefined, 'plan-row');
      const matched = selected.has(test.id);
      const title = element('span', test.selector.titlePath.at(-1));
      title.append(element('code', test.selector.file + ':' + test.selector.line));
      const decision = full ? 'Run all' : matched ? 'Run' : 'Skip';
      const selectedResult = full || !matched ? '—' : resultLabel[runs.selected.statuses[test.id]];
      const fullResult = resultLabel[runs.full.statuses[test.id]];
      row.append(title, element('span', decision), element('span', selectedResult), element('span', fullResult));
      row.classList.toggle('failed', runs.full.statuses[test.id] === 'failed');
      for (const [index, label] of ['CI decision', 'Selected run', 'Full run'].entries()) {
        row.children[index + 1].dataset.label = label;
      }
      return row;
    }));
    byId('fallback-note').hidden = full;
    byId('plan-reason').textContent = full
      ? 'The baseline could not be verified. CI must run the full suite. The final column shows the recorded rollback.'
      : 'Five tests reached the changed method. The other three only reached the same file. GitHub Actions ran both sets on the same PR merge. Times exclude setup and planning.';
  }

  function showResult(data, stage) {
    proof = data;
    byId('graph-view').hidden = false;
    for (const button of stages) button.disabled = false;
    byId('selection-count').textContent = data.selectedIds.length + ' of ' + data.cases.length + ' Playwright tests selected';
    const { selected, full } = data.comparison.runs;
    const duration = run => (run.durationMs / 1000).toFixed(1) + ' s';
    byId('comparison').replaceChildren(element('strong', 'Both runs caught the link-field bug. '),
      'Playwright · ' + data.selectedIds.length + ' tests in ' + duration(selected)
      + ' vs. ' + data.cases.length + ' in ' + duration(full));
    showQuery(data);
    showTrace(data);
    showGraph(stage);
    showPlan(data);
  }

  function showFallback() {
    status.textContent = 'Live result unverified';
    byId('selection-count').textContent = 'Run all ' + saved.cases.length + ' tests';
    byId('comparison').textContent = 'CI needs a verified baseline to skip tests. Run the full suite.';
    byId('graph-view').hidden = true;
    byId('graph-note').textContent = 'CoRelate could not verify the saved coverage for this change. Check the baseline and retry the query.';
    byId('inspect-trace').hidden = true;
    byId('selection-rows').textContent = 'No verified result.';
    byId('results-heading').textContent = 'Full run required';
    for (const button of stages) button.disabled = true;
    expand(byId('inspect-trace'), false);
    showPlan(saved, true);
    expand(byId('view-plan'), true);
  }

  async function getJson(url, timeout) {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error('Local query unavailable');
    return response.json();
  }

  function setRunButton() {
    run.disabled = busy;
    run.querySelector('span').textContent = busy ? 'Querying RelateDB…' : live ? 'Run RelateDB query' : 'Replay saved result';
  }

  async function runQuery() {
    if (busy) return;
    busy = true;
    setRunButton();
    let result = saved;
    try {
      if (live) {
        status.textContent = 'Opening the base graph…';
        result = await getJson('/api/drupal/plan', 18000);
        const { receipt } = result;
        if (result.mode !== 'live' || !receipt.nativeQueryRan || !receipt.immutableBaselineUnchanged
          || receipt.recapture !== false || receipt.rawSha256 !== saved.baseline.rawSha256
          || result.query !== saved.query || JSON.stringify(result.selectedIds) !== JSON.stringify(saved.selectedIds)
          || JSON.stringify(result.skippedIds) !== JSON.stringify(saved.skippedIds)) {
          showFallback();
          return;
        }
      }
      expand(byId('inspect-trace'), false);
      showResult(result, 'tests');
      status.textContent = result.rows.length + (live ? ' live matches · archive unchanged' : ' matches · saved replay');
      if (matchMedia('(max-width: 860px)').matches) {
        byId('graph').scrollIntoView({ block: 'nearest' });
      }
    } catch {
      showFallback();
    } finally {
      busy = false;
      setRunButton();
    }
  }

  async function connect() {
    if (['http:', 'https:'].includes(location.protocol) && ['127.0.0.1', 'localhost'].includes(location.hostname)) {
      try {
        const info = await getJson('/api/relate/status', 2200);
        live = info.mode === 'live' && info.status === 'ready' && info.drupal === true;
      } catch {
        live = false;
      }
    }
    status.textContent = live ? 'Saved preview' : location.protocol === 'file:' ? 'Offline replay' : 'Saved CI result';
    setRunButton();
  }

  const aliases = {
    '#judge-demo': '#judge-video', '#ci-lifecycle': '#ci', '#ci-workflow': '#ci', '#evidence': '#ci',
    '#query': '#selection', '#watch': '#judge-video', '#run-it': '#install', '#reproduce': '#install',
  };
  function followHash() {
    if (['#hosted-proof', '#hosted-graph', '#sdlc', '#explore', '#relate-pilot', '#how-it-works'].includes(location.hash)) {
      location.replace('legacy.html' + location.hash);
      return;
    }
    if (location.hash === '#ai-disclosure') byId('ai-disclosure').open = true;
    if (aliases[location.hash]) location.replace(aliases[location.hash]);
    if (location.hash === '#trace' && !stages[0].disabled) {
      showGraph('match');
      expand(byId('inspect-trace'), true);
      byId('trace').scrollIntoView();
    }
  }

  new ResizeObserver(drawEdges).observe(path);
  for (const button of stages) {
    button.addEventListener('click', () => {
      if (button.dataset.stage === 'tests') expand(byId('inspect-trace'), false);
      showGraph(button.dataset.stage);
    });
  }
  run.addEventListener('click', runQuery);
  window.addEventListener('hashchange', followHash);
  showResult(saved, 'match');
  followHash();
  void connect();
})();
