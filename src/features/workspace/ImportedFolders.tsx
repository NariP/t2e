import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { type Project, mutate, pickFolder, query } from "./api";

export function ImportedFolders({
  org,
  ko,
  saved,
}: { org: string; ko: boolean; saved: (id: string) => void }) {
  const [rows, setRows] = useState<Project[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void query<Project[]>({ kind: "importedProjects", org })
      .then((items) => {
        if (live) setRows(items);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  async function connect(project: Project) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const path = await pickFolder();
        if (path) {
          const { id } = await mutate<{ id: string }>({
            kind: "reconnectImportedProject",
            id: project.id,
            org: project.org,
            path,
          });
          saved(id);
        }
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <>
      {rows.length > 0 && (
        <fieldset>
          <legend>{ko ? "가져온 프로젝트의 폴더" : "Imported project folders"}</legend>
          {rows.map((row) => (
            <div key={row.id}>
              <p>{row.path}</p>
              <Button disabled={busy} variant="outline" onClick={() => void connect(row)}>
                {ko ? `${row.name} 재연결` : `Reconnect ${row.name}`}
              </Button>
            </div>
          ))}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
