export type InboxNoticeRow = {
  bucket: string;
  score: number;
  sender: string;
  place: string;
};

export function mapInboxNoticeMeta(service: string, row: InboxNoticeRow) {
  const important = row.bucket === "reply" || row.bucket === "important";
  const label = important ? "important" : row.bucket;
  return {
    important,
    reason: row.bucket,
    classification: { label, rule: true as const, score: row.score, confidence: 1 },
    context: {
      sender: row.sender,
      location: row.place,
      kind: service === "gmail" ? "mail" : service,
      mentionedYou: null,
    },
  };
}
