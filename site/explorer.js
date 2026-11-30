for (const explorer of document.querySelectorAll('[data-graph-explorer]')) {
  const links = explorer.querySelectorAll('[data-scenario]');
  const findings = Array.from(explorer.querySelectorAll('[data-finding]'));
  const frame = explorer.querySelector('[data-graph-frame]');
  const openGraph = explorer.querySelector('[data-open-graph]');

  function showScenario(selected) {
    for (const finding of findings) finding.hidden = finding !== selected;

    for (const link of links) {
      if (link.dataset.scenario === selected.id) {
        link.setAttribute('aria-current', 'true');
      } else {
        link.removeAttribute('aria-current');
      }
    }

    if (frame.getAttribute('src') !== selected.dataset.graph) {
      frame.setAttribute('src', selected.dataset.graph);
    }
    frame.title = selected.dataset.frameTitle;
    openGraph.setAttribute('href', selected.dataset.graph);
  }

  function findScenario() {
    const hash = window.location.hash;
    if (!hash || hash === '#' + explorer.id) return findings[0];
    return findings.find(finding => '#' + finding.id === hash);
  }

  for (const link of links) {
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (window.location.hash !== link.hash) window.history.pushState(null, '', link.hash);
      showScenario(findScenario());
    });
  }

  window.addEventListener('hashchange', () => {
    const selected = findScenario();
    if (selected) showScenario(selected);
  });
  showScenario(findScenario() || findings[0]);
}
