const scenarioLinks = document.querySelectorAll('[data-scenario]');
const findings = document.querySelectorAll('[data-finding]');
const graphFrame = document.getElementById('graph-view');
const openGraph = document.getElementById('open-graph');

function showScenario() {
  const requested = window.location.hash.slice(1);
  const selected = Array.from(findings).find(finding => finding.id === requested) || findings[0];

  for (const finding of findings) {
    finding.hidden = finding !== selected;
  }

  for (const link of scenarioLinks) {
    if (link.dataset.scenario === selected.id) {
      link.setAttribute('aria-current', 'true');
    } else {
      link.removeAttribute('aria-current');
    }
  }

  if (graphFrame.getAttribute('src') !== selected.dataset.graph) {
    graphFrame.setAttribute('src', selected.dataset.graph);
  }
  graphFrame.title = selected.dataset.frameTitle;
  openGraph.setAttribute('href', selected.dataset.graph);
}

for (const link of scenarioLinks) {
  link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (window.location.hash !== link.hash) {
      window.history.pushState(null, '', link.hash);
      showScenario();
    }
  });
}

window.addEventListener('hashchange', showScenario);
showScenario();
