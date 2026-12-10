/** Catalog labels and learning prompts are supplied by the host. */
export function selectedReactions(catalog, keys) {
  const selected = new Set(Array.isArray(keys) ? keys.filter(k => typeof k === 'string') : []);
  return catalog.filter(item => selected.has(item.key));
}
export function scoreReactions(catalog, keys) {
  const picked = selectedReactions(catalog, keys);
  return picked.some(item => !item.good) ? -1 : picked.length ? 1 : 0;
}
export function describeReactions(catalog, keys, separator = ' · ') {
  return selectedReactions(catalog, keys).map(item => `${item.emoji} ${item.label}`).join(separator);
}
export function toggleReaction(catalog, selected, key) {
  const known = catalog.find(item => item.key === key);
  if (!known) return {keys: selectedReactions(catalog, selected).map(item => item.key), askForCorrection: false};
  const had = selected.includes(key);
  const keys = had ? selected.filter(k => k !== key) : [...selected, key];
  return {keys: [...new Set(keys)], askForCorrection: !had && !known.good};
}
/** Input order is the host's oldest-first order. Direct user rules remain protected. */
export function retirementCandidates(lessons, {limit = 20, isProtected}) {
  if (!Number.isInteger(limit) || limit < 0) throw Error('invalid_lesson_limit');
  return lessons.filter(item => !isProtected(item)).slice(0, Math.max(0, lessons.length - limit));
}
/** Validate model reflection data before the host stores anything or advances a feedback cursor. */
export function normalizeReflection(value, knownIds) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !['add', 'retire', 'changed'].some(key => Object.hasOwn(value, key))
    || (value.add !== undefined && !Array.isArray(value.add))
    || (value.retire !== undefined && !Array.isArray(value.retire))) throw Error('invalid_reflection');
  const known = new Set(knownIds), seen = new Set();
  const add = [];
  for (const item of Array.isArray(value?.add) ? value.add : []) {
    const text = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!text) throw Error('invalid_reflection');
    if (seen.has(text)) continue;
    seen.add(text); add.push({text, evidence: typeof item.evidence === 'string' ? item.evidence : ''});
  }
  return {add, retire: [...new Set((Array.isArray(value?.retire) ? value.retire : []).filter(id => known.has(id)))],
    changed: typeof value?.changed === 'string' ? value.changed : ''};
}

/** A durable message reaction is bounded and independent from any host UI or database. */
export function normalizeFeedback(catalog, value) {
 if(!value||!Array.isArray(value.keys)||value.keys.some(key=>typeof key!=='string'))throw Error('invalid_feedback');
 const keys=selectedReactions(catalog,value.keys).map(item=>item.key);
 if(new Set(value.keys).size!==keys.length)throw Error('unknown_feedback_reaction');
 if(typeof value.note!=='string'||value.note.length>2000)throw Error('invalid_feedback_note');
 return {keys,note:value.note.trim(),score:scoreReactions(catalog,keys)};
}
