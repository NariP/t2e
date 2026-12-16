import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export async function legacyBackup(t, { playlists = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "t2e-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, "workspace.sqlite"));
  db.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  const put = db.prepare("INSERT INTO workspace_entities VALUES(?,?,?)");
  const rows = [
    [
      "project",
      "p-home",
      { id: "p-home", org: "hobby", name: "Garden notes", path: "/synthetic/garden" },
    ],
    [
      "project",
      "p-atlas",
      { id: "p-atlas", org: "atlas", name: "Atlas site", path: "/synthetic/atlas" },
    ],
    [
      "project",
      "p-studio",
      { id: "p-studio", org: "studio", name: "Studio app", path: "/synthetic/studio" },
    ],
    [
      "session",
      "s-home",
      { id: "s-home", projectId: "p-home", title: "Seed plan", archived: false },
    ],
    [
      "session",
      "s-atlas",
      { id: "s-atlas", projectId: "p-atlas", title: "Launch copy", archived: false },
    ],
    ["message", "s-home/0000000000", { id: "m1", role: "user", text: "Plan the spring beds" }],
    ["message", "s-home/0000000001", { id: "m2", role: "assistant", text: "Start with herbs" }],
    ["message", "s-atlas/0000000000", { id: "m3", role: "user", text: "Draft the launch line" }],
  ];
  for (const [kind, id, body] of rows) put.run(kind, id, JSON.stringify(body));
  db.close();
  const vault = new DatabaseSync(join(dir, "vault.sqlite"));
  vault.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY, body TEXT)");
  const account = vault.prepare("INSERT INTO accounts VALUES(?,?)");
  for (const [id, body] of [
    ["acct-home", { org: "hobby", kind: "api-key", service: "github", label: "Home GitHub" }],
    ["acct-atlas", { org: "atlas", kind: "api-key", service: "vercel", label: "Atlas Vercel" }],
    ["acct-studio", { org: "studio", kind: "oauth", service: "github", label: "Studio GitHub" }],
    ["acct-video", { org: "shared", kind: "oauth", service: "youtube", label: "Shared video" }],
  ])
    account.run(id, JSON.stringify(body));
  vault.close();
  if (playlists)
    await writeFile(
      join(dir, "app-youtube-playlists-hobby.json"),
      JSON.stringify([
        {
          id: "pl-focus",
          name: "Focus mix",
          tracks: [{ id: "trackA1b2C3", title: "Synthetic track" }],
        },
      ]),
    );
  await mkdir(join(dir, "attachments"), { recursive: true });
  return dir;
}

export const kept = {
  project: "0881d75c-090c-45b1-8a4f-765e1e1599d0",
  attachment: "16c79b5e-9275-46ad-9d8d-8e0bad5add8d",
  account: "acct-home",
};
export async function fullBackup(t, home) {
  const dir = await mkdtemp(join(tmpdir(), "t2e-legacy-full-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, "workspace.sqlite"));
  db.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  const put = db.prepare("INSERT INTO workspace_entities VALUES(?,?,?)");
  for (const [kind, id, body] of [
    ["project", kept.project, { id: kept.project, org: "hobby", name: "Garden notes", path: home }],
    [
      "session",
      "s-home",
      { id: "s-home", projectId: kept.project, title: "Seed plan", archived: false },
    ],
    [
      "message",
      "s-home/0000000000",
      {
        id: "m1",
        role: "user",
        text: "Plan the spring beds",
        attachments: [{ id: kept.attachment, name: "beds.txt", size: 9, mime: "text/plain" }],
      },
    ],
    ["message", "s-home/0000000001", { id: "m2", role: "assistant", text: "Start with herbs" }],
    [
      "message",
      "s-home/0000000002",
      { id: "m3", role: "user", text: "Internal planning instruction", internal: true },
    ],
  ])
    put.run(kind, id, JSON.stringify(body));
  db.close();
  const files = join(dir, "attachments", kept.project, kept.attachment);
  await mkdir(files, { recursive: true });
  await writeFile(join(files, "beds.txt"), "herb beds");
  await writeFile(
    join(dir, "app-agent-bots.json"),
    JSON.stringify([
      {
        id: "b-garden",
        projectId: kept.project,
        status: "active",
        name: "Garden Helper",
        provider: "codex",
        responsibility: "Plan the beds",
        skills: ["report"],
        memory: "Use short replies.",
        dailyReport: { enabled: false, time: "17:20" },
      },
    ]),
  );
  await writeFile(
    join(dir, "routines.json"),
    JSON.stringify([
      {
        id: "r-water",
        projectId: kept.project,
        name: "Watering report",
        provider: "codex",
        prompt: "List what to water",
        nextRun: "2026-12-09T12:00:00Z",
        repeat: "daily",
        enabled: true,
        targetSessionId: "s-home",
      },
    ]),
  );
  await writeFile(
    join(dir, "app-journal.json"),
    JSON.stringify([
      {
        id: "j-seeds",
        kind: "todo",
        org: "hobby",
        projectId: kept.project,
        date: "2026-01-15",
        title: "Order seeds",
        topic: "garden",
        content: "Basil and thyme",
        done: true,
        completion: { evidence: "Receipt saved" },
        source: { sessionId: "s-home", messageId: "m2" },
      },
    ]),
  );
  const vault = new DatabaseSync(join(dir, "vault.sqlite"));
  vault.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY, body TEXT)");
  vault
    .prepare("INSERT INTO accounts VALUES(?,?)")
    .run(
      kept.account,
      JSON.stringify({ org: "hobby", kind: "api-key", service: "github", label: "Home GitHub" }),
    );
  vault.close();
  return dir;
}
