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
