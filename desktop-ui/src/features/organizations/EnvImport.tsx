import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { publishOnSuccess } from "@/lib/signals";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { useText } from "./language";
import { saveAccount } from "./policy";
import { updateDirectory } from "./store";

interface Summary {
  ticket: string;
  entries: { id: string; name: string; service?: string; kind?: "api-key" | "password" }[];
}

type ImportFormat = "api-key" | "password" | "transfer";
const chooseImport: Record<ImportFormat, () => Promise<Summary | null>> = {
  transfer: () => invoke<Summary | null>("choose_vault_transfer"),
  password: () => invoke<Summary | null>("choose_password_csv"),
  "api-key": () => invoke<Summary | null>("choose_env_credentials"),
};
export function EnvImport({
  organization,
  only,
}: {
  organization: string;
  only?: "api-key" | "password" | "transfer";
}) {
  const t = useText();
  const [preview, setPreview] = useState<Summary | null>(null);
  const [format, setFormat] = useState<ImportFormat>("api-key");
  const [selected, select] = useState<string[]>([]);
  const [service, setService] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError(null);
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        setError(e);
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function choose(format: ImportFormat) {
    await run(async () => {
      const list = await chooseImport[format]();
      setPreview(list);
      setFormat(format);
      select([]);
      setService("");
      if (list && !list.entries.length) setNotice(t("No entries found.", "가져올 항목이 없어요."));
    });
  }
  return (
    <div>
      {(!only || only === "api-key") && (
        <Button disabled={busy} onClick={() => void choose("api-key")}>
          {t("Import .env…", ".env 가져오기…")}
        </Button>
      )}
      {(!only || only === "password") && (
        <Button disabled={busy} onClick={() => void choose("password")}>
          {t("Import password CSV…", "비밀번호 CSV 가져오기…")}
        </Button>
      )}
      {(!only || only === "transfer") && (
        <Button disabled={busy} onClick={() => void choose("transfer")}>
          {t("Transfer from a T2E profile…", "다른 티투이 프로필에서 계정 이전…")}
        </Button>
      )}
      {preview && preview.entries.length > 0 && (
        <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
          <legend className="px-1 text-[13px] font-medium">
            {format !== "api-key"
              ? t("Choose accounts to import", "가져올 계정 선택")
              : t("Choose key names to import", "가져올 키 이름")}
          </legend>
          {preview.entries.map((row) => (
            <Checkbox
              key={row.id}
              checked={selected.includes(row.id)}
              onChange={(checked) =>
                select(checked ? [...selected, row.id] : selected.filter((id) => id !== row.id))
              }
            >
              {row.name}
            </Checkbox>
          ))}
          {format === "api-key" && (
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Service (defaults to variable name)", "서비스 (기본값은 변수 이름)")}{" "}
              <Input value={service} onChange={(e) => setService(e.target.value)} />
            </Label>
          )}
          <Button
            disabled={busy || !selected.length}
            onClick={() =>
              void run(async () => {
                const chosen = preview.entries.filter((row) => selected.includes(row.id));
                const command =
                  format === "transfer" ? "apply_vault_transfer" : "import_env_credentials";
                const imported = invoke(command, { ticket: preview.ticket, ids: selected }).then(
                  () =>
                    updateDirectory((s) =>
                      chosen.reduce(
                        (next, row) =>
                          saveAccount(next, {
                            id: row.id,
                            label: row.name,
                            service: row.service || service.trim() || row.name,
                            scope: [organization],
                            owner: organization,
                            kind: format === "transfer" ? (row.kind ?? "api-key") : format,
                          }),
                        s,
                      ),
                    ),
                );
                await publishOnSuccess(command, {}, imported);
                setPreview(null);
                setNotice(t(`Imported ${chosen.length}.`, `${chosen.length}개를 가져왔어요.`));
              })
            }
          >
            {format !== "api-key"
              ? t("Import selected accounts", "선택한 계정 가져오기")
              : t("Import selected keys", "선택한 키 가져오기")}
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              select([]);
              setPreview(null);
            }}
          >
            {t("Cancel", "취소")}
          </Button>
        </fieldset>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      <ErrorLine
        error={error}
        failed={{
          ko: "가져오지 못했어요. 파일 형식을 확인한 뒤 다시 골라 주세요.",
          en: "Couldn't import. Check the file format and choose it again.",
        }}
      />
    </div>
  );
}
