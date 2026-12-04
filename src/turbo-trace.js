import { digest } from './config.js';

const regularModes = new Set(['100644', '100755']);

function selectionItems(list, name) {
  if (!Array.isArray(list?.items) || list.length !== list.items.length) {
    throw new Error(`invalid Turbo trace ${name} list`);
  }
  return list.items;
}

export function turboSelectionLists(selection) {
  return {
    affected: selectionItems(selection?.affectedTests, 'affectedTests'),
    uncovered: selectionItems(selection?.uncoveredTasks, 'uncoveredTasks'),
  };
}

export function turboTraceEvidence(receipt, inventories, changedFiles) {
  if (receipt?.schema_version !== 1 || receipt.tool !== 'turbo' ||
      !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(receipt.tool_version ?? '')) {
    throw new Error('invalid Turbo trace version or producer');
  }
  for (const [revision, inventory] of Object.entries(inventories)) {
    if (receipt[revision]?.commit !== inventory.commit || receipt[revision]?.tree !== inventory.tree) {
      throw new Error(`Turbo trace ${revision} does not match the plan`);
    }
  }
  const { selection } = receipt;
  if (!selection || digest(selection) !== receipt.selection_digest) {
    throw new Error('Turbo trace selection digest mismatch');
  }
  const { affected, uncovered } = turboSelectionLists(selection);
  const changed = new Set(changedFiles);
  const files = inventories.head.files;
  const receiptDigest = digest(receipt);
  const edges = new Map();
  for (const [index, item] of affected.entries()) {
    // A broad fallback or an unverified path cannot establish a relationship.
    if (item?.reason?.__typename !== 'FileChanged') continue;
    const test = item.path;
    const source = item.reason.filePath;
    if (typeof test !== 'string' || typeof source !== 'string' || !changed.has(source) ||
        !regularModes.has(files[test]?.mode) || !regularModes.has(files[source]?.mode)) continue;
    const pair = JSON.stringify([test, source]);
    if (edges.has(pair)) continue;
    edges.set(pair, { test, source, evidence: `turbo-trace:${receiptDigest}#/selection/affectedTests/items/${index}` });
  }
  return { edges: [...edges.values()], summary: {
    tool_version: receipt.tool_version, receipt_digest: receiptDigest, affected_tests: affected.length,
    source_links: edges.size, ignored_entries: affected.length - edges.size, uncovered_tasks: uncovered.length,
  } };
}
