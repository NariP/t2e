import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import type { Connector } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import type { ConnectorManifest as Manifest } from "@/lib/ipc.generated";
import type { Text } from "@/lib/translation";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { FileButton } from "./ui/file-button";
export function ConnectorImport({ onImported }: { onImported: (items: Connector[]) => void }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  const [definition, setDefinition] = useState("");
  const [preview, setPreview] = useState<Manifest | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  async function read(file: File | undefined) {
    if (!file) return;
    setPreview(null);
    setError("");
    await attempt(
      async () => {
        if (file.size > 1_000_000)
          throw new Error(
            t("The definition file must be 1 MB or smaller.", "정의 파일은 최대 1MB입니다."),
          );
        const text = await file.text();
        setDefinition(text);
        setPreview(await call("validate_connectors", { definition: text }));
      },
      (e) => {
        setError(
          errorMessage(e, t("The connector couldn't be imported.", "커넥터를 가져오지 못했어요.")),
        );
      },
    );
  }
  async function save() {
    await execute(
      async () => {
        const items = await call("import_connectors", { definition });
        onImported(items);
        setOpen(false);
        setPreview(null);
        setDefinition("");
      },
      (e) =>
        errorMessage(e, t("The connector couldn't be imported.", "커넥터를 가져오지 못했어요.")),
    );
  }
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t("Import definitions", "정의 가져오기")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Import connector definitions", "커넥터 정의 가져오기")}</DialogTitle>
            <DialogDescription>
              {t(
                "Use a version 1 JSON file. Keep keys and passwords out of it. Connect a vault account separately after registration.",
                "버전 1 JSON 파일을 사용합니다. 키·비밀번호는 포함하지 마세요. 등록 후 금고 계정을 별도로 연결합니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          <FileButton
            label={t("Connector definition file", "커넥터 정의 파일")}
            accept=".json,application/json"
            onFiles={(files) => void read(files[0])}
          />
          {preview?.connectors.map((c) => (
            <article key={c.id}>
              <strong>{c.name}</strong>
              <p>{c.api?.baseUrl || c.url}</p>
              <small>
                {c.api ? apiDescription(t, c.api) : t("Browser connection", "브라우저 연결")} ·{" "}
                {c.org || t("All tags", "모든 태그")}
              </small>
            </article>
          ))}
          <ErrorLine>{error}</ErrorLine>
          <Button disabled={!preview || busy} onClick={() => void save()}>
            {t("Register chosen definitions", "선택한 정의 등록")}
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

function apiDescription(t: Text, api: NonNullable<Manifest["connectors"][number]["api"]>) {
  const values = { kind: api.kind, auth: api.auth.type };
  return api.balance
    ? t(
        "{kind} · {auth} authentication · Check balance",
        "{kind} · {auth} 인증 · 잔액 조회",
        values,
      )
    : t("{kind} · {auth} authentication", "{kind} · {auth} 인증", values);
}
