import { createHash } from 'node:crypto';

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

// Deliberately simple, documented syntax: * spans directories; ? is one character.
export function matches(file, patterns = []) {
  return patterns.some(pattern => new RegExp('^' + [...pattern].map(c => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('') + '$', 's').test(file));
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
}
function strings(value, label) {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v)) throw new Error(`${label} must be an array of nonempty strings`);
}
function boolean(value, label) {
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`${label} must be boolean`);
}
export function validateConfig(config) {
  object(config, 'config');
  if (config.version !== 1) throw new Error('configuration version must be 1');
  boolean(config.inventory_complete, 'inventory_complete');
  strings(config.global_inputs ?? [], 'global_inputs');
  object(config.components ?? {}, 'components');
  object(config.tasks, 'tasks');
  if (!Object.keys(config.tasks).length) throw new Error('declare at least one task');
  const components = config.components ?? {};
  for (const [name, c] of Object.entries(components)) {
    object(c, name); strings(c.inputs, `${name}.inputs`); strings(c.depends_on ?? [], `${name}.depends_on`);
    if (!c.inputs.length) throw new Error(`component ${name} needs inputs`);
    for (const dep of c.depends_on ?? []) if (!Object.hasOwn(components, dep)) throw new Error(`unknown component ${dep}`);
  }
  for (const [name, t] of Object.entries(config.tasks)) {
    object(t, name);
    if (typeof t.command !== 'string' || !t.command.trim()) throw new Error(`task ${name} needs a command`);
    for (const field of ['components', 'inputs', 'requires']) strings(t[field] ?? [], `${name}.${field}`);
    for (const field of ['complete', 'always_run']) boolean(t[field], `${name}.${field}`);
    if (t.job !== undefined && (typeof t.job !== 'string' || !t.job)) throw new Error(`${name}.job must be a nonempty string`);
    for (const dep of t.components ?? []) if (!Object.hasOwn(components, dep)) throw new Error(`unknown component ${dep}`);
    for (const dep of t.requires ?? []) if (!Object.hasOwn(config.tasks, dep)) throw new Error(`unknown prerequisite ${dep}`);
    if (t.complete && !(t.components?.length || t.inputs?.length)) throw new Error(`complete task ${name} needs inputs`);
  }
  return { components: {}, ...config };
}
