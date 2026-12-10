/** Read an incomplete JSON object without interpreting keys inside strings. Display only. */
export function readPartialObject(raw, {maxChars = 1_000_000, maxItems = 1000, maxDepth = 32} = {}) {
  if (typeof raw !== 'string' || raw.length > maxChars) return {};
  let at = raw.indexOf('{');
  if (at < 0) return {};
  const ws = () => {while (/\s/.test(raw[at] || '') && at < raw.length) at++;};
  function string() {
    const start = ++at;
    while (at < raw.length) {
      const c = raw[at++];
      if (c === '\\') {at++; continue;}
      if (c === '"') return {value: JSON.parse(raw.slice(start - 1, at)), complete: true};
    }
    const body = raw.slice(start);
    for (let cut = 0; cut <= Math.min(6, body.length); cut++) {
      try {
        let value = JSON.parse('"' + body.slice(0, body.length - cut) + '"');
        if (/[\uD800-\uDBFF]$/.test(value)) value = value.slice(0, -1);
        return {value, complete: false};
      } catch {}
    }
    return {value: '', complete: false};
  }
  function read(depth) {
    if (depth > maxDepth) throw Error('depth_limit');
    ws(); const c = raw[at];
    if (c === '"') return string();
    if (c === '{') {
      at++; const value = Object.create(null); let count = 0; ws();
      if (raw[at] === '}') {at++; return {value, complete: true};}
      while (at < raw.length && count++ < maxItems) {
        ws(); if (raw[at] !== '"') return {value, complete: false};
        const key = string(); if (!key.complete) return {value, complete: false};
        ws(); if (raw[at++] !== ':') return {value, complete: false};
        const child = read(depth + 1);
        if (child.value !== undefined) value[key.value] = child.value;
        if (!child.complete) return {value, complete: false};
        ws(); const next = raw[at++];
        if (next === '}') return {value, complete: true};
        if (next !== ',') return {value, complete: false};
      }
      return {value, complete: false};
    }
    if (c === '[') {
      at++; const value = []; ws();
      if (raw[at] === ']') {at++; return {value, complete: true};}
      while (at < raw.length && value.length < maxItems) {
        const child = read(depth + 1);
        if (!child.complete) return {value, complete: false};
        value.push(child.value); ws(); const next = raw[at++];
        if (next === ']') return {value, complete: true};
        if (next !== ',') return {value, complete: false};
      }
      return {value, complete: false};
    }
    const start = at;
    while (at < raw.length && !/[\s,\]}]/.test(raw[at])) at++;
    const token = raw.slice(start, at);
    if (at === raw.length) return {value: undefined, complete: false};
    try {return {value: JSON.parse(token), complete: true};}
    catch {return {value: undefined, complete: false};}
  }
  try {return read(0).value || {};} catch {return {};}
}

/** Complete response fallback; this does not authorize or execute model actions. */
export function parseStructured(text, {maxChars = 1_000_000} = {}) {
  if (typeof text !== 'string') return null;
  if (text.length > maxChars) return null;
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {const value = JSON.parse(text.slice(start, end + 1));return value && typeof value === 'object' && !Array.isArray(value) ? value : null;}
  catch {return null;}
}
