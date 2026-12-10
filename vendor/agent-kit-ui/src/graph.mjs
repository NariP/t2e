/** Preserve host element order; no code, expressions or component implementations are evaluated. */
export function indexElements(elements, {maxElements = 1000, maxChildren = 1000} = {}) {
  const byId = new Map(); const ordered = [];
  for (const item of elements.slice(0, maxElements)) {
    if (!item || typeof item.id !== 'string' || typeof item.type !== 'string' || byId.has(item.id)) continue;
    const entry = {...item, ...(Array.isArray(item.children) ? {children: item.children.filter(id => typeof id === 'string').slice(0, maxChildren)} : {children: []})};
    byId.set(entry.id, entry); ordered.push(entry);
  }
  const referenced = new Set(ordered.flatMap(item => item.children));
  return {byId, roots: ordered.filter(item => !referenced.has(item.id)),
    children: (item, ancestors = new Set()) => (item.children || []).map(id => byId.get(id)).filter(child => child && !ancestors.has(child.id))};
}
