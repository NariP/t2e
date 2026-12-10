// Adapted from the host application's extension protocol; no host identity/state.
export const PROTOCOL = 1;
export const MAX_FRAME = 256 * 1024;
export const MAX_MESSAGE = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const byteLength = value => encoder.encode(value).byteLength;

export function packets(message) {
  const text = JSON.stringify(message);
  if (typeof text !== 'string') throw new Error('Expected a JSON message');
  if (byteLength(text) > MAX_MESSAGE) throw new Error('Message exceeds byte limit');
  if (byteLength(text) < MAX_FRAME) return [message];
  const id = crypto.randomUUID();
  const parts = [];
  // 32K UTF-16 units keep even JSON escape-heavy chunks below the frame limit.
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + 32768);
    // A lone surrogate cannot be decoded by native JSON implementations.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
    parts.push(text.slice(i, end)); i = end;
  }
  return parts.map((data, index) => ({type: 'chunk', id, index, total: parts.length, data}));
}

export class Chunks {
  #pending = new Map();
  constructor({now = Date.now} = {}) { this.now = now; }
  accept(message) {
    if (byteLength(JSON.stringify(message)) > MAX_FRAME) throw new Error('Frame exceeds byte limit');
    if (message?.type !== 'chunk') return message;
    const {id, index, total, data} = message;
    if (typeof id !== 'string' || !id || id.length > 100 || !Number.isInteger(index) ||
        !Number.isInteger(total) || total < 1 || total > 256 || index < 0 || index >= total ||
        typeof data !== 'string') throw new Error('Invalid chunk');
    const now = this.now();
    for (const [key, row] of this.#pending) if (now - row.time > 30000) this.#pending.delete(key);
    if (this.#pending.size >= 8 && !this.#pending.has(id)) throw new Error('Too many incomplete messages');
    const row = this.#pending.get(id) ?? {time: now, parts: [], total, size: 0};
    if (row.total !== total || row.parts[index] !== undefined) {
      this.#pending.delete(id);
      throw new Error('Conflicting or duplicate chunk');
    }
    row.parts[index] = data;
    row.size += byteLength(data);
    if (row.size > MAX_MESSAGE) {
      this.#pending.delete(id);
      throw new Error('Message exceeds byte limit');
    }
    this.#pending.set(id, row);
    if (row.parts.filter(part => part !== undefined).length !== total) return null;
    this.#pending.delete(id);
    const text = row.parts.join('');
    if (byteLength(text) > MAX_MESSAGE) throw new Error('Message exceeds byte limit');
    return JSON.parse(text);
  }
}

export function httpUrl(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Only HTTP(S) URLs without embedded credentials are supported');
  }
  return url;
}

export function canonicalUrl(value) {
  // Preserve fragments: hash-based apps can have distinct routes within one document.
  return httpUrl(value).href;
}
