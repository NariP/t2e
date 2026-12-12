function unreadKind(dialog, consent, isWatched) {
  if (isWatched) return "watched";
  if (!consent.direct) return null;
  if (dialog.type === "user" && !dialog.bot) return "dm";
  return dialog.mentions ? "mention" : null;
}

export async function collectUnread(dialogs, consent, read) {
  const items = [];
  const watched = new Set(consent.peers);
  for (const dialog of dialogs) {
    if (items.length >= 120) break;
    if (dialog.self || !dialog.unread) continue;
    const peer = `${dialog.type}:${dialog.id}`;
    const kind = unreadKind(dialog, consent, watched.has(peer));
    if (!kind) continue;
    const limit = Math.min(kind === "watched" ? 50 : 5, dialog.unread);
    for (const row of await read(dialog, limit)) {
      if (items.length >= 120) break;
      if (
        !Number.isSafeInteger(row.id) ||
        row.out ||
        row.id <= dialog.readMax ||
        (kind === "mention" && !row.mentioned)
      )
        continue;
      const text = String(row.message ?? "");
      items.push({
        peer,
        kind,
        type: dialog.type,
        id: row.id,
        date: new Date(row.date * 1000).toISOString(),
        title: dialog.title,
        username: dialog.username ?? "",
        text: text.slice(0, 4000),
        truncated: text.length > 4000,
        hasMedia: !!row.media,
      });
    }
  }
  return { items };
}
