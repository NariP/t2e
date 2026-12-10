const states = new Set(['pending', 'working', 'ready', 'failed']);
/** The host records real preparation events. Elapsed time never marks evidence ready. */
export function createEvidence(labels) {
  return labels.map((label, index) => ({id: String(index), label, state: 'pending'}));
}
export function updateEvidence(items, {id, state, detail}) {
  if (!states.has(state)) throw Error('invalid_evidence_state');
  return items.map(item => item.id === id ? {...item, state, ...(detail === undefined ? {} : {detail})} : item);
}
export function evidenceSummary(items) {
  return {total: items.length, ready: items.filter(item => item.state === 'ready').length,
    failed: items.filter(item => item.state === 'failed').length,
    pending: items.filter(item => item.state === 'pending' || item.state === 'working').length};
}
