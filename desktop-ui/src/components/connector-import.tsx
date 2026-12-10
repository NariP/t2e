import { attempt } from "@/lib/attempt";
import type { Connector } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { FileButton } from "./ui/file-button";
type Manifest = { schemaVersion: number; connectors: Connector[] };
export function ConnectorImport({ onImported }: { onImported: (items: Connector[]) => void }) {
  const [open, setOpen] = useState(false);
  const [definition, setDefinition] = useState("");
  const [preview, setPreview] = useState<Manifest | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function read(file: File | undefined) {
    if (!file) return;
    setPreview(null);
    setError("");
    await attempt(
      async () => {
        if (file.size > 1_000_000) throw new Error("정의 파일은 최대 1MB입니다.");
        const text = await file.text();
        setDefinition(text);
        setPreview(await call<Manifest>("validate_connectors", { definition: text }));
      },
      (e) => {
        setError(errorMessage(e, "커넥터를 가져오지 못했어요."));
      },
    );
  }
  async function save() {
    setBusy(true);
    await attempt(
      async () => {
        const items = await call<Connector[]>("import_connectors", { definition });
        onImported(items);
        signals.connectorsChange.send();
        setOpen(false);
        setPreview(null);
        setDefinition("");
      },
      (e) => {
        setError(errorMessage(e, "커넥터를 가져오지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        정의 가져오기
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>커넥터 정의 가져오기</DialogTitle>
            <DialogDescription>
              버전 1 JSON 파일을 사용합니다. 키·비밀번호는 포함하지 마세요. 등록 후 금고 계정을
              별도로 연결합니다.
            </DialogDescription>
          </DialogHeader>
          <FileButton
            label="커넥터 정의 파일"
            accept=".json,application/json"
            onFiles={(files) => void read(files[0])}
          />
          {preview?.connectors.map((c) => (
            <article key={c.id}>
              <strong>{c.name}</strong>
              <p>{c.api?.baseUrl || c.url}</p>
              <small>
                {c.api
                  ? `${c.api.kind} · ${c.api.auth.type} 인증${c.api.balance ? " · 잔액 조회" : ""}`
                  : "브라우저 연결"}{" "}
                · {c.org || "모든 태그"}
              </small>
            </article>
          ))}
          {error && <p role="alert">{error}</p>}
          <Button disabled={!preview || busy} onClick={() => void save()}>
            선택한 정의 등록
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
export function exportConnectors(items: Connector[]) {
  const text = JSON.stringify({ schemaVersion: 1, connectors: items }, null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "t2e-connectors.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
