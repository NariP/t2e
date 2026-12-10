import assert from "node:assert/strict";
import test from "node:test";
import { collectUnread } from "../integrations/telegram/collect.mjs";

test("unread reads only consented dialogs, excludes outgoing/read rows, and never marks them as read", async () => {
  const calls = [];
  const dialogs = [
    { id: "1", type: "user", title: "Lee", unread: 2, mentions: 0, readMax: 10 },
    { id: "2", type: "channel", title: "Build", unread: 4, mentions: 0, readMax: 0 },
    { id: "3", type: "chat", title: "Unknown", unread: 4, mentions: 0, readMax: 0 },
    { id: "4", type: "user", bot: true, title: "Bot", unread: 2, mentions: 0, readMax: 0 },
    { id: "5", type: "channel", title: "Public", unread: 3, mentions: 1, readMax: 0 },
  ];
  const messages = async (d, limit) => {
    calls.push([d.id, limit]);
    return [
      { id: 9, date: 1730000000, message: "Earlier" },
      { id: 11, date: 1730010000, message: "Review issue", mentioned: true },
      { id: 12, date: 1730020000, message: "My reply", out: true },
    ];
  };
  const res = await collectUnread(dialogs, { direct: true, peers: ["channel:2"] }, messages);
  assert.deepEqual(calls, [
    ["1", 2],
    ["2", 4],
    ["5", 3],
  ]);
  assert.deepEqual(
    res.items.map((x) => [x.peer, x.id, x.kind]),
    [
      ["user:1", 11, "dm"],
      ["channel:2", 9, "watched"],
      ["channel:2", 11, "watched"],
      ["channel:5", 11, "mention"],
    ],
  );
  const limited = await collectUnread(dialogs, { direct: false, peers: ["channel:2"] }, messages);
  assert.deepEqual([...new Set(limited.items.map((x) => x.peer))], ["channel:2"]);
});
