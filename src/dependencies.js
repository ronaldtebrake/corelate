import { readBlobs } from './inventory.js';

function routePattern(template) {
  if (typeof template !== 'string' || !template.startsWith('/') ||
      !template.slice(1).split('/').every(segment => /^[a-zA-Z0-9_.~-]+$|^\{[a-zA-Z_]\w*\}$/.test(segment))) {
    throw new Error('dependency route requires a path with literal segments or named parameters');
  }
  return '^' + template.split('/').map(segment => segment.startsWith('{') ? '[^/]+' : segment.replaceAll('.', '\\.')).join('/') + '$';
}

export function routeDeclarationMatches(route, line) {
  const declaration = line?.trim();
  if (route.kind === 'generated') return Boolean(declaration?.includes(route.operation));
  return ['path: ' + route.path, "path: '" + route.path + "'", 'path: "' + route.path + '"'].includes(declaration);
}

// A source-backed path can come from a repository review or an ecosystem tool.
export function dependencyPaths(repo, head, document, changed, composer) {
  if (document === null) return [];
  if (document.version !== 1 || document.head !== head.commit || !Array.isArray(document.paths)) {
    throw new Error('dependency evidence must use version 1 and match the exact head commit');
  }
  const ids = new Set();
  const active = document.paths.filter(entry => {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || ids.has(entry.id) ||
        !Array.isArray(entry.steps) || entry.steps.length < 1 || entry.steps.length > 8 ||
        !Array.isArray(entry.literals) || (!entry.literals.length && !entry.route) ||
        (entry.target !== undefined && (typeof entry.target !== 'string' || !head.files[entry.target])) ||
        entry.literals.some(text => typeof text !== 'string' || !text.trim() || text.includes('\n'))) {
      throw new Error('invalid dependency evidence path');
    }
    ids.add(entry.id);
    if (typeof entry.seed?.package === 'string' && !entry.seed.file) {
      return composer?.packages.some(pkg => pkg.name === entry.seed.package);
    }
    if (typeof entry.seed?.file === 'string' && !entry.seed.package) return changed.includes(entry.seed.file);
    throw new Error('dependency evidence needs one package or file seed');
  });
  const sources = new Map();
  for (const step of active.flatMap(entry => entry.steps)) {
    const entry = head.files[step.file];
    if (typeof step.name !== 'string' || !step.name.trim() || typeof step.text !== 'string' || !step.text.trim() ||
        !Number.isSafeInteger(step.line) || step.line < 1 ||
        entry?.kind !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
      throw new Error('invalid dependency evidence source ' + step.file);
    }
    sources.set(step.file, entry.blob);
  }
  const blobs = readBlobs(repo, [...sources.values()]);
  const lines = new Map([...sources.keys()].map((file, index) => [file, blobs[index].toString('utf8').split('\n')]));
  for (const step of active.flatMap(entry => entry.steps)) {
    if (!lines.get(step.file)[step.line - 1]?.includes(step.text)) {
      throw new Error('dependency evidence does not match ' + step.file + ' line ' + step.line);
    }
  }
  return active.map(({ id, seed, steps, literals, target = null, route }) => {
    const entry = { id, seed, steps: steps.map(({ name, file, line, text }) => ({ name, file, line, text })), literals, target };
    if (route !== undefined) {
      if (!route || !Number.isSafeInteger(route.step) || !steps[route.step] || !Number.isSafeInteger(route.line) || route.line < 1) {
        throw new Error('dependency route requires a source step and declaration line');
      }
      if (route.base_line !== undefined && (!Number.isSafeInteger(route.base_line) || route.base_line < 1)) {
        throw new Error('dependency route base line must be a positive integer');
      }
      const file = steps[route.step].file;
      const pattern = routePattern(route.path);
      const artifact = route.source_artifact;
      if (route.method !== undefined && !/^[A-Z]{3,12}$/.test(route.method)) throw new Error('invalid dependency route method');
      if (route.redirect_path !== undefined && (route.method !== 'POST' || typeof route.redirect_path !== 'string' ||
          !/^\/(?:[a-zA-Z0-9_.~-]+\/)*[a-zA-Z0-9_.~-]+$/.test(route.redirect_path))) {
        throw new Error('dependency route redirect requires a POST and a literal follow-up path');
      }
      if (artifact !== undefined) {
        if (route.kind !== undefined || route.base_line !== undefined || !route.method ||
            typeof artifact?.path !== 'string' || !artifact.path || !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')) {
          throw new Error('dependency route artifact needs a method, relative source path and SHA-256');
        }
      } else if (route.kind === 'generated') {
        if (!/^[A-Z]{3,12}$/.test(route.method ?? '') || !/^[a-zA-Z0-9_.:-]+$/.test(route.operation ?? '') ||
            route.line !== steps[route.step].line || !routeDeclarationMatches(route, lines.get(file)[route.line - 1])) {
          throw new Error('generated dependency route needs a method and verified operation source at ' + file + ' line ' + route.line);
        }
      } else if (route.kind !== undefined || !routeDeclarationMatches(route, lines.get(file)[route.line - 1])) {
        throw new Error('dependency route does not match ' + file + ' line ' + route.line);
      }
      entry.route = { file, line: route.line, step: route.step, path: route.path, pattern };
      if (route.base_line !== undefined) entry.route.base_line = route.base_line;
      if (route.method !== undefined) entry.route.method = route.method;
      if (route.redirect_path !== undefined) entry.route.redirect_path = route.redirect_path;
      if (route.kind === 'generated') Object.assign(entry.route, { kind: route.kind, method: route.method, operation: route.operation });
      if (artifact) entry.route.source_artifact = { path: artifact.path, sha256: artifact.sha256 };
    }
    return entry;
  });
}
