export function markdown(plan) {
  const lines = ['# CoRelate shadow plan', '', 'Full CI required. No commands executed; result reuse disabled.', '',
    `Base: ${plan.base.commit}`, `Head: ${plan.head.commit}`, '',
    `Relate: ${plan.graph.nodes} nodes, ${plan.graph.edges} dependency edges.`, ''];
  if (plan.turbo_trace) lines.push('## Optional Turbo evidence', '',
    'Imported source witnesses can add reasons to run a task. Omission decisions use the reviewed policy.', '',
    '```json', JSON.stringify(plan.turbo_trace, null, 2), '```', '');
  for (const [name, task] of Object.entries(plan.tasks)) {
    lines.push(`## ${task.decision.toUpperCase()}: ${name}`, '```json', JSON.stringify(task.reasons, null, 2), '```');
  }
  return lines.join('\n') + '\n';
}
export function html(plan, graph) {
  const payload = JSON.stringify({plan, graph}).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8"><title>CoRelate graph inspector</title>
<style>body{font:16px system-ui;background:#101d29;color:#e0ecee;margin:3rem;max-width:1200px}h1{color:#5ddac6}input,select,button{padding:.7rem;margin:.4rem;background:#213849;color:white;border:1px solid #5ddac6}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#182e3c;padding:1rem}article{border-left:3px solid #5ddac6;padding:1rem;margin:1rem 0}small{color:#b0c4ce}</style>
<h1>CoRelate · Follow the evidence</h1><p>Shadow selection · Full CI required · Commands never executed</p>
<p id="stats"></p><section id="turbo" hidden><h2>Optional Turbo evidence</h2><p>Imported source witnesses can add reasons to run a task. Omission decisions use the reviewed policy.</p><pre id="turbo-details"></pre></section>
<h2>Decisions</h2><div id="tasks"></div>
<h2>Graph inspector</h2><p>Search files, components or tasks. Select a node to inspect its incoming and outgoing dependency edges and provenance.</p>
<input id="search" placeholder="Filter node names"><select id="revision"><option>head</option><option>base</option></select>
<select id="nodes" size="10" style="display:block;width:100%"></select><pre id="details"></pre>
<h2>Uncertainty</h2><pre id="uncertainty"></pre>
<script type="application/json" id="data">${payload}</script><script>
const data=JSON.parse(document.getElementById('data').textContent),p=data.plan,g=data.graph;
const el=id=>document.getElementById(id);
el('stats').textContent=\`\${p.changed_files.length} changed files · \${g.nodes.length} nodes · \${g.edges.length} edges · \${p.analysis_seconds}s analysis\`;
if(p.turbo_trace){el('turbo').hidden=false;el('turbo-details').textContent=JSON.stringify(p.turbo_trace,null,2)}
for(const [name,t] of Object.entries(p.tasks)){let a=document.createElement('article'),h=document.createElement('h3'),r=document.createElement('pre');h.textContent=t.decision.toUpperCase()+' · '+name;r.textContent=JSON.stringify(t,null,2);a.append(h,r);el('tasks').append(a)}
el('uncertainty').textContent=JSON.stringify(p.unresolved,null,2);
function render(){el('nodes').replaceChildren();const filtered=g.nodes.filter(n=>n.revision===el('revision').value&&n.name.toLowerCase().includes(el('search').value.toLowerCase()));for(const n of filtered.slice(0,500)){let o=document.createElement('option');o.value=n.key;o.textContent=n.kind+' · '+n.name;el('nodes').append(o)}el('details').textContent=\`\${filtered.length} matches; showing at most 500. Narrow the filter to inspect more.\`}
el('search').oninput=render;el('revision').onchange=render;el('nodes').onchange=()=>{let k=el('nodes').value;el('details').textContent=JSON.stringify({node:g.nodes.find(n=>n.key===k),consumers:g.edges.filter(e=>e.target===k),dependencies:g.edges.filter(e=>e.source===k)},null,2)};render();
</script>`;
}
