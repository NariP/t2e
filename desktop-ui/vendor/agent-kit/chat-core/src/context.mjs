/** Decision only: storage, provider, calendar and hashing belong to the host. */
export function planContinuation({saved, currentRevision, currentHash, maxContextTokens}) {
  let reason = !saved ? 'new' : saved.revision !== currentRevision ? 'revision_changed'
    : saved.contextTokens >= maxContextTokens ? 'context_limit' : !saved.sessionId ? 'session_missing' : 'resume';
  return {reason, resume: reason === 'resume' ? saved.sessionId : null,
    dataChanged: !saved || saved.dataHash !== currentHash, dataHash: currentHash};
}
export function selectRecent(messages, {maxMessages = 20, maxChars = 24000, format}) {
  if (!Number.isInteger(maxMessages) || maxMessages < 0 || !Number.isFinite(maxChars) || maxChars < 0) throw Error('invalid_history_limit');
  if (!maxMessages) return '';
  const lines = []; let size = 0;
  for (const m of messages.slice(-maxMessages).reverse()) {
    const line = format(m);
    // Preserve the latest complete message even when it alone exceeds the soft budget.
    if (size + line.length > maxChars && lines.length) break;
    lines.unshift(line); size += line.length;
  }
  return lines.join('\n\n');
}
export function selectCheckpoint(messages, {isUser, extractCompleted, format, maxMessages = 20, maxChars = 24000, maxCompleted = 15, firstChars = 800}) {
  if (!Number.isInteger(maxCompleted) || maxCompleted < 0 || !Number.isInteger(firstChars) || firstChars < 0) throw Error('invalid_checkpoint_limit');
  const history = messages.slice(0, -1);
  const first = messages.find(isUser);
  return {first: first ? first.text.slice(0, firstChars) : '',
    completed: maxCompleted ? messages.flatMap(extractCompleted).slice(-maxCompleted) : [],
    recent: selectRecent(history, {maxMessages, maxChars, format}), older: history.length > maxMessages};
}
